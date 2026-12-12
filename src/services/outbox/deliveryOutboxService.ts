import type { EntregueBody } from "../../features/entregas/api";
import type { MarcacaoEntregaResponse } from "../../features/entregas/types";
import { useDeliveryStore } from "../../store/deliveryStore";
import { useOutboxStore, findPendingOutboxActionForSaidas } from "../../store/outboxStore";
import {
  copyPhotosForAction,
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
    applyLocalEntregue(idSaidas);
    console.info(
      `[audit_entrega] outbox_reuse kind=entregue actionId=${existing.actionId} clientActionId=${existing.clientActionId} ids=${idSaidas.join(",")}`
    );
    void processOutboxQueue();
    return { queued: true, actionId: existing.actionId, marcacao: buildLocalRouteMarcacao() };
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
  void processOutboxQueue();
  return { queued: true, actionId, marcacao: buildLocalRouteMarcacao() };
}

export async function enqueueAusenteCompletion(params: {
  idSaidas: number[];
  motivoId: number;
  observacao?: string;
  photoUris: string[];
  fotoObrigatoria: boolean;
  clientActionId?: string;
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
    applyLocalAusente(idSaidas);
    console.info(
      `[audit_entrega] outbox_reuse kind=ausente actionId=${existing.actionId} clientActionId=${existing.clientActionId} ids=${idSaidas.join(",")}`
    );
    void processOutboxQueue();
    return { queued: true, actionId: existing.actionId, marcacao: buildLocalRouteMarcacao() };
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
  void processOutboxQueue();
  return { queued: true, actionId, marcacao: buildLocalRouteMarcacao() };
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
