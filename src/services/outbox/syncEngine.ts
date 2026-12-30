import axios, { type AxiosError } from "axios";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import { getEntrega, marcarEntregue, marcarAusente, marcarDevolver } from "../../features/entregas/api";
import {
  consultarResumoBaseColeta,
  enviarColetaUnica,
  finalizarColetaOperacional,
  iniciarColetaOperacional,
  lancarAvulsoColeta,
  lancarColetaManualOperacional,
  type ServicoColeta,
} from "../../features/operacao/coletasApi";
import { isNetworkOrTimeoutError, isTransientRefreshError } from "../apiClient";
import { isMaxFotosEventoError, uploadAvulsoFotoPending } from "../deliveryPhotoService";
import {
  loadManifest,
  persistAction,
  removeAction,
} from "./outboxStorage";
import {
  createPhotoId,
  isCamposPendentesOutbox,
  isColetaOutboxKind,
  isColetaVolumeOutboxKind,
  type OutboxDeliveryAction,
} from "./types";
import { isOnline, subscribeNetworkStatus } from "./networkStatus";
import { reloadPendingDeliveriesForSession } from "../sessionPendingReload";
import { useOutboxStore } from "../../store/outboxStore";
import { isPhotoCaptureActive } from "../../store/photoCaptureStore";
import { useDeliveryStore, buildApplyRouteSyncDeps } from "../../store/deliveryStore";
import {
  emptyBaseLocalState,
  useColetaDaySnapshotStore,
} from "../../store/coletaDaySnapshotStore";
import { useColetaTransferPendingStore } from "../../store/coletaTransferPendingStore";
import { useAuthStore } from "../../store/authStore";
import { permiteLeituraColeta, permiteManualColeta } from "../../utils/role";
import { rollbackColetaLeituraTotais, unbumpTotais } from "./coletaTotaisHelpers";
import { outboxTelemetryErrorCode } from "./friendlyOutboxError";
import {
  buildRouteReconcileDeps,
  reconcileActiveRouteState,
} from "../../features/entregas/utils/routeReconcile";
import { applyRouteSyncFromResponse } from "../../features/entregas/utils/routeActiveSync";
import {
  CAMPOS_OBRIGATORIOS_FILA_MSG,
  extractCamposFaltantes,
  isCamposObrigatoriosFaltando,
  unionCamposObrigatorios,
} from "../../features/entregas/utils/camposObrigatoriosUtils";
import {
  SKIPPED_MAX_FOTOS_KEY,
  uploadAusentePhotosForDeliveryIds,
  uploadDevolucaoPhotosForDeliveryIds,
  uploadEntreguePhotosForDeliveryIds,
} from "../../features/entregas/utils/deliveryPhotoBatch";

/** Owner só-manual (ex.: Giro) não pode iniciar sync em modo leitura. */
function metodoIniciarColeta(action: OutboxDeliveryAction): "codigo" | "coleta_manual" {
  if (action.kind === "coleta_leitura") return "codigo";
  if (action.kind === "coleta_quantidades") return "coleta_manual";
  const user = useAuthStore.getState().currentUser;
  if (!permiteLeituraColeta(user) && permiteManualColeta(user)) {
    return "coleta_manual";
  }
  return "codigo";
}

const MAX_ATTEMPTS = 5;
/** Teto de passagens por onda de sync — evita reentrada sem fim ao enfileirar durante o drain. */
const MAX_DRAIN_PASSES = 32;
const OBSOLETE_REPAIR_KEY = "outbox_obsolete_repair_v1";
let processing = false;
/** Coalesce: enqueue durante sync pede mais uma passagem (não dispara em paralelo). */
let needsAnotherPass = false;
let repairDone = false;
let stopEngine: (() => void) | null = null;
let pedidosRemovidosNaPassagem = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function registrarPedidoRemovido(quantidade: number): void {
  if (quantidade > 0) pedidosRemovidosNaPassagem += quantidade;
}

function publicarAvisoCargaRemovida(): void {
  const total = pedidosRemovidosNaPassagem;
  pedidosRemovidosNaPassagem = 0;
  if (total <= 0) return;
  const texto =
    total === 1 ? "Pedido removido da sua carga" : `${total} pedidos removidos da sua carga`;
  useOutboxStore.getState().setAvisoCargaRemovida(texto);
}

function auditSync(event: string, action: OutboxDeliveryAction, extra?: string): void {
  const base = `[audit_entrega] ${event} kind=${action.kind} actionId=${action.actionId} clientActionId=${action.clientActionId} ids=${action.idSaidas.join(",")} attempts=${action.attempts}`;
  if (extra) console.info(`${base} ${extra}`);
  else console.info(base);
}

function trackSyncStage(
  stage: "photos_ok" | "api_ok" | "fail",
  action: OutboxDeliveryAction,
  startedAt: number,
  props?: Record<string, unknown>
): void {
  void import("../telemetry/telemetryClient").then(({ trackTelemetry }) =>
    trackTelemetry({
      event_name: "outbox_sync_stage",
      client_action_id: action.clientActionId,
      id_saida: action.idSaidas[0] ?? null,
      duration_ms: Math.max(0, Date.now() - startedAt),
      stage,
      props: { kind: action.kind, ...(props || {}) },
    })
  );
}

function isAlreadyFinalizedError(e: unknown): boolean {
  const ax = e as AxiosError<{ detail?: string | { code?: string } }>;
  const detail = ax.response?.data?.detail;
  if (detail && typeof detail === "object" && detail.code === "STATUS_FINALIZADO") {
    return true;
  }
  return false;
}

type ColetaJaColetadoDetail = {
  code?: string;
  codigo?: string;
  id_saida?: number;
  base_origem?: string;
  base_destino?: string;
  message?: string;
};

function parseColetaJaColetadoDetail(e: unknown): ColetaJaColetadoDetail | null {
  if (!axios.isAxiosError(e) || e.response?.status !== 409) return null;
  const data = e.response?.data as
    | { detail?: unknown; code?: string; message?: string }
    | undefined;
  const detail = data?.detail;
  if (detail && typeof detail === "object") {
    return detail as ColetaJaColetadoDetail;
  }
  const text =
    typeof detail === "string"
      ? detail
      : typeof data?.message === "string"
        ? data.message
        : "";
  if (!/já coletad|ja coletad|duplicad/i.test(text) && data?.code !== "JA_COLETADO") {
    return null;
  }
  return {
    code: typeof data?.code === "string" ? data.code : "JA_COLETADO",
    message: text || "Código já coletado.",
  };
}

function isColetaJaColetadoError(e: unknown): boolean {
  const detail = parseColetaJaColetadoDetail(e);
  if (!detail) return false;
  if (detail.code === "JA_COLETADO" || detail.code === "COLETADO_OUTRA_BASE") return true;
  return /já coletad|ja coletad|duplicad/i.test(String(detail.message || detail.code || ""));
}

function isVolumeExistenteError(e: unknown): boolean {
  if (!axios.isAxiosError(e) || e.response?.status !== 409) return false;
  const detail = e.response?.data?.detail;
  if (detail && typeof detail === "object") {
    return String((detail as { code?: string }).code || "") === "VOLUME_EXISTENTE";
  }
  return false;
}

/** 409 do POST /manual quando o volume já existe (retry sem client_request_id match). */
function isColetaManualJaLancadoError(e: unknown): boolean {
  if (!axios.isAxiosError(e) || e.response?.status !== 409) return false;
  if (isVolumeExistenteError(e)) return false;
  const detail = e.response?.data?.detail;
  const text =
    typeof detail === "string"
      ? detail
      : detail && typeof detail === "object"
        ? String(
            (detail as { message?: string; mensagem?: string }).message ||
              (detail as { mensagem?: string }).mensagem ||
              (detail as { code?: string }).code ||
              ""
          )
        : "";
  return /já lançou|ja lancou|use editar/i.test(text);
}

/** 409 que realmente significa “já finalizado / sem volume já aplicado”. */
function isColetaFinalizarIdempotentError(e: unknown): boolean {
  if (!axios.isAxiosError(e) || e.response?.status !== 409) return false;
  // Recusa por volume existente não é sucesso: a fila deve falhar e reverter o grupo local.
  if (isVolumeExistenteError(e)) return false;
  const detail = e.response?.data?.detail;
  if (detail && typeof detail === "object") {
    const code = String((detail as { code?: string }).code || "");
    if (code === "VOLUME_EXISTENTE") return false;
    if (/JA_FINALIZ|JA_COLETAD|SEM_VOLUME|FINALIZAD/i.test(code)) return true;
    const msg = String((detail as { message?: string; mensagem?: string }).message || (detail as { mensagem?: string }).mensagem || "");
    if (/já (foi )?finaliz|já coletad|já.*sem volume|marcada como sem volume|participação.*finaliz/i.test(msg)) return true;
  }
  const text = typeof detail === "string" ? detail : "";
  return /já (foi )?finaliz|já coletad|já.*sem volume|marcada como sem volume|participação.*finaliz/i.test(text);
}

/** 422 do finalizar: participante sem quantidade no servidor. */
function isFinalizarSemVolumeHttpError(e: unknown): boolean {
  const msg = errorMessage(e);
  if (!/ao menos um pacote|informe coleta sem volume/i.test(msg)) return false;
  if (axios.isAxiosError(e) && e.response?.status === 422) return true;
  // Mensagem já remapeada / texto puro do detail.
  return true;
}

async function baseHasOpenColetaVolume(baseId: number, exceptActionId?: string): Promise<boolean> {
  if (!baseId) return false;
  const manifest = await loadManifest();
  return manifest.actions.some(
    (a) =>
      a.actionId !== exceptActionId &&
      a.baseId === baseId &&
      isColetaVolumeOutboxKind(a.kind) &&
      a.state !== "done"
  );
}

/**
 * Leituras já saíram da outbox (ok / já coletado / só QR) e o finalizar 422 não é erro real:
 * remove da fila em silêncio, sem banner nem Descartar.
 */
async function resolveColetaFinalizarNoopSemVolume(
  action: OutboxDeliveryAction
): Promise<void> {
  const baseId = action.baseId ?? 0;
  if (baseId > 0) {
    await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
      finalizadaLocal: false,
      modoFinalizar: undefined,
    });
  }
  await removeAction(action.actionId);
  auditSync("sync_finalizar_noop_sem_volume", action, "coleta_finalizar_422_sem_volume");
  await useOutboxStore.getState().refresh();
  if (baseId > 0) {
    // Mesma ordem do sync OK: refresh outbox → depois notifica a UI.
    useColetaTransferPendingStore.getState().notifyFinalizarRevertido(baseId);
    useColetaTransferPendingStore.getState().bumpTotaisEpoch(baseId);
  }
  const stillFailed = (await loadManifest()).actions.some((a) => a.state === "failed");
  if (!stillFailed) {
    useOutboxStore.getState().setLastSyncError(null);
  }
}

function isColetaLoteEmAndamentoError(e: unknown): boolean {
  if (!axios.isAxiosError(e) || e.response?.status !== 409) return false;
  const detail = e.response?.data?.detail;
  if (detail && typeof detail === "object") {
    return (detail as { code?: string }).code === "COLETA_LOTE_EM_ANDAMENTO";
  }
  return false;
}

function isColetaKindOrder(kind: OutboxDeliveryAction["kind"]): number {
  if (
    kind === "coleta_leitura" ||
    kind === "coleta_avulso" ||
    kind === "coleta_quantidades"
  ) {
    return 0;
  }
  if (kind === "coleta_finalizar") return 1;
  return 2;
}

function isColetaAvulsoEmAndamentoError(e: unknown): boolean {
  const ax = e as AxiosError<{ detail?: { code?: string } | string }>;
  const detail = ax.response?.data?.detail;
  if (detail && typeof detail === "object") {
    return (detail as { code?: string }).code === "COLETA_AVULSO_EM_ANDAMENTO";
  }
  return false;
}

function isColetaFinalizarEmAndamentoError(e: unknown): boolean {
  if (!axios.isAxiosError(e) || e.response?.status !== 409) return false;
  const detail = e.response?.data?.detail;
  if (detail && typeof detail === "object") {
    return (detail as { code?: string }).code === "COLETA_FINALIZAR_EM_ANDAMENTO";
  }
  return false;
}

async function uploadColetaAvulsoPhotos(
  action: OutboxDeliveryAction
): Promise<OutboxDeliveryAction> {
  const pending = action.photos.filter(
    (photo) => !(photo.status === "uploaded" && (photo.uploadedKeys?.length ?? 0) > 0)
  );
  if (pending.length === 0) return action;

  const updatedPhotos = [...action.photos];
  for (const photo of pending) {
    const photoId = photo.photoId || createPhotoId();
    const objectKey = await uploadAvulsoFotoPending({
      uri: photo.localUri,
      mimeType: "image/jpeg",
      filename: `avulso_${photoId}.jpg`,
      photoId,
    });
    const idx = updatedPhotos.findIndex((p) => p.localUri === photo.localUri);
    if (idx >= 0) {
      updatedPhotos[idx] = {
        ...updatedPhotos[idx],
        photoId,
        status: "uploaded",
        uploadedKeys: [objectKey],
      };
    }
  }
  const current = { ...action, photos: updatedPhotos };
  await persistAction(current);
  auditSync("sync_photos_ok", current, `uploaded=${pending.length}`);
  return current;
}

/**
 * FIFO global com agrupamento de coleta por base:
 * leituras da base X antes do finalizar da mesma base; não mistura finalizar B
 * no meio das leituras de A.
 */
export function orderOutboxQueue(actions: OutboxDeliveryAction[]): OutboxDeliveryAction[] {
  const delivery: OutboxDeliveryAction[] = [];
  const coletaByBase = new Map<number, OutboxDeliveryAction[]>();

  for (const action of actions) {
    if (!isColetaOutboxKind(action.kind)) {
      delivery.push(action);
      continue;
    }
    const baseId = action.baseId ?? 0;
    const list = coletaByBase.get(baseId) || [];
    list.push(action);
    coletaByBase.set(baseId, list);
  }

  for (const list of coletaByBase.values()) {
    list.sort((a, b) => {
      const ko = isColetaKindOrder(a.kind) - isColetaKindOrder(b.kind);
      if (ko !== 0) return ko;
      return a.createdAt - b.createdAt;
    });
  }

  type Group = { at: number; items: OutboxDeliveryAction[] };
  const groups: Group[] = [
    ...delivery.map((a) => ({ at: a.createdAt, items: [a] })),
    ...Array.from(coletaByBase.values()).map((items) => ({
      at: Math.min(...items.map((i) => i.createdAt)),
      items,
    })),
  ];
  groups.sort((a, b) => a.at - b.at);
  return groups.flatMap((g) => g.items);
}

async function stampIdExecucaoOnBaseActions(
  baseId: number,
  idExecucao: number
): Promise<void> {
  const manifest = await loadManifest();
  for (const action of manifest.actions) {
    if (
      isColetaOutboxKind(action.kind) &&
      action.baseId === baseId &&
      action.state === "pending" &&
      !action.idExecucao
    ) {
      await persistAction({ ...action, idExecucao });
    }
  }
  await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, { idExecucao });
}

async function ensureColetaExecucao(action: OutboxDeliveryAction): Promise<number> {
  const snap = useColetaDaySnapshotStore.getState().snapshot;
  const localId =
    (action.idExecucao && action.idExecucao > 0
      ? action.idExecucao
      : snap?.estadoPorBaseId[action.baseId ?? 0]?.idExecucao) || 0;

  const baseId = action.baseId;
  if (!baseId) {
    throw new Error("Ação de coleta sem baseId.");
  }
  const dataOperacao = action.dataOperacao;
  const metodo = metodoIniciarColeta(action);
  if (action.kind === "coleta_finalizar" && localId > 0) {
    await stampIdExecucaoOnBaseActions(baseId, localId);
    return localId;
  }
  try {
    // Leitura/avulso: iniciar reabre a participação se a base ainda estiver Em coleta.
    const exec = await iniciarColetaOperacional(baseId, {
      metodo,
      ...(dataOperacao ? { data_operacao: dataOperacao } : {}),
    });
    const id = Number(exec?.id_execucao) || 0;
    if (id > 0) {
      await stampIdExecucaoOnBaseActions(baseId, id);
      await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
        idExecucao: id,
        finalizadaLocal: false,
      });
      return id;
    }
  } catch (e) {
    if (axios.isAxiosError(e) && e.response?.status === 409) {
      const detail = e.response.data?.detail as
        | { pode_ajudar?: boolean; id_execucao?: number }
        | string
        | undefined;
      if (detail && typeof detail === "object" && detail.pode_ajudar) {
        const exec = await iniciarColetaOperacional(baseId, {
          metodo,
          ajudar: true,
          ...(dataOperacao ? { data_operacao: dataOperacao } : {}),
        });
        const id = Number(exec?.id_execucao) || 0;
        if (id > 0) {
          await stampIdExecucaoOnBaseActions(baseId, id);
          return id;
        }
      }
      if (detail && typeof detail === "object" && Number(detail.id_execucao) > 0) {
        const id = Number(detail.id_execucao);
        await stampIdExecucaoOnBaseActions(baseId, id);
        return id;
      }
      // Base já coletada: acréscimo segue com o id conhecido.
      if (localId > 0) {
        await stampIdExecucaoOnBaseActions(baseId, localId);
        return localId;
      }
      if (dataOperacao) {
        try {
          const resumo = await consultarResumoBaseColeta(baseId, dataOperacao);
          const fromResumo = Number(resumo?.id_execucao) || 0;
          if (fromResumo > 0) {
            await stampIdExecucaoOnBaseActions(baseId, fromResumo);
            return fromResumo;
          }
        } catch {
          /* segue */
        }
      }
      // Leituras ainda podem ir via lote (agregar cria execução); finalizar precisará de id.
      return 0;
    }
    throw e;
  }
  if (localId > 0) {
    await stampIdExecucaoOnBaseActions(baseId, localId);
    return localId;
  }
  return 0;
}

async function processColetaAction(action: OutboxDeliveryAction): Promise<void> {
  const startedAt = Date.now();
  let current: OutboxDeliveryAction = { ...action, state: "syncing" };
  await persistAction(current);
  await useOutboxStore.getState().refresh();
  auditSync("sync_start", current);

  const baseId = current.baseId ?? 0;
  const baseNome = (current.baseNome || "").trim();
  if (!baseId || !baseNome) {
    throw new Error("Ação de coleta incompleta (base).");
  }

  const idExecucao = await ensureColetaExecucao(current);
  if (idExecucao > 0) {
    current = { ...current, idExecucao };
    await persistAction(current);
  }

  if (current.kind === "coleta_leitura") {
    if (!current.item?.codigo) {
      throw new Error("Leitura de coleta sem código.");
    }
    try {
      const lote = await enviarColetaUnica({
        base: baseNome,
        item: {
          codigo: current.item.codigo,
          servico: current.item.servico as ServicoColeta,
          ...(current.item.qr_payload_raw
            ? { qr_payload_raw: current.item.qr_payload_raw }
            : {}),
          ...(current.item.is_grande ? { is_grande: true } : {}),
        },
        dataOperacao: current.dataOperacao,
        clientActionId: current.clientActionId,
      });
      const inseridos = Number(lote?.resumo?.inseridos) || 0;
      const saidasCriadas = Array.isArray(lote?.saidas_criadas) ? lote.saidas_criadas.length : 0;
      // QR-only / sem volume: API responde 200 com inseridos=0 e não agrega quantidade.
      if (inseridos === 0 && saidasCriadas === 0) {
        const servico = String(current.item.servico || "Avulso");
        const codigoZero = String(current.item.codigo);
        await rollbackColetaLeituraTotais({ baseId, servico });
        const transferStore = useColetaTransferPendingStore.getState();
        transferStore.bumpTotaisEpoch(baseId);
        transferStore.notifyLeituraDescartada(baseId, codigoZero);
        transferStore.setFeedback({
          baseId,
          tipo: "ja_coletado",
          mensagem:
            "Pacote não entrou no servidor (já coletado ou só atualizou o QR). Totais atualizados.",
          codigo: codigoZero,
        });
        auditSync("sync_coleta_sem_volume", current, "coleta_lote_inseridos_0");
        const prevZero =
          useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId] ||
          emptyBaseLocalState();
        await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
          idExecucao: idExecucao || prevZero.idExecucao,
        });
      } else {
        const prevOk =
          useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId] ||
          emptyBaseLocalState();
        await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
          pendentesLeitura: Math.max(0, (prevOk.pendentesLeitura || 0) - 1),
          idExecucao: idExecucao || prevOk.idExecucao,
        });
      }
    } catch (e) {
      if (isColetaLoteEmAndamentoError(e)) {
        // Outro request ainda processando o mesmo action id — retenta depois.
        throw e;
      }
      const dup = parseColetaJaColetadoDetail(e);
      if (!dup && !isColetaJaColetadoError(e)) throw e;

      const servico = String(current.item.servico || "Avulso");
      await rollbackColetaLeituraTotais({ baseId, servico });
      const transferStore = useColetaTransferPendingStore.getState();
      transferStore.bumpTotaisEpoch(baseId);

      if (dup?.code === "COLETADO_OUTRA_BASE" && Number(dup.id_saida) > 0) {
        const codigoDup = String(dup.codigo || current.item.codigo);
        const origem = String(dup.base_origem || "").trim() || "outra base";
        const destino = String(dup.base_destino || baseNome).trim() || baseNome;
        await transferStore.upsert({
          actionId: current.actionId,
          codigo: codigoDup,
          id_saida: Number(dup.id_saida),
          baseOrigem: origem,
          baseDestino: destino,
          baseDestinoId: baseId,
          servico,
          dataOperacao: current.dataOperacao || "",
          createdAt: Date.now(),
        });
        transferStore.setFeedback({
          baseId,
          tipo: "outra_base",
          mensagem: `Já coletado para ${origem}. Confirme a transferência.`,
          codigo: codigoDup,
        });
        auditSync("sync_coleta_outra_base", current, "coleta_coletado_outra_base");
        // Remove da outbox sem tratar como sucesso de coleta nesta base.
        await removeAction(action.actionId);
        return;
      }

      const codigoJa = String(dup?.codigo || current.item.codigo);
      transferStore.notifyLeituraDescartada(baseId, codigoJa);
      transferStore.setFeedback({
        baseId,
        tipo: "ja_coletado",
        mensagem: "Código já coletado nesta base. Totais atualizados.",
        codigo: codigoJa,
      });
      auditSync("sync_mark_already_finalized", current, "coleta_ja_coletado");
      const prev =
        useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId] ||
        emptyBaseLocalState();
      await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
        idExecucao: idExecucao || prev.idExecucao,
      });
    }
  } else if (current.kind === "coleta_avulso") {
    const quantidade = Math.max(1, Math.floor(Number(current.avulsoQuantidade) || 1));
    if (current.fotoObrigatoria && current.photos.length === 0) {
      throw new Error("Avulso sem foto obrigatória na fila.");
    }
    current = await uploadColetaAvulsoPhotos(current);
    trackSyncStage("photos_ok", current, startedAt, {
      photo_count: current.photos.length,
    });
    const fotoObjectKeys = current.photos
      .map((p) => (p.uploadedKeys && p.uploadedKeys[0]) || "")
      .filter(Boolean);
    const photoIds = current.photos.map((p) => p.photoId || createPhotoId());
    try {
      await lancarAvulsoColeta({
        base: baseNome,
        identificacao: current.avulsoIdentificacao ?? null,
        quantidade,
        fotoObjectKeys,
        photoIds,
        campos: current.avulsoCampos,
        dataOperacao: current.dataOperacao,
        clientActionId: current.clientActionId,
      });
    } catch (e) {
      if (isColetaAvulsoEmAndamentoError(e)) throw e;
      throw e;
    }
    const prev =
      useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId] ||
      emptyBaseLocalState();
    await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
      idExecucao: idExecucao || prev.idExecucao,
    });
  } else if (current.kind === "coleta_quantidades") {
    const q = current.quantidades;
    if (!q) {
      throw new Error("Ação de quantidades sem payload.");
    }
    try {
      await lancarColetaManualOperacional(
        {
          base_id: baseId,
          data_operacao: current.dataOperacao || "",
          shopee: Math.max(0, Math.floor(Number(q.shopee) || 0)),
          mercado_livre: Math.max(0, Math.floor(Number(q.mercado_livre) || 0)),
          avulso: Math.max(0, Math.floor(Number(q.avulso) || 0)),
          sem_volume: Boolean(q.sem_volume),
          origem_cliente: "mobile",
          ...(q.acrescentar ? { acrescentar: true } : {}),
          ...(q.g_categorias?.length ? { g_categorias: q.g_categorias } : {}),
        },
        { clientActionId: current.clientActionId }
      );
    } catch (e) {
      if (isColetaManualJaLancadoError(e)) {
        auditSync("sync_mark_already_finalized", current, "coleta_quantidades_409");
      } else {
        throw e;
      }
    }
    const prev =
      useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId] ||
      emptyBaseLocalState();
    await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
      idExecucao: idExecucao || prev.idExecucao,
    });
  } else if (current.kind === "coleta_finalizar") {
    const volumePendente = (await loadManifest()).actions.some(
      (a) =>
        a.actionId !== current.actionId &&
        a.baseId === baseId &&
        isColetaVolumeOutboxKind(a.kind) &&
        (a.state === "pending" || a.state === "syncing" || a.state === "failed")
    );
    if (volumePendente) {
      throw new Error(
        "Há pacotes desta base ainda não sincronizados. Aguarde o envio ou toque em Tentar de novo antes de finalizar."
      );
    }
    if (current.finalizarModo === "sem_volume") {
      try {
        await lancarColetaManualOperacional(
          {
            base_id: baseId,
            data_operacao: current.dataOperacao || "",
            shopee: 0,
            mercado_livre: 0,
            avulso: 0,
            sem_volume: true,
            origem_cliente: "mobile",
          },
          { clientActionId: current.clientActionId }
        );
      } catch (e) {
        if (isVolumeExistenteError(e)) {
          await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
            finalizadaLocal: false,
            modoFinalizar: undefined,
          });
          auditSync("sync_volume_existente", current, "coleta_sem_volume_volume_existente");
          throw e;
        }
        if (isColetaManualJaLancadoError(e) || isColetaFinalizarIdempotentError(e)) {
          auditSync("sync_mark_already_finalized", current, "coleta_sem_volume_409");
        } else {
          throw e;
        }
      }
    } else {
      let execId = current.idExecucao || idExecucao;
      if (!execId || execId <= 0) {
        execId = await ensureColetaExecucao(current);
      }
      if (!execId || execId <= 0) {
        throw new Error("Não foi possível obter a execução para finalizar a coleta.");
      }
      try {
        await finalizarColetaOperacional(execId, {
          clientActionId: current.clientActionId,
        });
      } catch (e) {
        if (isColetaFinalizarEmAndamentoError(e)) {
          throw e;
        }
        if (isColetaFinalizarIdempotentError(e)) {
          auditSync("sync_mark_already_finalized", current, "coleta_finalizar_409");
        } else if (isFinalizarSemVolumeHttpError(e)) {
          const volumeAberto = await baseHasOpenColetaVolume(baseId, current.actionId);
          if (volumeAberto) {
            throw new Error(
              "Os pacotes desta base ainda não chegaram ao servidor. Sincronize (ou toque em Tentar de novo) e finalize de novo."
            );
          }
          // Não é erro real: leituras já resolvidas (ok / já coletado / só QR).
          await resolveColetaFinalizarNoopSemVolume(current);
          trackSyncStage("api_ok", current, startedAt);
          return;
        } else {
          throw e;
        }
      }
      await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
        finalizadaLocal: true,
        pendentesLeitura: 0,
        idExecucao: execId,
      });
    }
    await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
      finalizadaLocal: true,
      pendentesLeitura: 0,
      modoFinalizar: current.finalizarModo || "coletado",
    });
    // bumpTotaisEpoch só depois de removeAction+refresh — senão a UI ainda vê
    // finalizar na outbox e não pinta Coletada.
  }

  await removeAction(action.actionId);
  if (current.kind === "coleta_finalizar" && baseId > 0) {
    await useOutboxStore.getState().refresh();
    useColetaTransferPendingStore.getState().bumpTotaisEpoch(baseId);
  }
  auditSync("sync_ok", current);
  trackSyncStage("api_ok", current, startedAt);
}

function obsoleteActionReason(e: unknown): string | null {
  const ax = e as AxiosError<{
    detail?: { code?: string; reason?: string };
  }>;
  const detail = ax.response?.data?.detail;
  if (ax.response?.status !== 409 || detail?.code !== "ACAO_PEDIDO_OBSOLETA") {
    return null;
  }
  return detail.reason || "REATRIBUIDO";
}

/** 4xx de regra/negócio: não adianta retentar em loop. */
function isPermanentSyncError(e: unknown): boolean {
  if (axios.isAxiosError(e)) {
    const status = e.response?.status;
    if (status == null) return false;
    if (status === 401 || status === 408 || status === 429) return false;
    if (isColetaFinalizarEmAndamentoError(e) || isColetaLoteEmAndamentoError(e)) return false;
    return status >= 400 && status < 500;
  }
  const msg = e instanceof Error ? e.message : String(e);
  // MAX_FOTOS_EVENTO é tratado como soft-success no upload (não permanente aqui).
  return /CAMPOS_OBRIGATORIOS|STATUS_INVALIDO|STATUS_FINALIZADO|FOTO_OBRIGATORIA|REQUER_NOVA_TENTATIVA|\b422\b|\b403\b|\b404\b/i.test(
    msg
  ) && !/MAX_FOTOS_EVENTO/i.test(msg);
}

function errorMessage(e: unknown): string {
  if (axios.isAxiosError(e)) {
    const detail = e.response?.data?.detail;
    if (typeof detail === "string" && detail.trim()) return detail.trim();
    if (detail && typeof detail === "object") {
      const obj = detail as { message?: string; code?: string };
      if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
      if (typeof obj.code === "string" && obj.code.trim()) return obj.code.trim();
    }
    if (e.message) return e.message;
  }
  if (e instanceof Error && e.message.trim()) return e.message.trim();
  return String(e);
}

async function loadActionSnapshot(actionId: string): Promise<OutboxDeliveryAction | null> {
  const manifest = await loadManifest();
  return manifest.actions.find((a) => a.actionId === actionId) ?? null;
}

/** Após crash, ação pode ficar em "syncing" e nunca mais entrar na fila. */
async function recoverStuckSyncingActions(): Promise<void> {
  const manifest = await loadManifest();
  for (const action of manifest.actions) {
    if (action.state === "syncing") {
      await persistAction({ ...action, state: "pending" });
      console.warn(`[audit_entrega] sync_recover_stuck actionId=${action.actionId}`);
    }
  }
}

async function deleteOrphanPhotos(action: OutboxDeliveryAction): Promise<void> {
  for (const photo of action.photos) {
    if (!photo.localUri) continue;
    try {
      await FileSystem.deleteAsync(photo.localUri, { idempotent: true });
    } catch {
      /* arquivo local já ausente */
    }
  }
}

async function discardObsoleteAction(
  action: OutboxDeliveryAction,
  quantidade = action.idSaidas.length
): Promise<void> {
  await deleteOrphanPhotos(action);
  await removeAction(action.actionId);
  registrarPedidoRemovido(quantidade > 0 ? quantidade : 1);
  auditSync("sync_discard_obsolete_action", action);
  const manifest = await loadManifest();
  const stillFailed = manifest.actions.some((item) => item.state === "failed");
  if (!stillFailed) {
    useOutboxStore.getState().setLastSyncError(null);
  }
  await reconcileActiveRouteState(buildRouteReconcileDeps(useDeliveryStore.getState)).catch(
    () => undefined
  );
}

async function repairObsoleteFailedActions(): Promise<void> {
  if (repairDone) return;
  try {
    if ((await SecureStore.getItemAsync(OBSOLETE_REPAIR_KEY)) === "1") {
      repairDone = true;
      return;
    }
  } catch {
    /* segue e tenta reparar nesta execução */
  }
  if (!(await isOnline())) return;

  const manifest = await loadManifest();
  const failed = manifest.actions.filter((action) => action.state === "failed");
  for (const action of failed) {
    const obsoleteIds: number[] = [];
    try {
      for (const idSaida of action.idSaidas) {
        try {
          await getEntrega(idSaida);
        } catch (error) {
          if (isTransientRefreshError(error) || isNetworkOrTimeoutError(error)) {
            return;
          }
          if (obsoleteActionReason(error)) {
            obsoleteIds.push(idSaida);
          }
        }
      }
    } catch {
      return;
    }
    if (obsoleteIds.length === 0) continue;
    if (obsoleteIds.length === action.idSaidas.length) {
      await discardObsoleteAction(action, obsoleteIds.length);
      continue;
    }
    const drop = new Set(obsoleteIds);
    await persistAction({
      ...action,
      idSaidas: action.idSaidas.filter((id) => !drop.has(id)),
    });
    registrarPedidoRemovido(obsoleteIds.length);
    auditSync("sync_discard_obsolete_item", action, `ids=${obsoleteIds.join(",")}`);
  }

  try {
    await SecureStore.setItemAsync(OBSOLETE_REPAIR_KEY, "1");
  } catch {
    /* a próxima abertura tenta de novo se a marca não gravar */
    return;
  }
  repairDone = true;
  await useOutboxStore.getState().refresh();
}

async function uploadActionPhotos(action: OutboxDeliveryAction): Promise<OutboxDeliveryAction> {
  const pending = action.photos
    .map((photo, index) => ({ photo, index }))
    .filter(
      ({ photo }) => !(photo.status === "uploaded" && (photo.uploadedKeys?.length ?? 0) > 0)
    );

  if (pending.length === 0) return action;

  const photoIds = pending.map(({ photo }) => photo.photoId || createPhotoId());
  const uris = pending.map(({ photo }) => photo.localUri);
  const headers = { "X-Client-Action-Id": action.clientActionId };
  const keys =
    action.kind === "entregue"
      ? await uploadEntreguePhotosForDeliveryIds(uris, action.idSaidas, photoIds, headers)
      : action.kind === "devolucao"
        ? await uploadDevolucaoPhotosForDeliveryIds(uris, action.idSaidas, photoIds, headers)
        : await uploadAusentePhotosForDeliveryIds(uris, action.idSaidas, photoIds, headers);

  const updatedPhotos = [...action.photos];
  pending.forEach(({ photo, index }, i) => {
    updatedPhotos[index] = {
      ...photo,
      photoId: photoIds[i],
      status: "uploaded",
      uploadedKeys: [keys[i]],
    };
  });
  const current = { ...action, photos: updatedPhotos };
  await persistAction(current);
  auditSync("sync_photos_ok", current, `uploaded=${pending.length}`);
  return current;
}

async function markActionOnServer(
  action: OutboxDeliveryAction
): Promise<{ marked: number; obsolete: number }> {
  const headers = { "X-Client-Action-Id": action.clientActionId };
  let lastResponse:
    | Awaited<ReturnType<typeof marcarEntregue>>
    | Awaited<ReturnType<typeof marcarDevolver>>
    | null = null;
  let marked = 0;
  let obsolete = 0;

  for (const idSaida of action.idSaidas) {
    try {
      if (action.kind === "entregue") {
        lastResponse = await marcarEntregue(idSaida, action.entregueBody, headers);
      } else if (action.kind === "devolucao") {
        const recebidoPor = (action.recebidoPor || "").trim();
        if (!recebidoPor) {
          throw new Error("Informe o nome de quem recebeu a devolução.");
        }
        lastResponse = await marcarDevolver(
          idSaida,
          {
            recebido_por: recebidoPor,
            base_coletada: (action.baseColetada || "").trim() || null,
            observacao: action.observacao || null,
          },
          headers
        );
      } else if (action.motivoId != null) {
        lastResponse = await marcarAusente(
          idSaida,
          action.motivoId,
          action.observacao,
          headers
        );
      }
      marked += 1;
    } catch (e) {
      if (isAlreadyFinalizedError(e)) {
        auditSync("sync_mark_already_finalized", action, `id_saida=${idSaida}`);
        marked += 1;
        continue;
      }
      const obsoleteReason = obsoleteActionReason(e);
      if (obsoleteReason) {
        obsolete += 1;
        auditSync(
          "sync_discard_obsolete_item",
          action,
          `id_saida=${idSaida} reason=${obsoleteReason}`
        );
        continue;
      }
      throw e;
    }
  }

  if (lastResponse?.rota_sync) {
    const get = useDeliveryStore.getState;
    const set = useDeliveryStore.setState;
    await applyRouteSyncFromResponse(
      lastResponse.rota_sync,
      buildApplyRouteSyncDeps(get, set)
    );
    await reconcileActiveRouteState(buildRouteReconcileDeps(get));
  } else {
    // Reatribuições podem retirar o item da rota no servidor sem rota_sync na ação antiga.
    await reconcileActiveRouteState(buildRouteReconcileDeps(useDeliveryStore.getState)).catch(
      () => undefined
    );
  }
  return { marked, obsolete };
}

async function processOneAction(action: OutboxDeliveryAction): Promise<void> {
  if (isColetaOutboxKind(action.kind)) {
    await processColetaAction(action);
    return;
  }

  const startedAt = Date.now();
  let current: OutboxDeliveryAction = { ...action, state: "syncing" };
  await persistAction(current);
  auditSync("sync_start", current);

  if (current.photos.length > 0) {
    try {
      current = await uploadActionPhotos(current);
      trackSyncStage("photos_ok", current, startedAt, {
        photo_count: current.photos.length,
      });
    } catch (error) {
      if (obsoleteActionReason(error)) {
        await discardObsoleteAction(current);
        return;
      }
      // Limite de fotos no servidor: segue para marcar (idempotente se já ENTREGUE).
      if (isMaxFotosEventoError(error)) {
        auditSync("sync_photos_max_fotos_soft", current);
        const softPhotos = current.photos.map((photo) =>
          photo.status === "uploaded" && (photo.uploadedKeys?.length ?? 0) > 0
            ? photo
            : {
                ...photo,
                status: "uploaded" as const,
                uploadedKeys: [SKIPPED_MAX_FOTOS_KEY],
              }
        );
        current = { ...current, photos: softPhotos };
        await persistAction(current);
      } else {
        throw error;
      }
    }
  }

  const resultado = await markActionOnServer(current);
  if (resultado.marked === 0 && resultado.obsolete > 0) {
    await discardObsoleteAction(current, resultado.obsolete);
    return;
  }
  if (resultado.obsolete > 0) registrarPedidoRemovido(resultado.obsolete);
  await removeAction(action.actionId);
  auditSync("sync_ok", current);
  trackSyncStage("api_ok", current, startedAt);
}

async function hasPendingOutboxActions(): Promise<boolean> {
  const manifest = await loadManifest();
  return manifest.actions.some((a) => a.state === "pending");
}

/**
 * Uma passagem: processa o snapshot atual de ações `pending`.
 * `failed` só volta com retry manual (evita loop infinito a cada 30s).
 */
async function drainPendingOutboxOnce(): Promise<void> {
  await repairObsoleteFailedActions();
  await recoverStuckSyncingActions();
  const manifest = await loadManifest();
  const hasFailedAlready = manifest.actions.some((a) => a.state === "failed");
  if (!hasFailedAlready) {
    useOutboxStore.getState().setLastSyncError(null);
  }

  let allActions = (await loadManifest()).actions;
  // Failed legado (422 sem volume): limpa em silêncio se não há mais volume na outbox.
  for (const a of allActions) {
    if (a.kind !== "coleta_finalizar" || a.state !== "failed" || a.baseId == null) continue;
    const err = String(a.lastError || "");
    if (!/ao menos um pacote|informe coleta sem volume|não há volume desta coleta/i.test(err)) {
      continue;
    }
    const volumeAberto = await baseHasOpenColetaVolume(a.baseId, a.actionId);
    if (volumeAberto) continue;
    await resolveColetaFinalizarNoopSemVolume(a);
  }
  allActions = (await loadManifest()).actions;
  const MSG_FINALIZAR_VOLUME_FAILED =
    "Há pacotes com erro de envio nesta base. Toque em Tentar de novo na Fila antes de finalizar.";
  // Finalizar pending bloqueado por volume failed: grava lastError (senão Fila fica muda).
  let anotouFinalizarBloqueado = false;
  for (const a of allActions) {
    if (a.kind !== "coleta_finalizar" || a.state !== "pending" || a.baseId == null) continue;
    const volumeFailed = allActions.some(
      (v) =>
        v.actionId !== a.actionId &&
        v.baseId === a.baseId &&
        isColetaVolumeOutboxKind(v.kind) &&
        v.state === "failed"
    );
    if (!volumeFailed) continue;
    if (a.lastError === MSG_FINALIZAR_VOLUME_FAILED) continue;
    await persistAction({ ...a, lastError: MSG_FINALIZAR_VOLUME_FAILED });
    anotouFinalizarBloqueado = true;
  }
  if (anotouFinalizarBloqueado) {
    await useOutboxStore.getState().refresh();
  }
  // Não processa finalizar enquanto houver volume da mesma base (pending/syncing/failed).
  // Evita loop a cada 30s com volume failed (só volta via Tentar de novo).
  const queue = orderOutboxQueue(
    allActions.filter((a) => {
      if (a.state !== "pending") return false;
      if ((a.kind === "entregue" || a.kind === "ausente") && a.camposPendentes) {
        return false;
      }
      if (a.kind === "coleta_finalizar" && a.baseId != null) {
        const volumeBloqueia = allActions.some(
          (v) =>
            v.actionId !== a.actionId &&
            v.baseId === a.baseId &&
            isColetaVolumeOutboxKind(v.kind) &&
            (v.state === "pending" || v.state === "syncing" || v.state === "failed")
        );
        if (volumeBloqueia) return false;
      }
      return true;
    })
  );

  for (const action of queue) {
    if (!(await isOnline())) break;

    try {
      await Promise.race([
        processOneAction(action),
        new Promise<never>((_, reject) => {
          setTimeout(
            () =>
              reject(
                new Error(
                  "Tempo esgotado ao enviar a entrega. Verifique a internet e toque em Tentar de novo."
                )
              ),
            120_000
          );
        }),
      ]);
    } catch (e) {
      let msg = errorMessage(e);
      // Rede de segurança: 422 sem volume e outbox de volume vazia → noop (não failed).
      if (action.kind === "coleta_finalizar" && isFinalizarSemVolumeHttpError(e)) {
        const baseId = action.baseId ?? 0;
        const volumeIssue = await baseHasOpenColetaVolume(baseId, action.actionId);
        if (!volumeIssue) {
          await resolveColetaFinalizarNoopSemVolume(
            (await loadActionSnapshot(action.actionId)) ?? action
          );
          continue;
        }
        msg =
          "Os pacotes desta base ainda não chegaram ao servidor. Sincronize (ou toque em Tentar de novo) e finalize de novo.";
      }
      // Finalizar enfileirado cedo: volume ainda na fila — reagenda sem gastar attempt.
      const finalizarAguardandoVolume =
        action.kind === "coleta_finalizar" &&
        (/ainda não sincronizados|ainda não chegaram ao servidor/i.test(msg) ||
          isColetaFinalizarEmAndamentoError(e));
      // Preserva progresso de fotos já persistido (não sobrescreve com snapshot velho).
      const latest = (await loadActionSnapshot(action.actionId)) ?? action;
      const camposFaltando = isCamposObrigatoriosFaltando(e) || isCamposObrigatoriosFaltando(msg);
      const permanent = isPermanentSyncError(e) && !camposFaltando;
      const attempts =
        finalizarAguardandoVolume || camposFaltando
          ? latest.attempts
          : permanent
            ? MAX_ATTEMPTS
            : latest.attempts + 1;
      const failed: OutboxDeliveryAction = {
        ...latest,
        attempts,
        state:
          finalizarAguardandoVolume || camposFaltando
            ? "pending"
            : attempts >= MAX_ATTEMPTS || permanent
              ? "failed"
              : "pending",
        camposPendentes: camposFaltando ? true : latest.camposPendentes,
        requiredCampos: camposFaltando
          ? unionCamposObrigatorios(
              latest.requiredCampos,
              extractCamposFaltantes(e)
            )
          : latest.requiredCampos,
        // Adiamento: grava mensagem de espera na Fila (não deixar lastError em branco).
        lastError: finalizarAguardandoVolume
          ? msg
          : camposFaltando
            ? CAMPOS_OBRIGATORIOS_FILA_MSG
            : msg,
      };
      await persistAction(failed);
      if (
        failed.state === "failed" &&
        failed.kind === "coleta_finalizar" &&
        typeof failed.baseId === "number" &&
        failed.baseId > 0
      ) {
        // Outro erro permanente de finalizar: reverte otimismo local.
        await useColetaDaySnapshotStore.getState().patchEstadoBase(failed.baseId, {
          finalizadaLocal: false,
          modoFinalizar: undefined,
        });
        useColetaTransferPendingStore.getState().notifyFinalizarRevertido(failed.baseId, msg);
      }
      if (!finalizarAguardandoVolume && !camposFaltando) {
        useOutboxStore.getState().setLastSyncError(msg);
      }
      auditSync(
        finalizarAguardandoVolume
          ? "sync_defer_finalizar"
          : failed.state === "failed"
            ? "sync_failed_final"
            : "sync_fail",
        failed,
        `permanent=${permanent} error=${msg.replace(/\s+/g, "_").slice(0, 160)}`
      );
      if (!finalizarAguardandoVolume) {
        trackSyncStage("fail", failed, action.createdAt || Date.now(), {
          error_code: msg.replace(/\s+/g, "_").slice(0, 80),
        });
        if (isColetaOutboxKind(failed.kind)) {
          const errorCode = outboxTelemetryErrorCode(e);
          void import("../telemetry/telemetryClient").then(({ trackTelemetry }) =>
            trackTelemetry({
              event_name: "coleta_sync_fail",
              client_action_id: failed.clientActionId,
              id_saida: failed.idSaidas[0] ?? null,
              props: {
                kind: failed.kind,
                error_code: errorCode,
                source: failed.state === "failed" ? "final" : "retryable",
                ...(typeof failed.baseId === "number" ? { base_id: failed.baseId } : {}),
              },
            })
          );
        }
      }

      if (isNetworkOrTimeoutError(e)) break;
      // Adiamento: não dorme — sai do loop; volume failed só retoma com retry manual.
      if (finalizarAguardandoVolume) break;
      if (failed.state === "pending") {
        await sleep(Math.min(2000 * attempts + Math.floor(Math.random() * 400), 8000));
      }
    }
  }
}

/**
 * Processa só ações `pending`.
 * Enqueues durante o drain coalescem em `needsAnotherPass` (com teto por onda).
 * `failed` só volta com retry manual (evita loop infinito a cada 30s).
 */
export async function processOutboxQueue(): Promise<void> {
  if (processing) {
    needsAnotherPass = true;
    return;
  }
  // Não disputa rádio/CPU com a câmera do comprovante (PRD-014).
  if (isPhotoCaptureActive()) return;
  if (!(await isOnline())) return;

  processing = true;
  pedidosRemovidosNaPassagem = 0;
  useOutboxStore.getState().setSyncing(true);
  let drainPasses = 0;

  try {
    while (drainPasses < MAX_DRAIN_PASSES) {
      drainPasses += 1;
      needsAnotherPass = false;
      await drainPendingOutboxOnce();

      if (!needsAnotherPass) break;
      if (!(await hasPendingOutboxActions())) {
        needsAnotherPass = false;
        break;
      }
      if (!(await isOnline()) || isPhotoCaptureActive()) break;
    }

    if (drainPasses >= MAX_DRAIN_PASSES && needsAnotherPass) {
      // Restante fica para o intervalo/rede/manual — não gira sem fim.
      console.warn(
        `[audit_entrega] sync_drain_cap_reached passes=${drainPasses} max=${MAX_DRAIN_PASSES}`
      );
      needsAnotherPass = false;
    }
  } finally {
    publicarAvisoCargaRemovida();
    processing = false;
    useOutboxStore.getState().setSyncing(false);
    await useOutboxStore.getState().refresh();

    const resume =
      needsAnotherPass &&
      drainPasses < MAX_DRAIN_PASSES &&
      !isPhotoCaptureActive();
    needsAnotherPass = false;
    if (resume) {
      void processOutboxQueue();
    }
  }
}

/** Evita tempestade de sync quando NetInfo oscila (PRD-016 histerese). */
const NETWORK_ONLINE_HYSTERESIS_MS = 2500;

export function startSyncEngine(): () => void {
  stopEngine?.();
  void processOutboxQueue();

  let onlineStableTimer: ReturnType<typeof setTimeout> | null = null;
  const unsubNet = subscribeNetworkStatus((online) => {
    if (onlineStableTimer) {
      clearTimeout(onlineStableTimer);
      onlineStableTimer = null;
    }
    if (!online) return;
    onlineStableTimer = setTimeout(() => {
      onlineStableTimer = null;
      void processOutboxQueue();
      // Recompõe a lista da sessão mesmo fora da home e com roteirização desligada.
      void reloadPendingDeliveriesForSession();
    }, NETWORK_ONLINE_HYSTERESIS_MS);
  });

  const interval = setInterval(() => {
    void processOutboxQueue();
  }, 30_000);

  stopEngine = () => {
    clearInterval(interval);
    if (onlineStableTimer) clearTimeout(onlineStableTimer);
    unsubNet();
    stopEngine = null;
  };

  return stopEngine;
}

export async function retryFailedOutboxAction(actionId: string): Promise<void> {
  const manifest = await loadManifest();
  const action = manifest.actions.find((a) => a.actionId === actionId);
  if (!action) return;
  if (action.state !== "pending" && action.state !== "failed" && action.state !== "syncing") {
    return;
  }
  await persistAction({ ...action, state: "pending", attempts: 0, lastError: undefined });
  useOutboxStore.getState().setLastSyncError(null);
  console.info(`[audit_entrega] sync_retry_manual actionId=${actionId}`);
  await useOutboxStore.getState().refresh();
  await processOutboxQueue();
}

/** Alias explícito para retry de item na fila (pending/failed/syncing). */
export async function retryOutboxAction(actionId: string): Promise<void> {
  await retryFailedOutboxAction(actionId);
}

/** Retry manual de todos os failed (banner). */
export async function retryAllFailedOutboxActions(): Promise<void> {
  const manifest = await loadManifest();
  const failed = manifest.actions.filter((a) => a.state === "failed");
  for (const action of failed) {
    await persistAction({ ...action, state: "pending", attempts: 0, lastError: undefined });
  }
  if (failed.length === 0) {
    await processOutboxQueue();
    return;
  }
  useOutboxStore.getState().setLastSyncError(null);
  console.info(`[audit_entrega] sync_retry_manual_all count=${failed.length}`);
  await useOutboxStore.getState().refresh();
  await processOutboxQueue();
}

async function discardFailedActionLocally(action: OutboxDeliveryAction): Promise<void> {
  await deleteOrphanPhotos(action);
  await removeAction(action.actionId);
  auditSync("sync_discard_manual", action);
}

/** Reverte efeitos locais ao descartar ação de coleta ainda não sincronizada. */
async function rollbackLocalStateOnDiscard(action: OutboxDeliveryAction): Promise<void> {
  const baseId = action.baseId ?? 0;
  if (!baseId || !isColetaOutboxKind(action.kind)) return;

  const prev =
    useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId] ||
    emptyBaseLocalState();

  if (action.kind === "coleta_leitura") {
    const servico = String(action.item?.servico || "Avulso");
    await rollbackColetaLeituraTotais({ baseId, servico });
    const codigo = String(action.item?.codigo || "").trim();
    useColetaTransferPendingStore.getState().notifyLeituraDescartada(baseId, codigo);
    useColetaTransferPendingStore.getState().bumpTotaisEpoch(baseId);
    return;
  }

  if (action.kind === "coleta_avulso") {
    const quantidade = Math.max(1, Math.floor(Number(action.avulsoQuantidade) || 1));
    let totais = prev.totaisLocais;
    for (let i = 0; i < quantidade; i++) {
      totais = unbumpTotais(totais, "Avulso");
    }
    await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
      totaisLocais: totais,
      idExecucao: prev.idExecucao,
    });
    useColetaTransferPendingStore.getState().bumpTotaisEpoch(baseId);
    return;
  }

  if (action.kind === "coleta_quantidades") {
    const q = action.quantidades;
    if (!q) return;
    if (action.totaisAntes) {
      const restored = { ...action.totaisAntes };
      restored.total = restored.shopee + restored.mercado_livre + restored.avulso;
      await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
        totaisLocais: restored,
        idExecucao: prev.idExecucao,
      });
      useColetaTransferPendingStore.getState().bumpTotaisEpoch(baseId);
      return;
    }
    // Fallback legado (ações enfileiradas antes de totaisAntes).
    if (q.acrescentar) {
      const shopee = Math.max(0, Math.floor(Number(q.shopee) || 0));
      const mercado_livre = Math.max(0, Math.floor(Number(q.mercado_livre) || 0));
      const avulso = Math.max(0, Math.floor(Number(q.avulso) || 0));
      const totais = {
        shopee: Math.max(0, prev.totaisLocais.shopee - shopee),
        mercado_livre: Math.max(0, prev.totaisLocais.mercado_livre - mercado_livre),
        avulso: Math.max(0, prev.totaisLocais.avulso - avulso),
        total: 0,
      };
      totais.total = totais.shopee + totais.mercado_livre + totais.avulso;
      await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
        totaisLocais: totais,
        idExecucao: prev.idExecucao,
      });
      useColetaTransferPendingStore.getState().bumpTotaisEpoch(baseId);
    }
    return;
  }

  if (action.kind === "coleta_finalizar") {
    // Só desfaz otimismo do finalizar. Nunca unbump de leituras / volume.
    await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
      finalizadaLocal: false,
      modoFinalizar: undefined,
      idExecucao: prev.idExecucao,
    });
    useColetaTransferPendingStore.getState().notifyFinalizarRevertido(baseId);
  }
}

/**
 * Descarta envios com erro permanente (banner).
 * Não altera o servidor: use quando a baixa já valeu ou o status no servidor impede o reenvio.
 */
export async function discardFailedOutboxAction(actionId: string): Promise<void> {
  const manifest = await loadManifest();
  const action = manifest.actions.find((a) => a.actionId === actionId);
  if (!action || action.state !== "failed") return;
  await rollbackLocalStateOnDiscard(action);
  await discardFailedActionLocally(action);
  const stillFailed = (await loadManifest()).actions.some((item) => item.state === "failed");
  if (!stillFailed) {
    useOutboxStore.getState().setLastSyncError(null);
  }
  await useOutboxStore.getState().refresh();
  await reconcileActiveRouteState(buildRouteReconcileDeps(useDeliveryStore.getState)).catch(
    () => undefined
  );
}

/**
 * Descarta ação pending/failed da fila (tela Fila de sincronização).
 * Não altera o servidor. Ajusta totais/finalização locais de coleta quando aplicável.
 * Entregas só em failed (evita sumir baixa local ainda não reconciliada).
 * Syncing não pode ser descartado (corrida com o worker).
 */
export async function discardOutboxAction(actionId: string): Promise<void> {
  const manifest = await loadManifest();
  const action = manifest.actions.find((a) => a.actionId === actionId);
  if (!action) return;
  if (action.state === "syncing") {
    throw new Error("Aguarde o envio terminar antes de descartar este item.");
  }
  if (action.state !== "pending" && action.state !== "failed") {
    return;
  }
  if (isCamposPendentesOutbox(action)) {
    throw new Error(
      "Este item precisa do comprovante. Complete os dados obrigatórios da baixa em vez de descartar."
    );
  }
  if (!isColetaOutboxKind(action.kind) && action.state !== "failed") {
    throw new Error(
      "Para entregas, só é possível descartar itens com erro. Aguarde a sincronização ou toque em Tentar de novo."
    );
  }
  await rollbackLocalStateOnDiscard(action);
  await discardFailedActionLocally(action);
  const stillFailed = (await loadManifest()).actions.some((item) => item.state === "failed");
  if (!stillFailed) {
    useOutboxStore.getState().setLastSyncError(null);
  }
  await useOutboxStore.getState().refresh();
  await reconcileActiveRouteState(buildRouteReconcileDeps(useDeliveryStore.getState)).catch(
    () => undefined
  );
}

/** Descarta todos os failed do banner, sem reenviar. */
export async function discardAllFailedOutboxActions(): Promise<void> {
  const manifest = await loadManifest();
  const failed = manifest.actions.filter(
    (a) => a.state === "failed" && !isCamposPendentesOutbox(a)
  );
  for (const action of failed) {
    await rollbackLocalStateOnDiscard(action);
    await discardFailedActionLocally(action);
  }
  useOutboxStore.getState().setLastSyncError(null);
  console.info(`[audit_entrega] sync_discard_manual_all count=${failed.length}`);
  await useOutboxStore.getState().refresh();
  await reconcileActiveRouteState(buildRouteReconcileDeps(useDeliveryStore.getState)).catch(
    () => undefined
  );
}
