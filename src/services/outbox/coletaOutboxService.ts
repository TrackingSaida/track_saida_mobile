import { useOutboxStore } from "../../store/outboxStore";
import {
  emptyBaseLocalState,
  useColetaDaySnapshotStore,
} from "../../store/coletaDaySnapshotStore";
import type { TotaisColetaBase } from "../../features/operacao/coletasApi";
import { copyPhotosForAction, persistAction } from "./outboxStorage";
import {
  createActionId,
  createClientActionId,
  createPhotoId,
  isColetaVolumeOutboxKind,
  type ColetaLeituraItemPayload,
  type ColetaQuantidadesPayload,
  type OutboxDeliveryAction,
} from "./types";
import { processOutboxQueue } from "./syncEngine";
import { bumpTotais } from "./coletaTotaisHelpers";

export type EnqueueColetaResult = {
  queued: boolean;
  actionId: string;
  clientActionId: string;
};

export { unbumpTotais, rollbackColetaLeituraTotais } from "./coletaTotaisHelpers";

/**
 * Queue-first: bip de coleta entra na outbox; UI otimista via snapshot local.
 */
export async function enqueueColetaLeitura(params: {
  baseId: number;
  baseNome: string;
  dataOperacao: string;
  item: ColetaLeituraItemPayload;
  clientActionId?: string;
}): Promise<EnqueueColetaResult> {
  const clientActionId = params.clientActionId || createClientActionId();
  const codigoKey = (params.item.codigo || "").trim().toUpperCase();

  await useOutboxStore.getState().refresh();
  const existing = useOutboxStore.getState().actions.find(
    (a) =>
      a.kind === "coleta_leitura" &&
      a.state !== "done" &&
      a.baseId === params.baseId &&
      (a.item?.codigo || "").trim().toUpperCase() === codigoKey
  );
  if (existing) {
    void processOutboxQueue();
    return {
      queued: true,
      actionId: existing.actionId,
      clientActionId: existing.clientActionId,
    };
  }

  const actionId = createActionId();
  const action: OutboxDeliveryAction = {
    actionId,
    clientActionId,
    kind: "coleta_leitura",
    idSaidas: [],
    createdAt: Date.now(),
    attempts: 0,
    state: "pending",
    photos: [],
    fotoObrigatoria: false,
    baseId: params.baseId,
    baseNome: params.baseNome,
    dataOperacao: params.dataOperacao,
    item: params.item,
  };
  await persistAction(action);

  const snap = useColetaDaySnapshotStore.getState().snapshot;
  const prev = snap?.estadoPorBaseId[params.baseId] || emptyBaseLocalState();
  await useColetaDaySnapshotStore.getState().patchEstadoBase(params.baseId, {
    totaisLocais: bumpTotais(prev.totaisLocais, params.item.servico),
    pendentesLeitura: (prev.pendentesLeitura || 0) + 1,
    finalizadaLocal: false,
    idExecucao: prev.idExecucao,
  });

  await useOutboxStore.getState().refresh();
  console.info(
    `[audit_coleta] outbox_enqueued kind=coleta_leitura actionId=${actionId} baseId=${params.baseId} codigo=${codigoKey}`
  );
  void processOutboxQueue();
  return { queued: true, actionId, clientActionId };
}

/**
 * PRD-020.1: avulso de coleta offline (fotos locais → upload no sync).
 */
export async function enqueueColetaAvulso(params: {
  baseId: number;
  baseNome: string;
  dataOperacao: string;
  identificacao?: string | null;
  quantidade: number;
  photoUris: string[];
  fotoObrigatoria: boolean;
  campos?: Record<string, string>;
  clientActionId?: string;
}): Promise<EnqueueColetaResult> {
  const quantidade = Math.max(1, Math.floor(Number(params.quantidade) || 1));
  const clientActionId = params.clientActionId || createClientActionId();

  const snap = useColetaDaySnapshotStore.getState().snapshot;
  const prev = snap?.estadoPorBaseId[params.baseId] || emptyBaseLocalState();

  if (params.fotoObrigatoria && params.photoUris.length === 0) {
    throw new Error("É necessário enviar foto ao lançar avulso.");
  }

  const actionId = createActionId();
  const photoIds = params.photoUris.map(() => createPhotoId());
  const photoEntries = await copyPhotosForAction(actionId, params.photoUris);
  const action: OutboxDeliveryAction = {
    actionId,
    clientActionId,
    kind: "coleta_avulso",
    idSaidas: [],
    createdAt: Date.now(),
    attempts: 0,
    state: "pending",
    photos: photoEntries.map((p, index) => ({
      localUri: p.localUri,
      photoId: photoIds[index],
      status: "pending" as const,
    })),
    fotoObrigatoria: params.fotoObrigatoria,
    baseId: params.baseId,
    baseNome: params.baseNome,
    dataOperacao: params.dataOperacao,
    avulsoIdentificacao: params.identificacao ?? null,
    avulsoQuantidade: quantidade,
    ...(params.campos && Object.keys(params.campos).length
      ? { avulsoCampos: params.campos }
      : {}),
  };
  await persistAction(action);

  let totais = prev.totaisLocais;
  for (let i = 0; i < quantidade; i++) {
    totais = bumpTotais(totais, "Avulso");
  }
  await useColetaDaySnapshotStore.getState().patchEstadoBase(params.baseId, {
    totaisLocais: totais,
    finalizadaLocal: false,
    idExecucao: prev.idExecucao,
  });

  await useOutboxStore.getState().refresh();
  console.info(
    `[audit_coleta] outbox_enqueued kind=coleta_avulso actionId=${actionId} baseId=${params.baseId} qtd=${quantidade} photos=${photoEntries.length}`
  );
  void processOutboxQueue();
  return { queued: true, actionId, clientActionId };
}

/**
 * Coleta manual por quantidades (online ou offline): sempre enqueue.
 */
export async function enqueueColetaQuantidades(params: {
  baseId: number;
  baseNome: string;
  dataOperacao: string;
  quantidades: ColetaQuantidadesPayload;
  clientActionId?: string;
}): Promise<EnqueueColetaResult> {
  const q = params.quantidades;
  const shopee = Math.max(0, Math.floor(Number(q.shopee) || 0));
  const mercado_livre = Math.max(0, Math.floor(Number(q.mercado_livre) || 0));
  const avulso = Math.max(0, Math.floor(Number(q.avulso) || 0));
  const semVolume = Boolean(q.sem_volume);
  const acrescentar = Boolean(q.acrescentar);
  if (!semVolume && shopee + mercado_livre + avulso <= 0) {
    throw new Error("Informe ao menos uma quantidade.");
  }

  const clientActionId = params.clientActionId || createClientActionId();
  const actionId = createActionId();
  const snap = useColetaDaySnapshotStore.getState().snapshot;
  const prev = snap?.estadoPorBaseId[params.baseId] || emptyBaseLocalState();
  const totaisAntes = { ...prev.totaisLocais };
  const action: OutboxDeliveryAction = {
    actionId,
    clientActionId,
    kind: "coleta_quantidades",
    idSaidas: [],
    createdAt: Date.now(),
    attempts: 0,
    state: "pending",
    photos: [],
    fotoObrigatoria: false,
    baseId: params.baseId,
    baseNome: params.baseNome,
    dataOperacao: params.dataOperacao,
    quantidades: {
      shopee,
      mercado_livre,
      avulso,
      sem_volume: semVolume,
      ...(acrescentar ? { acrescentar: true } : {}),
      ...(q.g_categorias?.length ? { g_categorias: q.g_categorias } : {}),
    },
    totaisAntes,
  };
  await persistAction(action);

  let totais = { ...prev.totaisLocais };
  if (semVolume) {
    totais = { total: 0, shopee: 0, mercado_livre: 0, avulso: 0 };
  } else if (acrescentar) {
    totais = {
      shopee: totais.shopee + shopee,
      mercado_livre: totais.mercado_livre + mercado_livre,
      avulso: totais.avulso + avulso,
      total: 0,
    };
    totais.total = totais.shopee + totais.mercado_livre + totais.avulso;
  } else {
    totais = {
      shopee,
      mercado_livre,
      avulso,
      total: shopee + mercado_livre + avulso,
    };
  }
  await useColetaDaySnapshotStore.getState().patchEstadoBase(params.baseId, {
    totaisLocais: totais,
    finalizadaLocal: false,
    modoFinalizar: undefined,
    idExecucao: prev.idExecucao,
  });

  await useOutboxStore.getState().refresh();
  console.info(
    `[audit_coleta] outbox_enqueued kind=coleta_quantidades actionId=${actionId} baseId=${params.baseId} total=${totais.total} sem_volume=${semVolume}`
  );
  void processOutboxQueue();
  return { queued: true, actionId, clientActionId };
}

/**
 * Volume de coleta com falha de sync nesta base.
 * Pending/syncing não bloqueiam Finalizar — a fila ordena volume → finalizar.
 */
/** Finalizar desta base ainda na fila: a sessão seguinte espera o envio. */
export function baseTemFinalizarColetaAberto(baseId: number): boolean {
  return useOutboxStore.getState().openActions.some(
    (a) =>
      a.kind === "coleta_finalizar" &&
      a.baseId === baseId &&
      a.state !== "done"
  );
}

export function baseTemVolumeColetaPendente(baseId: number): boolean {
  const actions = useOutboxStore.getState().actions;
  return actions.some(
    (a) =>
      a.baseId === baseId &&
      isColetaVolumeOutboxKind(a.kind) &&
      a.state === "failed"
  );
}

export function mensagemErroVolumeColetaPendente(baseId: number): string | null {
  const actions = useOutboxStore.getState().actions;
  const failed = actions.filter(
    (a) =>
      a.baseId === baseId &&
      isColetaVolumeOutboxKind(a.kind) &&
      a.state === "failed"
  );
  if (failed.length > 0) {
    // Não expor lastError técnico (ex.: "Network Error") ao operador.
    return "Há pacotes com erro de envio nesta base. Você pode finalizar; toque em Tentar de novo na Fila para enviar.";
  }
  return null;
}

export async function enqueueColetaFinalizar(params: {
  baseId: number;
  baseNome: string;
  dataOperacao: string;
  idExecucao?: number | null;
  modo: "coletado" | "sem_volume";
  clientActionId?: string;
}): Promise<EnqueueColetaResult> {
  const clientActionId = params.clientActionId || createClientActionId();

  await useOutboxStore.getState().refresh();
  const existing = useOutboxStore.getState().openActions.find(
    (a) =>
      a.kind === "coleta_finalizar" &&
      a.state !== "done" &&
      a.baseId === params.baseId &&
      a.dataOperacao === params.dataOperacao
  );
  if (existing) {
    const reabriuFailed = existing.state === "failed" || existing.state === "syncing";
    // Re-finalizar após failed: drain só processa pending — precisa reabrir a ação.
    if (reabriuFailed) {
      await persistAction({
        ...existing,
        state: "pending",
        attempts: 0,
        lastError: undefined,
        finalizarModo: params.modo,
        idExecucao: params.idExecucao ?? existing.idExecucao,
      });
      await useOutboxStore.getState().refresh();
    }
    await useColetaDaySnapshotStore.getState().patchEstadoBase(params.baseId, {
      finalizadaLocal: true,
      modoFinalizar: params.modo,
      idExecucao: params.idExecucao ?? existing.idExecucao,
    });
    void import("../telemetry/telemetryClient").then(({ trackTelemetry }) =>
      trackTelemetry({
        event_name: "coleta_finalize_enqueued",
        client_action_id: existing.clientActionId,
        props: {
          kind: "coleta_finalizar",
          source: reabriuFailed ? "retry_existing_failed" : "existing",
          base_id: params.baseId,
        },
      })
    );
    void processOutboxQueue();
    return {
      queued: true,
      actionId: existing.actionId,
      clientActionId: existing.clientActionId,
    };
  }

  const actionId = createActionId();
  const action: OutboxDeliveryAction = {
    actionId,
    clientActionId,
    kind: "coleta_finalizar",
    idSaidas: [],
    createdAt: Date.now(),
    attempts: 0,
    state: "pending",
    photos: [],
    fotoObrigatoria: false,
    baseId: params.baseId,
    baseNome: params.baseNome,
    dataOperacao: params.dataOperacao,
    idExecucao: params.idExecucao ?? undefined,
    finalizarModo: params.modo,
  };
  await persistAction(action);
  await useColetaDaySnapshotStore.getState().patchEstadoBase(params.baseId, {
    finalizadaLocal: true,
    modoFinalizar: params.modo,
    idExecucao: params.idExecucao ?? null,
  });
  await useOutboxStore.getState().refresh();
  console.info(
    `[audit_coleta] outbox_enqueued kind=coleta_finalizar actionId=${actionId} baseId=${params.baseId} modo=${params.modo}`
  );
  void import("../telemetry/telemetryClient").then(({ trackTelemetry }) =>
    trackTelemetry({
      event_name: "coleta_finalize_enqueued",
      client_action_id: clientActionId,
      props: {
        kind: "coleta_finalizar",
        source: params.modo,
        base_id: params.baseId,
      },
    })
  );
  void processOutboxQueue();
  return { queued: true, actionId, clientActionId };
}
