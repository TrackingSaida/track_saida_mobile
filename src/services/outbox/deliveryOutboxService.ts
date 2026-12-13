import type { EntregueBody } from "../../features/entregas/api";
import type { MarcacaoEntregaResponse } from "../../features/entregas/types";
import { useDeliveryStore } from "../../store/deliveryStore";
import { useOutboxStore, findPendingOutboxActionForSaidas } from "../../store/outboxStore";
import {
  copyPhotosForAction,
  loadManifest,
  persistAction,
} from "./outboxStorage";
import {
  createActionId,
  createClientActionId,
  createPhotoId,
  type OutboxActionKind,
  type OutboxDeliveryAction,
} from "./types";
import { processOutboxQueue } from "./syncEngine";
import { routeHasPendingDeliveries } from "../../features/entregas/utils/routeUtils";
import { CAMPOS_OBRIGATORIOS_FILA_MSG } from "../../features/entregas/utils/camposObrigatoriosUtils";

export class OutboxKindConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboxKindConflictError";
  }
}

export type EnqueueCompletionResult = {
  queued: boolean;
  marcacao?: MarcacaoEntregaResponse;
  actionId?: string;
};

function applyLocalEntregue(idSaidas: number[]): void {
  useDeliveryStore.getState().applyLocalMarkDelivered(idSaidas);
  useDeliveryStore.getState().syncActiveStopIndex();
}

function applyLocalAusente(idSaidas: number[]): void {
  useDeliveryStore.getState().applyLocalMarkAbsent(idSaidas);
  useDeliveryStore.getState().syncActiveStopIndex();
}

function applyLocalDevolucao(idSaidas: number[]): void {
  useDeliveryStore.getState().applyLocalMarkReturned(idSaidas);
  useDeliveryStore.getState().syncActiveStopIndex();
}

function codigoForSaidas(idSaidas: number[], fallback?: string): string | undefined {
  const fromParam = String(fallback || "").trim();
  if (fromParam) return fromParam;
  const { pendingDeliveries, routeDeliveries } = useDeliveryStore.getState();
  const hit = [...routeDeliveries, ...pendingDeliveries].find((d) =>
    idSaidas.includes(d.id_saida)
  );
  const codigo = String(hit?.codigo || "").trim();
  return codigo || undefined;
}

async function patchExistingDeliveryAction(
  existing: OutboxDeliveryAction,
  patch: {
    entregueBody?: EntregueBody;
    motivoId?: number;
    observacao?: string;
    photoUris: string[];
    fotoObrigatoria: boolean;
    codigo?: string;
    requiredCampos?: string[];
    camposPendentes?: boolean;
  }
): Promise<OutboxDeliveryAction> {
  const photoUris = (patch.photoUris || []).slice(0, 3);
  let photos = existing.photos;
  if (photoUris.length > 0) {
    const photoIds = photoUris.map(() => createPhotoId());
    const photoEntries = await copyPhotosForAction(existing.actionId, photoUris);
    photos = photoEntries.map((p, index) => ({
      localUri: p.localUri,
      photoId: photoIds[index],
      status: "pending" as const,
    }));
  }
  const camposPendentes = Boolean(patch.camposPendentes);
  const next: OutboxDeliveryAction = {
    ...existing,
    entregueBody: patch.entregueBody ?? existing.entregueBody,
    motivoId: patch.motivoId ?? existing.motivoId,
    observacao: patch.observacao ?? existing.observacao,
    photos,
    fotoObrigatoria: patch.fotoObrigatoria,
    codigo: patch.codigo ?? existing.codigo,
    requiredCampos: patch.requiredCampos ?? existing.requiredCampos,
    camposPendentes,
    lastError: camposPendentes ? CAMPOS_OBRIGATORIOS_FILA_MSG : undefined,
    state: "pending",
    attempts: 0,
  };
  await persistAction(next);
  return next;
}

function allLocallyEntregue(idSaidas: number[]): boolean {
  if (idSaidas.length === 0) return false;
  const { routeDeliveryStatus, locallyFinalizedSaidaIds } = useDeliveryStore.getState();
  return idSaidas.every(
    (id) =>
      routeDeliveryStatus[id] === "entregue" ||
      locallyFinalizedSaidaIds[id] != null
  );
}

function buildLocalRouteMarcacao(): MarcacaoEntregaResponse | undefined {
  const store = useDeliveryStore.getState();
  const { activeRouteId, routeOrder, routeDeliveryStatus } = store;
  if (!activeRouteId || routeOrder.length === 0) return undefined;
  if (routeHasPendingDeliveries(routeOrder, routeDeliveryStatus)) return undefined;
  store.markRouteCompletedPendingDismiss(activeRouteId);
  return {
    ok: true,
    id_saida: 0,
    routeJustCompleted: true,
    rotaIdForResumo: activeRouteId,
  } as MarcacaoEntregaResponse;
}

async function assertNoOppositePending(
  idSaidas: number[],
  kind: OutboxActionKind
): Promise<void> {
  const existing = await findPendingOutboxActionForSaidas(idSaidas);
  if (!existing) return;
  if (existing.kind === kind) return;
  throw new OutboxKindConflictError(
    "Há um envio pendente com status diferente para este pedido. Aguarde a sincronização e use Nova tentativa se necessário."
  );
}

/**
 * Queue-first: marca local + libera UI na hora; sync (fotos + API) em background.
 */
export async function enqueueEntregueCompletion(params: {
  idSaidas: number[];
  body: EntregueBody;
  photoUris: string[];
  fotoObrigatoria: boolean;
  clientActionId?: string;
  codigo?: string;
  requiredCampos?: string[];
  camposPendentes?: boolean;
}): Promise<EnqueueCompletionResult> {
  const clientActionId = params.clientActionId || createClientActionId();
  const idSaidas = [...new Set(params.idSaidas.filter((id) => id > 0))];
  const photoUris = params.photoUris.slice(0, 3);
  const photoIds = photoUris.map(() => createPhotoId());

  await assertNoOppositePending(idSaidas, "entregue");

  const existing = await findPendingOutboxActionForSaidas(idSaidas);
  if (existing) {
    if (existing.kind !== "entregue") {
      throw new OutboxKindConflictError(
        "Há um envio pendente com status diferente para este pedido. Aguarde a sincronização e use Nova tentativa se necessário."
      );
    }
    const patched = await patchExistingDeliveryAction(existing, {
      entregueBody: params.body,
      photoUris,
      fotoObrigatoria: params.fotoObrigatoria,
      codigo: codigoForSaidas(idSaidas, params.codigo),
      requiredCampos: params.requiredCampos,
      camposPendentes: Boolean(params.camposPendentes),
    });
    applyLocalEntregue(idSaidas);
    await useOutboxStore.getState().refresh();
    console.info(
      `[audit_entrega] outbox_reuse kind=entregue actionId=${patched.actionId} clientActionId=${existing.clientActionId} ids=${idSaidas.join(",")}`
    );
    if (!patched.camposPendentes) {
      void processOutboxQueue();
    }
    return { queued: true, actionId: patched.actionId, marcacao: buildLocalRouteMarcacao() };
  }

  // Se já está "entregue" local mas SEM outbox, recria a fila (evita sucesso fantasma).
  // Server trata ENTREGUE+body como complemento / STATUS_FINALIZADO com segurança.
  if (allLocallyEntregue(idSaidas)) {
    console.warn(
      `[audit_entrega] outbox_recreate kind=entregue reason=local_without_outbox ids=${idSaidas.join(",")}`
    );
  }

  const actionId = createActionId();
  const photoEntries = await copyPhotosForAction(actionId, photoUris);
  const action: OutboxDeliveryAction = {
    actionId,
    clientActionId,
    kind: "entregue",
    idSaidas,
    createdAt: Date.now(),
    attempts: 0,
    state: "pending",
    entregueBody: params.body,
    photos: photoEntries.map((p, index) => ({
      localUri: p.localUri,
      photoId: photoIds[index],
      status: "pending" as const,
    })),
    fotoObrigatoria: params.fotoObrigatoria,
    codigo: codigoForSaidas(idSaidas, params.codigo),
    requiredCampos: params.requiredCampos,
    camposPendentes: Boolean(params.camposPendentes),
    lastError: params.camposPendentes ? CAMPOS_OBRIGATORIOS_FILA_MSG : undefined,
  };
  await persistAction(action);
  applyLocalEntregue(idSaidas);
  await useOutboxStore.getState().refresh();
  console.info(
    `[audit_entrega] outbox_enqueued kind=entregue actionId=${actionId} clientActionId=${clientActionId} ids=${idSaidas.join(",")} photos=${photoEntries.length}`
  );
  void import("../telemetry/telemetryClient").then(({ trackTelemetry }) =>
    trackTelemetry({
      event_name: "outbox_enqueued",
      client_action_id: clientActionId,
      id_saida: idSaidas[0] ?? null,
      props: { kind: "entregue", photo_count: photoEntries.length },
    })
  );
  if (!action.camposPendentes) {
    void processOutboxQueue();
  }
  return { queued: true, actionId, marcacao: buildLocalRouteMarcacao() };
}

export async function enqueueAusenteCompletion(params: {
  idSaidas: number[];
  motivoId: number;
  observacao?: string;
  photoUris: string[];
  fotoObrigatoria: boolean;
  clientActionId?: string;
  codigo?: string;
  requiredCampos?: string[];
  camposPendentes?: boolean;
}): Promise<EnqueueCompletionResult> {
  const clientActionId = params.clientActionId || createClientActionId();
  const idSaidas = [...new Set(params.idSaidas.filter((id) => id > 0))];
  const photoUris = params.photoUris.slice(0, 3);
  const photoIds = photoUris.map(() => createPhotoId());

  await assertNoOppositePending(idSaidas, "ausente");

  const existing = await findPendingOutboxActionForSaidas(idSaidas);
  if (existing) {
    if (existing.kind !== "ausente") {
      throw new OutboxKindConflictError(
        "Há um envio pendente com status diferente para este pedido. Aguarde a sincronização e use Nova tentativa se necessário."
      );
    }
    const patched = await patchExistingDeliveryAction(existing, {
      motivoId: params.motivoId,
      observacao: params.observacao,
      photoUris,
      fotoObrigatoria: params.fotoObrigatoria,
      codigo: codigoForSaidas(idSaidas, params.codigo),
      requiredCampos: params.requiredCampos,
      camposPendentes: Boolean(params.camposPendentes),
    });
    applyLocalAusente(idSaidas);
    await useOutboxStore.getState().refresh();
    console.info(
      `[audit_entrega] outbox_reuse kind=ausente actionId=${patched.actionId} clientActionId=${existing.clientActionId} ids=${idSaidas.join(",")}`
    );
    if (!patched.camposPendentes) {
      void processOutboxQueue();
    }
    return { queued: true, actionId: patched.actionId, marcacao: buildLocalRouteMarcacao() };
  }

  const actionId = createActionId();
  const photoEntries = await copyPhotosForAction(actionId, photoUris);
  const action: OutboxDeliveryAction = {
    actionId,
    clientActionId,
    kind: "ausente",
    idSaidas,
    createdAt: Date.now(),
    attempts: 0,
    state: "pending",
    motivoId: params.motivoId,
    observacao: params.observacao,
    photos: photoEntries.map((p, index) => ({
      localUri: p.localUri,
      photoId: photoIds[index],
      status: "pending" as const,
    })),
    fotoObrigatoria: params.fotoObrigatoria,
    codigo: codigoForSaidas(idSaidas, params.codigo),
    requiredCampos: params.requiredCampos,
    camposPendentes: Boolean(params.camposPendentes),
    lastError: params.camposPendentes ? CAMPOS_OBRIGATORIOS_FILA_MSG : undefined,
  };
  await persistAction(action);
  applyLocalAusente(idSaidas);
  await useOutboxStore.getState().refresh();
  console.info(
    `[audit_entrega] outbox_enqueued kind=ausente actionId=${actionId} clientActionId=${clientActionId} ids=${idSaidas.join(",")} photos=${photoEntries.length}`
  );
  void import("../telemetry/telemetryClient").then(({ trackTelemetry }) =>
    trackTelemetry({
      event_name: "outbox_enqueued",
      client_action_id: clientActionId,
      id_saida: idSaidas[0] ?? null,
      props: { kind: "ausente", photo_count: photoEntries.length },
    })
  );
  if (!action.camposPendentes) {
    void processOutboxQueue();
  }
  return { queued: true, actionId, marcacao: buildLocalRouteMarcacao() };
}

export async function completeOutboxCamposPendentes(params: {
  actionId: string;
  kind: "entregue" | "ausente";
  body?: EntregueBody;
  motivoId?: number;
  observacao?: string;
  photoUris: string[];
  requiredCampos?: string[];
}): Promise<void> {
  const manifest = await loadManifest();
  const action = manifest.actions.find((a) => a.actionId === params.actionId);
  if (!action) {
    throw new Error("Item da fila não encontrado. Atualize a tela e tente de novo.");
  }
  const photoUris = (params.photoUris || []).slice(0, 3);
  const photoIds = photoUris.map(() => createPhotoId());
  const photoEntries = await copyPhotosForAction(action.actionId, photoUris);
  const next: OutboxDeliveryAction = {
    ...action,
    kind: params.kind,
    entregueBody: params.kind === "entregue" ? params.body : action.entregueBody,
    motivoId: params.kind === "ausente" ? params.motivoId : action.motivoId,
    observacao: params.kind === "ausente" ? params.observacao : action.observacao,
    photos: photoEntries.map((p, index) => ({
      localUri: p.localUri,
      photoId: photoIds[index],
      status: "pending" as const,
    })),
    requiredCampos: params.requiredCampos ?? action.requiredCampos,
    camposPendentes: false,
    lastError: undefined,
    state: "pending",
    attempts: 0,
  };
  await persistAction(next);
  await useOutboxStore.getState().refresh();
  await processOutboxQueue();
}

export async function enqueueDevolucaoCompletion(params: {
  idSaidas: number[];
  observacao?: string;
  recebidoPor: string;
  baseColetada?: string;
  photoUris: string[];
  clientActionId?: string;
  /** Se true, só enfileira; o caller dispara o sync (lote). */
  deferProcess?: boolean;
}): Promise<EnqueueCompletionResult> {
  const clientActionId = params.clientActionId || createClientActionId();
  const idSaidas = [...new Set(params.idSaidas.filter((id) => id > 0))];
  const photoUris = params.photoUris.slice(0, 3);
  const photoIds = photoUris.map(() => createPhotoId());
  const recebidoPor = (params.recebidoPor || "").trim();
  const baseColetada = (params.baseColetada || "").trim() || undefined;

  if (!recebidoPor) {
    throw new Error("Informe o nome de quem recebeu a devolução.");
  }
  if (photoIds.length === 0) {
    throw new Error("Tire a foto do comprovante de devolução antes de confirmar.");
  }

  await assertNoOppositePending(idSaidas, "devolucao");

  const existing = await findPendingOutboxActionForSaidas(idSaidas);
  if (existing) {
    if (existing.kind !== "devolucao") {
      throw new OutboxKindConflictError(
        "Há um envio pendente com status diferente para este pedido. Aguarde a sincronização e use Nova tentativa se necessário."
      );
    }
    applyLocalDevolucao(idSaidas);
    if (!params.deferProcess) {
      void processOutboxQueue();
    }
    return { queued: true, actionId: existing.actionId, marcacao: buildLocalRouteMarcacao() };
  }

  const actionId = createActionId();
  const photoEntries = await copyPhotosForAction(actionId, photoUris);
  const action: OutboxDeliveryAction = {
    actionId,
    clientActionId,
    kind: "devolucao",
    idSaidas,
    createdAt: Date.now(),
    attempts: 0,
    state: "pending",
    observacao: params.observacao,
    recebidoPor,
    baseColetada,
    photos: photoEntries.map((p, index) => ({
      localUri: p.localUri,
      photoId: photoIds[index],
      status: "pending" as const,
    })),
    fotoObrigatoria: true,
  };
  await persistAction(action);
  applyLocalDevolucao(idSaidas);
  await useOutboxStore.getState().refresh();
  void import("../telemetry/telemetryClient").then(({ trackTelemetry }) =>
    trackTelemetry({
      event_name: "outbox_enqueued",
      client_action_id: clientActionId,
      id_saida: idSaidas[0] ?? null,
      props: { kind: "devolucao", photo_count: photoEntries.length },
    })
  );
  if (!params.deferProcess) {
    void processOutboxQueue();
  }
  return { queued: true, actionId, marcacao: buildLocalRouteMarcacao() };
}
