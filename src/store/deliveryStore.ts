import { create } from "zustand";
import type {
  EntregaListItem,
  FinalizarLoteBody,
  FinalizarLoteResponse,
  MarcacaoEntregaResponse,
  RotaSyncInfo,
} from "../features/entregas/types";
import {
  getEntregas,
  getEntrega,
  getTodayISO,
  putEndereco,
  iniciarRota,
  marcarEntregue,
  marcarAusente,
  finalizarLote,
  postNovaTentativa,
  postRotasIniciar,
  postRotasOtimizar,
  getRotasAtiva,
  postRotasCancelar,
  postRotasAvancar,
  postRotasFinalizar,
  putRotasOrdem,
  postRotasGeometryRefresh,
  type EnderecoBody,
  type EntregueBody,
  type RotasAtivaResponse,
  type RoutePolylineCoord,
} from "../features/entregas/api";
import {
  beginOptimizeIdempotencyKey,
  endOptimizeIdempotencyKey,
  abandonOptimizeIdempotencyKey,
  clearOptimizeRecovery,
  keepOptimizeRecovery,
} from "../features/entregas/utils/optimizeIdempotency";
import { isTransientRefreshError } from "../services/apiClient";
import { inferCoordPrecision, isValidGeocodeCoords } from "../features/entregas/utils/geocode";
import { isOcorrenciaExibicao, LABEL_OCORRENCIA } from "../features/entregas/utils/ocorrenciaLabels";
import { geocodeAddressStrict } from "../features/entregas/utils/geocodeStrict";
import {
  mergeEntregaPreservingCampos,
  overlayCamposObrigatorios,
} from "../features/entregas/utils/camposObrigatoriosUtils";
import {
  clusterRouteOrderByAddress,
  findInRouteByQuery as findInRouteByQueryUtil,
  flattenGroupsToRouteOrder,
  getActiveGroupIndex,
  getDeliveryIndexAfterGroup,
  getFirstPendingRouteIndex,
  getOrderedRouteDeliveries,
  groupOrderedByAddress,
  moveGroupInOrder,
  routeHasPendingDeliveries,
  type RouteDeliveryStatus,
} from "../features/entregas/utils/routeUtils";
import {
  applyRouteSyncFromResponse,
  getIdsInActiveRoute,
  type RouteFinalizeSyncResult,
} from "../features/entregas/utils/routeActiveSync";
import {
  buildRouteReconcileDeps,
  reconcileActiveRouteState,
  type RouteReconcileResult,
} from "../features/entregas/utils/routeReconcile";
import { formatApiError } from "../utils/formatApiError";
import { getNetworkState } from "../services/outbox/networkStatus";
import { useOutboxStore } from "./outboxStore";
import type { OutboxDeliveryAction } from "../services/outbox/types";
import { useAuthStore } from "./authStore";
import { getEntregaActorMotoboyId } from "../utils/role";
import {
  cargoSignature,
  loadCargoSnapshot,
  saveCargoSnapshot,
} from "./cargoSnapshotStore";
import { prefetchMotivosAusencia } from "../features/entregas/utils/motivosAusenciaCache";

const ACTIVE_OUTBOX_STATES = new Set<OutboxDeliveryAction["state"]>([
  "pending",
  "syncing",
  "failed",
]);

/** Cobre race: sync remove outbox antes da API tirar o pedido de pendentes. */
const LOCAL_FINALIZED_TTL_MS = 120_000;

function getActiveOutboxSaidaIds(): Set<number> {
  const ids = new Set<number>();
  for (const action of useOutboxStore.getState().actions) {
    if (!ACTIVE_OUTBOX_STATES.has(action.state)) continue;
    for (const id of action.idSaidas) {
      if (id > 0) ids.add(id);
    }
  }
  return ids;
}

function pruneExpiredLocallyFinalized(
  current: Record<number, number>
): Record<number, number> {
  const now = Date.now();
  const activeOutboxIds = getActiveOutboxSaidaIds();
  const next: Record<number, number> = {};
  for (const [idStr, ts] of Object.entries(current)) {
    const id = Number(idStr);
    if (id <= 0) continue;
    // Mantém marcação local enquanto outbox ainda tenta enviar (evita "ressuscitar" pendente).
    if (activeOutboxIds.has(id) || now - Number(ts) <= LOCAL_FINALIZED_TTL_MS) {
      next[id] = Number(ts);
    }
  }
  return next;
}

/** Outbox ativa + marcações locais recentes (anti pendente fantasma). */
function getPendingExclusionSaidaIds(
  locallyFinalizedSaidaIds: Record<number, number>
): Set<number> {
  const ids = getActiveOutboxSaidaIds();
  const now = Date.now();
  for (const [idStr, ts] of Object.entries(locallyFinalizedSaidaIds)) {
    const id = Number(idStr);
    if (id > 0 && now - Number(ts) <= LOCAL_FINALIZED_TTL_MS) {
      ids.add(id);
    }
  }
  return ids;
}

function outboxKindForSaida(idSaida: number): RouteDeliveryStatus | null {
  for (const action of useOutboxStore.getState().actions) {
    if (!ACTIVE_OUTBOX_STATES.has(action.state)) continue;
    if (!action.idSaidas.includes(idSaida)) continue;
    if (action.kind === "ausente") return "ausente";
    if (action.kind === "devolucao") return "cancelado";
    return "entregue";
  }
  return null;
}
import { AppState, type NativeEventSubscription } from "react-native";
import {
  areBackgroundLocationPermissionsGranted,
  ensureBackgroundLocationPermission,
  prepareAndStartBackgroundTracking,
  ROUTE_LOCATION_REQUIRED_MESSAGE,
  startBackgroundLocationUpdates,
  stopBackgroundTracking,
  type BackgroundLocationPermissionResult,
} from "../services/location/locationService";

let backgroundTrackingResumeSub: NativeEventSubscription | null = null;

/** Tenta retomar o FGS quando o app voltar ao primeiro plano (evita alerta técnico no start). */
function scheduleBackgroundTrackingResumeWhenActive(): void {
  backgroundTrackingResumeSub?.remove();
  backgroundTrackingResumeSub = null;
  const tryStart = async () => {
    if (AppState.currentState !== "active") return;
    if (!useDeliveryStore.getState().backgroundTrackingNeedsResume) {
      backgroundTrackingResumeSub?.remove();
      backgroundTrackingResumeSub = null;
      return;
    }
    if (!(await areBackgroundLocationPermissionsGranted())) return;
    try {
      const started = await startBackgroundLocationUpdates();
      if (started.ok) {
        useDeliveryStore.setState({ backgroundTrackingNeedsResume: false });
        backgroundTrackingResumeSub?.remove();
        backgroundTrackingResumeSub = null;
      }
    } catch {
      /* mantém needsResume */
    }
  };
  if (AppState.currentState === "active") {
    void tryStart();
    return;
  }
  backgroundTrackingResumeSub = AppState.addEventListener("change", (state) => {
    if (state === "active") void tryStart();
  });
}
import { useMotoboyPrefsStore } from "./motoboyPrefsStore";
import { useRouteDestinationStore } from "./routeDestinationStore";
import {
  toApiPriorityPayload,
  optimizeStopsSoftPriority,
  estimateRouteDistanceKm,
  type RoutePriority,
} from "../features/entregas/utils/routePriority";

export type MapMode = "list" | "map";

export type CurrentLocation = {
  latitude: number;
  longitude: number;
  heading?: number;
};

export type RouteOptimizationMode =
  | "osrm_trip"
  | "osrm"
  | "google"
  | "nearest_fallback"
  | "priority_soft"
  | "local_fallback"
  | null;

export type MarkDeliveryResult = MarcacaoEntregaResponse & RouteFinalizeSyncResult;

export type FinalizeBatchResult = FinalizarLoteResponse & RouteFinalizeSyncResult;

export type OptimizeRouteResult = {
  ok: boolean;
  mode: RouteOptimizationMode;
  semCoordenadas: number[];
  message: "success" | "partial" | "local_fallback" | "noop" | "transient";
};

export type OptimizeRouteOptions = {
  fromLat?: number;
  fromLon?: number;
  toLat?: number;
  toLon?: number;
  fromDeliveryIndex?: number;
  persistActive?: boolean;
};

export type ReoptimizeAnchorMode = "recalculate" | "swap_only";

export type ReoptimizeFromGroupAnchorResult =
  | { ok: true; mode: "swap_only" }
  | { ok: true; mode: "recalculate"; result?: OptimizeRouteResult }
  | { ok: false; mode: "recalculate"; error: "optimize_failed" };

export type RestoreOriginalRouteResult = { ok: true } | { ok: false; reason: "no_snapshot" | "unchanged" };

export type CancelActiveRouteResult = { ok: true } | { ok: false; error: string };

export type RebuildRouteResult =
  | { ok: true; count: number }
  | { ok: false; reason: "no_pending" | "optimize_failed" | "error"; message: string };

interface DeliveryState {
  pendingDeliveries: EntregaListItem[];
  deliveriesWithAddress: EntregaListItem[];
  deliveriesWithoutAddress: EntregaListItem[];
  selectedDelivery: EntregaListItem | null;
  routeStarted: boolean;
  mapMode: MapMode;
  /** Ordem sugerida por proximidade (id_saida). Quando definido, lista/mapa usam esta ordem. */
  suggestedOrder: number[] | null;
  loading: boolean;
  error: string | null;
  /** Último erro ao atualizar pendentes (não zera contadores em falha). */
  pendingRefreshError: string | null;

  /**
   * id_saida → timestamp da finalização local.
   * Evita reaparecer em pendentes quando a outbox já syncou e a API ainda atrasa.
   */
  locallyFinalizedSaidaIds: Record<number, number>;

  /** Evita reidratar rota cancelada na mesma sessão. */
  lastCancelledRouteId: string | null;

  /** Entregas da rota em construção (tela RouteBuilder). */
  routeDeliveries: EntregaListItem[];
  /** Ordem dos id_saida na rota. */
  routeOrder: number[];
  /** Status por id_saida na rota: pendente | entregue | ausente | cancelado (para mapa/lista). */
  routeDeliveryStatus: Record<number, RouteDeliveryStatus>;

  /** ID da rota ativa persistida no backend (null quando não há rota ativa). */
  activeRouteId: string | null;
  /**
   * Rota já finalizada no backend, mas pins/ordem ainda na tela
   * até o usuário fechar o resumo ou sair da RouteBuilder.
   */
  routeCompletedAwaitingDismiss: boolean;
  /** rota_id para resumo enquanto awaiting dismiss. */
  completedRotaIdForResumo: string | null;
  /** Índice 0-based da próxima parada na rota ativa. */
  activeStopIndex: number;
  /**
   * Rota em_entrega recuperada sem permissão de localização:
   * tracking não inicia no bootstrap; exige ação "Continuar rota".
   */
  backgroundTrackingNeedsResume: boolean;

  /** Localização atual do motoboy (atualizada pelo rastreamento em background quando rota ativa). */
  currentLocation: CurrentLocation | null;
  setCurrentLocation: (location: CurrentLocation | null) => void;

  /** Modo da última otimização de rota (backend ou fallback local). */
  routeOptimizationMode: RouteOptimizationMode;
  /** Distância total da última otimização (metros), quando disponível via OSRM. */
  routeDistanceM: number | null;
  /** Duração total da última otimização (segundos), quando disponível via OSRM. */
  routeDurationS: number | null;
  routeGeometryProvider: "google" | "osrm" | null;
  routeGeometryStatus: "valid" | "stale" | "missing" | "failed" | null;
  routeRevision: number | null;
  routePolylineCoords: RoutePolylineCoord[] | null;
  /** ID da rota no backend (preparando ou ativa) para refresh de geometria. */
  persistedRouteId: string | null;
  /** Motoboy conferiu lista Pacote→Parada antes de iniciar. */
  routeSeparationAcknowledged: boolean;
  acknowledgeRouteSeparation: () => void;
  /** Ordem original após primeira otimização (revisão pré-início). */
  routeOriginalOrder: number[] | null;
  /** Rota foi reordenada manualmente ou recalculada na revisão. */
  routeManuallyAdjusted: boolean;
  routeAdjustMode: ReoptimizeAnchorMode | null;
  /** Parada (1-based) usada como âncora no último recálculo parcial. */
  routeLastRecalcAnchor: number | null;

  loadDeliveries: (opts?: { onlyToday?: boolean }) => Promise<{ ok: boolean; count: number }>;
  /** Insere/atualiza um pendente local sem refetch da lista (hot path do scanner). */
  upsertPendingDelivery: (delivery: EntregaListItem) => void;
  saveAddress: (idSaida: number, body: EnderecoBody) => Promise<EntregaListItem>;
  startRoute: (deliveryIds?: number[]) => Promise<number>;
  suggestRoute: (fromLat?: number, fromLon?: number) => void;
  markDelivered: (
    idSaida: number,
    body?: EntregueBody,
    headers?: Record<string, string>,
    options?: { skipReconcile?: boolean }
  ) => Promise<MarkDeliveryResult>;
  markAbsent: (
    idSaida: number,
    motivoId: number,
    observacao?: string,
    headers?: Record<string, string>,
    options?: { skipReconcile?: boolean }
  ) => Promise<MarkDeliveryResult>;
  applyLocalMarkDelivered: (idSaidas: number[]) => void;
  applyLocalMarkAbsent: (idSaidas: number[]) => void;
  /** Devolução à base: remove de pendentes e marca como cancelado na rota. */
  applyLocalMarkReturned: (idSaidas: number[]) => void;
  finalizePendingBatch: (body: FinalizarLoteBody) => Promise<FinalizeBatchResult>;
  setSelectedDelivery: (d: EntregaListItem | null) => void;
  setMapMode: (mode: MapMode) => void;
  clearSuggestedOrder: () => void;

  setRouteDeliveries: (deliveries: EntregaListItem[]) => void;
  clearRoute: () => void;
  /** Limpa rota ativa e dados locais (logout ou quando backend não retorna rota ativa). */
  clearActiveRouteState: () => void;
  /**
   * Marca rota concluída sem zerar pins/ordem (GPS para; limpeza visual no dismiss).
   */
  markRouteCompletedPendingDismiss: (rotaId: string) => void;
  /** Limpa visual após fechar resumo / sair da tela de rota. */
  dismissCompletedRouteVisual: () => void;
  optimizeRoute: (opts?: OptimizeRouteOptions) => Promise<OptimizeRouteResult>;
  reorderRoute: (order: number[]) => void;
  setRouteDeliveryStatus: (idSaida: number, status: RouteDeliveryStatus) => void;
  removeFromRoute: (idSaidas: number[]) => void;
  moveGroupedStopToIndex: (fromStopIndex: number, toStopIndex: number) => void;
  moveGroupedStopToStart: (stopIndex: number) => void;
  moveGroupedStopToEnd: (stopIndex: number) => void;
  updateRouteDelivery: (idSaida: number, partial: Partial<EntregaListItem>) => void;
  findInRouteByCodigo: (
    codigo: string
  ) => { stopIndex: number; delivery: EntregaListItem; sameStopDeliveries: EntregaListItem[] } | null;
  findInRouteByQuery: (
    query: string
  ) => { stopIndex: number; delivery: EntregaListItem; sameStopDeliveries: EntregaListItem[] }[];
  reoptimizeFromGroupAnchor: (params: {
    fromGroupIndex: number;
    toGroupIndex: number;
    mode?: ReoptimizeAnchorMode;
  }) => Promise<ReoptimizeFromGroupAnchorResult>;
  restoreOriginalRoute: () => RestoreOriginalRouteResult;
  reoptimizeFullRoute: () => Promise<OptimizeRouteResult>;
  appendToRoute: (deliveries: EntregaListItem[]) => void;
  /** Inclui pacotes no fim da ordem atual, sem re-cluster global. */
  appendToRouteAtEnd: (deliveries: EntregaListItem[]) => void;

  /** Inicia rota persistida com routeOrder atual; retorna rota_id. */
  startActiveRoute: () => Promise<string>;
  /**
   * Ação explícita (Continuar rota): disclosure + permissões + tracking
   * quando a rota foi restaurada sem permissão.
   */
  resumeActiveRouteTracking: () => Promise<BackgroundLocationPermissionResult>;
  completeStop: () => Promise<void>;
  syncActiveStopIndex: () => void;
  finishRoute: () => Promise<void>;
  ensureActiveRouteLoaded: () => Promise<void>;
  reconcileActiveRoute: () => Promise<RouteReconcileResult>;
  getActiveRouteDeliveryIds: () => number[];
  applyRouteSync: (sync?: RotaSyncInfo | null) => Promise<RouteFinalizeSyncResult>;
  restoreActiveRoute: (payload: RotasAtivaResponse) => Promise<void>;
  novaTentativa: (idSaida: number) => Promise<void>;
  cancelActiveRoute: () => Promise<CancelActiveRouteResult>;
  rebuildRouteFromPendentes: (opts?: { onlyToday?: boolean }) => Promise<RebuildRouteResult>;
}

function withAddress(d: EntregaListItem): boolean {
  return d.possui_endereco === true;
}

function cargoAuthScope(): { motoboyId: number; subBase: string } | null {
  const user = useAuthStore.getState().currentUser;
  const motoboyId = getEntregaActorMotoboyId(user) ?? 0;
  if (!motoboyId || motoboyId <= 0) return null;
  return { motoboyId, subBase: String(user?.sub_base || "default") };
}

/** Persiste carga atual em disco (idempotente por assinatura). */
function schedulePersistCargoSnapshot(pending: EntregaListItem[]): void {
  const scope = cargoAuthScope();
  if (!scope) return;
  void saveCargoSnapshot(scope.motoboyId, scope.subBase, pending).catch(() => {});
}

function distSq(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dlat = lat1 - lat2;
  const dlon = lon1 - lon2;
  return dlat * dlat + dlon * dlon;
}

function routeStatusFromExibicao(exibicao: string): RouteDeliveryStatus {
  if (exibicao === "Entregue") return "entregue";
  if (isOcorrenciaExibicao(exibicao)) return "ausente";
  if (exibicao === "Cancelado") return "cancelado";
  return "pendente";
}

function optimizeRouteLocal(
  routeDeliveries: EntregaListItem[],
  routeOrder: number[],
  fromLat?: number,
  fromLon?: number
): number[] {
  const withCoords = routeDeliveries.filter((d) => d.latitude != null && d.longitude != null);
  const withoutCoords = routeDeliveries.filter((d) => d.latitude == null || d.longitude == null);
  let refLat = fromLat;
  let refLon = fromLon;
  if (refLat == null || refLon == null) {
    const first = routeDeliveries.find((d) => d.id_saida === routeOrder[0]) ?? withCoords[0];
    refLat = first?.latitude ?? 0;
    refLon = first?.longitude ?? 0;
  }
  const sortedWithCoords: EntregaListItem[] = [];
  const remaining = [...withCoords];
  let curLat = refLat;
  let curLon = refLon;
  while (remaining.length > 0) {
    let nearestIdx = -1;
    let nearestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = remaining[i];
      const d2 = distSq(curLat, curLon, d.latitude!, d.longitude!);
      if (d2 < nearestDist) {
        nearestDist = d2;
        nearestIdx = i;
      }
    }
    if (nearestIdx === -1) break;
    const next = remaining.splice(nearestIdx, 1)[0];
    sortedWithCoords.push(next);
    curLat = next.latitude!;
    curLon = next.longitude!;
  }
  const withoutIds = withoutCoords.map((d) => d.id_saida);
  const withoutSet = new Set(withoutIds);
  const orderedWithout = routeOrder.filter((id) => withoutSet.has(id));
  const missingWithout = withoutIds.filter((id) => !orderedWithout.includes(id));
  return sortedWithCoords.map((d) => d.id_saida).concat(orderedWithout, missingWithout);
}

function loteStatusToRouteStatus(status: string): "entregue" | "ausente" {
  const s = status.toLowerCase();
  if (s.includes("ausent")) return "ausente";
  return "entregue";
}

export function buildApplyRouteSyncDeps(get: () => DeliveryState, set: (p: Partial<DeliveryState>) => void) {
  return {
    getActiveRouteId: () => get().activeRouteId,
    getRouteOrder: () => get().routeOrder,
    getRouteDeliveryStatus: () => get().routeDeliveryStatus,
    restoreActiveRoute: (payload: RotasAtivaResponse) => get().restoreActiveRoute(payload),
    clearActiveRouteState: () => get().clearActiveRouteState(),
    markRouteCompletedPendingDismiss: (rotaId: string) =>
      get().markRouteCompletedPendingDismiss(rotaId),
    isRouteCompletedAwaitingDismiss: () => get().routeCompletedAwaitingDismiss,
    setActiveStopIndex: (index: number) => set({ activeStopIndex: index }),
    stopBackgroundTracking: () =>
      import("../services/location/locationService").then((m) =>
        m.stopBackgroundTracking()
      ),
  };
}

async function persistActiveRouteOrder(
  activeRouteId: string,
  routeOrder: number[]
): Promise<void> {
  await putRotasOrdem(activeRouteId, routeOrder);
}

export const useDeliveryStore = create<DeliveryState>((set, get) => ({
  pendingDeliveries: [],
  deliveriesWithAddress: [],
  deliveriesWithoutAddress: [],
  selectedDelivery: null,
  routeStarted: false,
  mapMode: "list",
  suggestedOrder: null,
  loading: false,
  error: null,
  pendingRefreshError: null,
  locallyFinalizedSaidaIds: {},
  lastCancelledRouteId: null,
  routeDeliveries: [],
  routeOrder: [],
  routeDeliveryStatus: {},
  activeRouteId: null,
  routeCompletedAwaitingDismiss: false,
  completedRotaIdForResumo: null,
  activeStopIndex: 0,
  backgroundTrackingNeedsResume: false,
  currentLocation: null,
  routeOptimizationMode: null,
  routeDistanceM: null,
  routeDurationS: null,
  routeGeometryProvider: null,
  routeGeometryStatus: null,
  routeRevision: null,
  routePolylineCoords: null,
  persistedRouteId: null,
  routeSeparationAcknowledged: false,
  routeOriginalOrder: null,
  routeManuallyAdjusted: false,
  routeAdjustMode: null,
  routeLastRecalcAnchor: null,
  setCurrentLocation: (location) => set({ currentLocation: location }),

  loadDeliveries: async (opts) => {
    set({ loading: true, error: null, pendingRefreshError: null });

    const hydrateFromSnapshot = async (message: string): Promise<{ ok: false; count: number }> => {
      const scope = cargoAuthScope();
      const ramCount = get().pendingDeliveries.length;
      if (ramCount > 0) {
        set({ loading: false, pendingRefreshError: message });
        return { ok: false, count: ramCount };
      }
      if (!scope) {
        set({ loading: false, pendingRefreshError: message });
        return { ok: false, count: 0 };
      }
      const snap = await loadCargoSnapshot(scope.motoboyId, scope.subBase);
      const pending = snap?.pendingDeliveries ?? [];
      if (pending.length === 0) {
        set({ loading: false, pendingRefreshError: message });
        return { ok: false, count: 0 };
      }
      const currentSig = cargoSignature(get().pendingDeliveries);
      const nextSig = snap?.signature || cargoSignature(pending);
      if (currentSig === nextSig) {
        set({ loading: false, pendingRefreshError: message });
        return { ok: false, count: pending.length };
      }
      const withAddr = pending.filter(withAddress);
      const withoutAddr = pending.filter((d) => !withAddress(d));
      set({
        pendingDeliveries: pending,
        deliveriesWithAddress: withAddr,
        deliveriesWithoutAddress: withoutAddr,
        loading: false,
        pendingRefreshError: message,
      });
      return { ok: false, count: pending.length };
    };

    try {
      const { online } = await getNetworkState();
      if (!online) {
        return hydrateFromSnapshot("Sem conexão. Mostrando últimos pendentes salvos.");
      }

      const prefOnlyToday = useMotoboyPrefsStore.getState().somenteHojePendentes;
      const useOnlyToday = opts?.onlyToday ?? prefOnlyToday;
      const list = await getEntregas(
        "pendente",
        useOnlyToday ? { dia: "hoje", data: getTodayISO() } : undefined
      );
      const excludeIds = getPendingExclusionSaidaIds(get().locallyFinalizedSaidaIds);
      const filtered = excludeIds.size
        ? list.filter((d) => !excludeIds.has(d.id_saida))
        : list;
      const withAddr = filtered.filter(withAddress);
      const withoutAddr = filtered.filter((d) => !withAddress(d));
      const prevSig = cargoSignature(get().pendingDeliveries);
      const nextSig = cargoSignature(filtered);
      if (prevSig !== nextSig) {
        set({
          pendingDeliveries: filtered,
          deliveriesWithAddress: withAddr,
          deliveriesWithoutAddress: withoutAddr,
          suggestedOrder: null,
          loading: false,
          pendingRefreshError: null,
          locallyFinalizedSaidaIds: pruneExpiredLocallyFinalized(get().locallyFinalizedSaidaIds),
        });
      } else {
        set({
          loading: false,
          pendingRefreshError: null,
          locallyFinalizedSaidaIds: pruneExpiredLocallyFinalized(get().locallyFinalizedSaidaIds),
        });
      }
      schedulePersistCargoSnapshot(filtered);
      void prefetchMotivosAusencia();
      return { ok: true, count: filtered.length };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Erro ao carregar entregas";
      if (get().pendingDeliveries.length === 0) {
        return hydrateFromSnapshot("Não foi possível atualizar os pendentes.");
      }
      set((state) => ({
        error: message,
        loading: false,
        pendingRefreshError: "Não foi possível atualizar os pendentes.",
        pendingDeliveries: state.pendingDeliveries,
        deliveriesWithAddress: state.deliveriesWithAddress,
        deliveriesWithoutAddress: state.deliveriesWithoutAddress,
      }));
      return { ok: false, count: get().pendingDeliveries.length };
    }
  },

  upsertPendingDelivery: (delivery) => {
    set((state) => {
      const idx = state.pendingDeliveries.findIndex((d) => d.id_saida === delivery.id_saida);
      const list =
        idx >= 0
          ? state.pendingDeliveries.map((d, i) =>
              i === idx ? mergeEntregaPreservingCampos(d, delivery) : d
            )
          : [delivery, ...state.pendingDeliveries];
      return {
        pendingDeliveries: list,
        deliveriesWithAddress: list.filter(withAddress),
        deliveriesWithoutAddress: list.filter((d) => !withAddress(d)),
        routeDeliveries: state.routeDeliveries.map((d) =>
          d.id_saida === delivery.id_saida ? overlayCamposObrigatorios(d, delivery) : d
        ),
        selectedDelivery:
          state.selectedDelivery?.id_saida === delivery.id_saida
            ? overlayCamposObrigatorios(state.selectedDelivery, delivery)
            : state.selectedDelivery,
      };
    });
    schedulePersistCargoSnapshot(get().pendingDeliveries);
  },

  saveAddress: async (idSaida, body) => {
    let finalBody = body;
    if (!isValidGeocodeCoords(body.latitude, body.longitude)) {
      const strict = await geocodeAddressStrict({
        rua: body.rua,
        numero: body.numero,
        bairro: body.bairro,
        cidade: body.cidade,
        estado: body.estado,
        cep: body.cep,
      });
      if (strict) {
        finalBody = {
          ...body,
          latitude: strict.latitude,
          longitude: strict.longitude,
          coord_precision:
            body.coord_precision ??
            (strict.confidence === "alta" ? "rooftop" : "street"),
          geocode_source: body.geocode_source ?? "nominatim_strict",
          geocode_score: body.geocode_score ?? (strict.confidence === "alta" ? 90 : 70),
        };
      } else {
        finalBody = {
          ...body,
          latitude: null,
          longitude: null,
          coord_precision: null,
          geocode_source: null,
          geocode_score: null,
        };
      }
    } else if (!body.geocode_source && body.origem) {
      finalBody = {
        ...body,
        geocode_source: body.geocode_source ?? body.origem,
        coord_precision: body.coord_precision ?? inferCoordPrecision(body.origem ?? "manual"),
      };
    }
    try {
      const updated = await putEndereco(idSaida, finalBody);
      const prev =
        get().pendingDeliveries.find((d) => d.id_saida === idSaida) ||
        get().routeDeliveries.find((d) => d.id_saida === idSaida);
      const merged = mergeEntregaPreservingCampos(prev, updated);
      set((state) => {
        const list = state.pendingDeliveries.map((d) => (d.id_saida === idSaida ? merged : d));
        const withAddr = list.filter(withAddress);
        const withoutAddr = list.filter((d) => !withAddress(d));
        const routeDeliveries = state.routeDeliveries.map((d) =>
          d.id_saida === idSaida ? mergeEntregaPreservingCampos(d, updated) : d
        );
        const routeOrder = state.routeOrder.includes(idSaida)
          ? clusterRouteOrderByAddress(routeDeliveries, state.routeOrder)
          : state.routeOrder;
        return {
          pendingDeliveries: list,
          deliveriesWithAddress: withAddr,
          deliveriesWithoutAddress: withoutAddr,
          routeDeliveries,
          routeOrder,
          selectedDelivery:
            state.selectedDelivery?.id_saida === idSaida
              ? mergeEntregaPreservingCampos(state.selectedDelivery, updated)
              : state.selectedDelivery,
        };
      });
      return merged;
    } catch (err: unknown) {
      throw new Error(formatApiError(err, "Não foi possível salvar o endereço."));
    }
  },

  startRoute: async (deliveryIds) => {
    if (!deliveryIds?.length) {
      throw new Error("Escaneie os pacotes antes de começar a entrega.");
    }
    const { atualizados } = await iniciarRota(deliveryIds);
    set({ routeStarted: true });
    return atualizados;
  },

  startActiveRoute: async () => {
    const { routeOrder } = get();
    if (routeOrder.length === 0) throw new Error("Nenhuma entrega na rota.");

    // Consentimento + permissões ANTES de criar rota no backend.
    const perm = await ensureBackgroundLocationPermission();
    if (!perm.ok) {
      throw new Error(ROUTE_LOCATION_REQUIRED_MESSAGE);
    }

    const { rota_id } = await postRotasIniciar(routeOrder);
    set({
      activeRouteId: rota_id,
      activeStopIndex: 0,
      routeStarted: true,
      backgroundTrackingNeedsResume: false,
    });
    // A rota já está ativa no backend. Falha de FGS em background não cancela a rota.
    try {
      const started = await startBackgroundLocationUpdates();
      if (!started.ok) {
        set({ backgroundTrackingNeedsResume: true });
        scheduleBackgroundTrackingResumeWhenActive();
      }
    } catch {
      set({ backgroundTrackingNeedsResume: true });
      scheduleBackgroundTrackingResumeWhenActive();
    }
    await get().loadDeliveries();
    return rota_id;
  },

  resumeActiveRouteTracking: async () => {
    const { activeRouteId } = get();
    if (!activeRouteId) {
      return { ok: false, reason: "disclosure_unavailable" };
    }
    const result = await prepareAndStartBackgroundTracking();
    if (result.ok && !result.trackingDeferred) {
      set({ backgroundTrackingNeedsResume: false });
    } else if (result.ok && result.trackingDeferred) {
      set({ backgroundTrackingNeedsResume: true });
    }
    return result;
  },

  completeStop: async () => {
    const { activeRouteId } = get();
    if (!activeRouteId) return;
    await postRotasAvancar(activeRouteId);
    get().syncActiveStopIndex();
  },

  syncActiveStopIndex: () => {
    const { activeRouteId, routeOrder, routeDeliveryStatus } = get();
    if (!activeRouteId || routeOrder.length === 0) return;
    const idx = getFirstPendingRouteIndex(routeOrder, routeDeliveryStatus);
    set({ activeStopIndex: idx });
  },

  finishRoute: async () => {
    const { activeRouteId } = get();
    if (!activeRouteId) return;
    await stopBackgroundTracking();
    try {
      await postRotasFinalizar(activeRouteId);
    } catch {
      /* rota pode já ter sido finalizada pelo backend */
    }
    const { clearPersistedRouteSnapshot } = await import("../features/entregas/services/routeRecovery");
    await clearPersistedRouteSnapshot().catch(() => undefined);
    get().clearActiveRouteState();
  },

  applyRouteSync: async (sync) => {
    return applyRouteSyncFromResponse(sync, buildApplyRouteSyncDeps(get, set));
  },

  reconcileActiveRoute: async () => {
    return reconcileActiveRouteState(buildRouteReconcileDeps(get));
  },

  ensureActiveRouteLoaded: async () => {
    try {
      await get().reconcileActiveRoute();
    } catch {
      /* ignore */
    }
  },

  getActiveRouteDeliveryIds: () => get().routeOrder,

  novaTentativa: async (idSaida) => {
    await postNovaTentativa(idSaida);
    await get().loadDeliveries();
    get().clearActiveRouteState();
  },

  restoreActiveRoute: async (payload) => {
    const cancelledId = get().lastCancelledRouteId;
    if (payload.rota_id && cancelledId && payload.rota_id === cancelledId) {
      return;
    }
    const state = get();
    const existingById = new Map(state.routeDeliveries.map((d) => [d.id_saida, d]));
    const [pendentes, finalizadas, ausentes] = await Promise.all([
      getEntregas("pendente"),
      getEntregas("finalizadas"),
      getEntregas("ausentes"),
    ]);
    const freshListIds = new Set<number>();
    const byId = new Map<number, EntregaListItem>();
    for (const d of [...pendentes, ...finalizadas, ...ausentes]) {
      byId.set(d.id_saida, d);
      freshListIds.add(d.id_saida);
    }
    existingById.forEach((d, id) => {
      if (!byId.has(id)) byId.set(id, d);
    });
    const missingIds = payload.ordem.filter((id) => !byId.has(id));
    if (missingIds.length > 0) {
      const fetched = await Promise.all(
        missingIds.map((id) => getEntrega(id).catch(() => null))
      );
      for (const d of fetched) {
        if (d) {
          byId.set(d.id_saida, d);
          freshListIds.add(d.id_saida);
        }
      }
    }
    const deliveries: EntregaListItem[] = [];
    const routeDeliveryStatus: Record<number, RouteDeliveryStatus> = {};
    const localFinalized = get().locallyFinalizedSaidaIds;
    const now = Date.now();
    for (const id of payload.ordem) {
      const d = byId.get(id);
      if (!d) continue;
      deliveries.push(d);
      const outboxKind = outboxKindForSaida(id);
      const locallyRecent =
        localFinalized[id] != null && now - localFinalized[id] <= LOCAL_FINALIZED_TTL_MS;
      if (outboxKind) {
        routeDeliveryStatus[id] = outboxKind;
      } else if (locallyRecent && state.routeDeliveryStatus[id]) {
        // Mantém status local enquanto a API de pendentes ainda atrasa.
        routeDeliveryStatus[id] = state.routeDeliveryStatus[id];
      } else if (freshListIds.has(id)) {
        routeDeliveryStatus[id] = routeStatusFromExibicao(d.exibicao);
      } else {
        routeDeliveryStatus[id] =
          state.routeDeliveryStatus[id] ?? routeStatusFromExibicao(d.exibicao);
      }
    }
    set({
      activeRouteId: payload.status === "em_entrega" ? payload.rota_id ?? null : null,
      routeOrder: payload.ordem,
      activeStopIndex: payload.parada_atual,
      routeDeliveries: deliveries,
      routeDeliveryStatus,
      routeStarted: payload.status === "em_entrega",
      persistedRouteId: payload.rota_id ?? null,
      routeGeometryProvider:
        payload.geometry_provider === "google" || payload.geometry_provider === "osrm"
          ? payload.geometry_provider
          : null,
      routeGeometryStatus:
        payload.geometry_status === "valid" ||
        payload.geometry_status === "stale" ||
        payload.geometry_status === "missing" ||
        payload.geometry_status === "failed"
          ? payload.geometry_status
          : null,
      routeRevision: payload.route_revision ?? null,
      routePolylineCoords:
        payload.geometry_status === "valid" && payload.polyline_coords?.length
          ? payload.polyline_coords
          : null,
      routeDistanceM: payload.distancia_total_m ?? get().routeDistanceM,
      routeDurationS: payload.duracao_total_s ?? get().routeDurationS,
    });
    get().syncActiveStopIndex();

    if (payload.status === "rota_pronta") {
      return;
    }

    const reconcile = await reconcileActiveRouteState(buildRouteReconcileDeps(get));
    if (!reconcile.stillActive) {
      return;
    }

    // Restore: só retoma tracking se permissões já existirem (sem prompt no bootstrap).
    // Se faltar permissão ou FGS em background, marca needsResume.
    if (await areBackgroundLocationPermissionsGranted()) {
      try {
        const started = await startBackgroundLocationUpdates();
        if (started.ok) {
          set({ backgroundTrackingNeedsResume: false });
        } else {
          set({ backgroundTrackingNeedsResume: true });
          scheduleBackgroundTrackingResumeWhenActive();
        }
      } catch {
        set({ backgroundTrackingNeedsResume: true });
        scheduleBackgroundTrackingResumeWhenActive();
      }
    } else {
      set({ backgroundTrackingNeedsResume: true });
    }
  },

  suggestRoute: (fromLat?, fromLon?) => {
    const { pendingDeliveries } = get();
    const withCoords = pendingDeliveries.filter((d) => d.latitude != null && d.longitude != null);
    const withoutCoords = pendingDeliveries.filter((d) => d.latitude == null || d.longitude == null);
    let refLat = fromLat;
    let refLon = fromLon;
    if (refLat == null || refLon == null) {
      if (withCoords.length > 0) {
        refLat = withCoords[0].latitude!;
        refLon = withCoords[0].longitude!;
      } else {
        set({ suggestedOrder: pendingDeliveries.map((d) => d.id_saida) });
        return;
      }
    }
    const sorted = [...withCoords].sort(
      (a, b) =>
        distSq(refLat!, refLon!, a.latitude!, a.longitude!) -
        distSq(refLat!, refLon!, b.latitude!, b.longitude!)
    );
    const orderedIds = sorted.map((d) => d.id_saida);
    withoutCoords.forEach((d) => orderedIds.push(d.id_saida));
    set({ suggestedOrder: orderedIds });
  },

  applyLocalMarkDelivered: (idSaidas) => {
    const ids = new Set(idSaidas.filter((id) => id > 0));
    if (ids.size === 0) return;
    const now = Date.now();
    set((state) => ({
      pendingDeliveries: state.pendingDeliveries.filter((d) => !ids.has(d.id_saida)),
      deliveriesWithAddress: state.deliveriesWithAddress.filter((d) => !ids.has(d.id_saida)),
      deliveriesWithoutAddress: state.deliveriesWithoutAddress.filter((d) => !ids.has(d.id_saida)),
      selectedDelivery:
        state.selectedDelivery && ids.has(state.selectedDelivery.id_saida)
          ? null
          : state.selectedDelivery,
      routeDeliveries: state.routeDeliveries.map((d) =>
        ids.has(d.id_saida) ? { ...d, exibicao: "Entregue", status: "Entregue" } : d
      ),
      routeDeliveryStatus: {
        ...state.routeDeliveryStatus,
        ...Object.fromEntries([...ids].map((id) => [id, "entregue" as const])),
      },
      locallyFinalizedSaidaIds: {
        ...state.locallyFinalizedSaidaIds,
        ...Object.fromEntries([...ids].map((id) => [id, now])),
      },
    }));
    schedulePersistCargoSnapshot(get().pendingDeliveries);
  },

  applyLocalMarkAbsent: (idSaidas) => {
    const ids = new Set(idSaidas.filter((id) => id > 0));
    if (ids.size === 0) return;
    const now = Date.now();
    set((state) => ({
      pendingDeliveries: state.pendingDeliveries.filter((d) => !ids.has(d.id_saida)),
      deliveriesWithAddress: state.deliveriesWithAddress.filter((d) => !ids.has(d.id_saida)),
      deliveriesWithoutAddress: state.deliveriesWithoutAddress.filter((d) => !ids.has(d.id_saida)),
      selectedDelivery:
        state.selectedDelivery && ids.has(state.selectedDelivery.id_saida)
          ? null
          : state.selectedDelivery,
      routeDeliveries: state.routeDeliveries.map((d) =>
        ids.has(d.id_saida) ? { ...d, exibicao: LABEL_OCORRENCIA, status: LABEL_OCORRENCIA } : d
      ),
      routeDeliveryStatus: {
        ...state.routeDeliveryStatus,
        ...Object.fromEntries([...ids].map((id) => [id, "ausente" as const])),
      },
      locallyFinalizedSaidaIds: {
        ...state.locallyFinalizedSaidaIds,
        ...Object.fromEntries([...ids].map((id) => [id, now])),
      },
    }));
    schedulePersistCargoSnapshot(get().pendingDeliveries);
  },

  applyLocalMarkReturned: (idSaidas) => {
    const ids = new Set(idSaidas.filter((id) => id > 0));
    if (ids.size === 0) return;
    const now = Date.now();
    set((state) => ({
      pendingDeliveries: state.pendingDeliveries.filter((d) => !ids.has(d.id_saida)),
      deliveriesWithAddress: state.deliveriesWithAddress.filter((d) => !ids.has(d.id_saida)),
      deliveriesWithoutAddress: state.deliveriesWithoutAddress.filter((d) => !ids.has(d.id_saida)),
      selectedDelivery:
        state.selectedDelivery && ids.has(state.selectedDelivery.id_saida)
          ? null
          : state.selectedDelivery,
      routeDeliveries: state.routeDeliveries.map((d) =>
        ids.has(d.id_saida) ? { ...d, exibicao: "Cancelado", status: "Cancelado" } : d
      ),
      routeDeliveryStatus: {
        ...state.routeDeliveryStatus,
        ...Object.fromEntries([...ids].map((id) => [id, "cancelado" as const])),
      },
      locallyFinalizedSaidaIds: {
        ...state.locallyFinalizedSaidaIds,
        ...Object.fromEntries([...ids].map((id) => [id, now])),
      },
    }));
    schedulePersistCargoSnapshot(get().pendingDeliveries);
  },

  markDelivered: async (idSaida, body, headers, options) => {
    const response = await marcarEntregue(idSaida, body, headers);
    get().applyLocalMarkDelivered([idSaida]);
    const syncResult = await applyRouteSyncFromResponse(
      response.rota_sync,
      buildApplyRouteSyncDeps(get, set)
    );
    if (options?.skipReconcile) {
      return { ...response, ...syncResult };
    }
    if (syncResult.routeJustCompleted) {
      return { ...response, ...syncResult };
    }
    const reconcile = await reconcileActiveRouteState(buildRouteReconcileDeps(get));
    if (reconcile.wasCompleted && reconcile.rotaIdForResumo) {
      return {
        ...response,
        routeJustCompleted: true,
        rotaIdForResumo: reconcile.rotaIdForResumo,
      };
    }
    return { ...response, ...syncResult };
  },

  markAbsent: async (idSaida, motivoId, observacao, headers, options) => {
    const response = await marcarAusente(idSaida, motivoId, observacao, headers);
    get().applyLocalMarkAbsent([idSaida]);
    const syncResult = await applyRouteSyncFromResponse(
      response.rota_sync,
      buildApplyRouteSyncDeps(get, set)
    );
    if (options?.skipReconcile) {
      return { ...response, ...syncResult };
    }
    if (syncResult.routeJustCompleted) {
      return { ...response, ...syncResult };
    }
    const reconcile = await reconcileActiveRouteState(buildRouteReconcileDeps(get));
    if (reconcile.wasCompleted && reconcile.rotaIdForResumo) {
      return {
        ...response,
        routeJustCompleted: true,
        rotaIdForResumo: reconcile.rotaIdForResumo,
      };
    }
    return { ...response, ...syncResult };
  },

  finalizePendingBatch: async (body) => {
    const startedAt = Date.now();
    const response = await finalizarLote(body);
    const durationMs = Date.now() - startedAt;
    const finalizedIds = new Set(response.finalizados.map((f) => f.id_saida));
    const nBloqueadosRota = response.bloqueados.filter((b) =>
      /rota ativa/i.test(b.motivo || "")
    ).length;
    console.info(
      `[audit_entrega] finalizar_lote_client duration_ms=${durationMs} n_ids=${body.ids.length} n_finalizados=${response.finalizados.length} n_bloqueados=${response.bloqueados.length} n_bloqueados_rota_ativa=${nBloqueadosRota}`
    );
    if (finalizedIds.size > 0) {
      set((state) => {
        const routeDeliveryStatus = { ...state.routeDeliveryStatus };
        for (const item of response.finalizados) {
          routeDeliveryStatus[item.id_saida] = loteStatusToRouteStatus(item.status);
        }
        return {
          pendingDeliveries: state.pendingDeliveries.filter((d) => !finalizedIds.has(d.id_saida)),
          deliveriesWithAddress: state.deliveriesWithAddress.filter((d) => !finalizedIds.has(d.id_saida)),
          deliveriesWithoutAddress: state.deliveriesWithoutAddress.filter(
            (d) => !finalizedIds.has(d.id_saida)
          ),
          selectedDelivery:
            state.selectedDelivery && finalizedIds.has(state.selectedDelivery.id_saida)
              ? null
              : state.selectedDelivery,
          routeDeliveries: state.routeDeliveries.map((d) => {
            if (!finalizedIds.has(d.id_saida)) return d;
            const st = routeDeliveryStatus[d.id_saida];
            return {
              ...d,
              exibicao: st === "ausente" ? LABEL_OCORRENCIA : "Entregue",
              status: st === "ausente" ? LABEL_OCORRENCIA : "Entregue",
            };
          }),
          routeDeliveryStatus,
        };
      });
    }
    const syncResult = await applyRouteSyncFromResponse(
      response.rota_sync ?? undefined,
      buildApplyRouteSyncDeps(get, set)
    );
    if (syncResult.routeJustCompleted) {
      return { ...response, ...syncResult };
    }
    // Lote da lista não finaliza ids da rota ativa; reconcile só se algum id
    // selecionado estava na ordem local (defesa) ou backend devolveu rota_sync.
    const { activeRouteId, routeOrder } = get();
    const selectedTouchesRoute =
      activeRouteId != null &&
      routeOrder.length > 0 &&
      body.ids.some((id) => routeOrder.includes(id));
    if (!selectedTouchesRoute && !response.rota_sync) {
      return { ...response, ...syncResult };
    }
    const reconcile = await reconcileActiveRouteState(buildRouteReconcileDeps(get));
    if (reconcile.wasCompleted && reconcile.rotaIdForResumo) {
      return {
        ...response,
        routeJustCompleted: true,
        rotaIdForResumo: reconcile.rotaIdForResumo,
      };
    }
    return { ...response, ...syncResult };
  },

  setSelectedDelivery: (d) => set({ selectedDelivery: d }),
  setMapMode: (mode) => set({ mapMode: mode }),
  clearSuggestedOrder: () => set({ suggestedOrder: null }),

  setRouteDeliveries: (deliveries) => {
    const state = get();
    if (
      state.activeRouteId != null &&
      routeHasPendingDeliveries(state.routeOrder, state.routeDeliveryStatus)
    ) {
      return;
    }
    const order = clusterRouteOrderByAddress(
      deliveries,
      deliveries.map((d) => d.id_saida)
    );
    const routeDeliveryStatus: Record<number, RouteDeliveryStatus> = {};
    deliveries.forEach((d) => {
      routeDeliveryStatus[d.id_saida] = "pendente";
    });
    set({
      routeDeliveries: deliveries,
      routeOrder: order,
      routeDeliveryStatus,
      routeSeparationAcknowledged: false,
      routeOriginalOrder: [...order],
      routeManuallyAdjusted: false,
      routeAdjustMode: null,
      routeLastRecalcAnchor: null,
    });
  },
  acknowledgeRouteSeparation: () => set({ routeSeparationAcknowledged: true }),
  clearRoute: () =>
    set({
      routeDeliveries: [],
      routeOrder: [],
      routeDeliveryStatus: {},
      routeCompletedAwaitingDismiss: false,
      completedRotaIdForResumo: null,
      routeOptimizationMode: null,
      routeDistanceM: null,
      routeDurationS: null,
      routeGeometryProvider: null,
      routeGeometryStatus: null,
      routeRevision: null,
      routePolylineCoords: null,
      persistedRouteId: null,
      routeSeparationAcknowledged: false,
      routeOriginalOrder: null,
      routeManuallyAdjusted: false,
      routeAdjustMode: null,
      routeLastRecalcAnchor: null,
    }),
  clearActiveRouteState: () => {
    stopBackgroundTracking().catch(() => {});
    set({
      activeRouteId: null,
      routeCompletedAwaitingDismiss: false,
      completedRotaIdForResumo: null,
      activeStopIndex: 0,
      routeStarted: false,
      backgroundTrackingNeedsResume: false,
      routeDeliveries: [],
      routeOrder: [],
      routeDeliveryStatus: {},
      currentLocation: null,
      routeOptimizationMode: null,
      routeDistanceM: null,
      routeDurationS: null,
      routeGeometryProvider: null,
      routeGeometryStatus: null,
      routeRevision: null,
      routePolylineCoords: null,
      persistedRouteId: null,
      routeSeparationAcknowledged: false,
      routeOriginalOrder: null,
      routeManuallyAdjusted: false,
      routeAdjustMode: null,
      routeLastRecalcAnchor: null,
    });
  },
  markRouteCompletedPendingDismiss: (rotaId) => {
    stopBackgroundTracking().catch(() => {});
    set({
      routeCompletedAwaitingDismiss: true,
      completedRotaIdForResumo: rotaId,
      backgroundTrackingNeedsResume: false,
    });
  },
  dismissCompletedRouteVisual: () => {
    if (!get().routeCompletedAwaitingDismiss) return;
    get().clearActiveRouteState();
  },
  cancelActiveRoute: async () => {
    const { activeRouteId } = get();
    const { clearPersistedRouteSnapshot } = await import(
      "../features/entregas/services/routeRecovery"
    );

    if (activeRouteId) {
      try {
        await postRotasCancelar(activeRouteId);
      } catch (err: unknown) {
        return {
          ok: false,
          error: formatApiError(err, "Não foi possível cancelar a rota."),
        };
      }
      set({ lastCancelledRouteId: activeRouteId });
    }

    await stopBackgroundTracking().catch(() => undefined);
    await clearPersistedRouteSnapshot().catch(() => undefined);
    abandonOptimizeIdempotencyKey();
    get().clearRoute();
    get().clearActiveRouteState();
    return { ok: true };
  },
  rebuildRouteFromPendentes: async (opts) => {
    const cancelResult = await get().cancelActiveRoute();
    if (!cancelResult.ok) {
      return { ok: false, reason: "error", message: cancelResult.error };
    }

    try {
      const prefOnlyToday = useMotoboyPrefsStore.getState().somenteHojePendentes;
      const useOnlyToday = opts?.onlyToday ?? prefOnlyToday;
      const pendentesRaw = await getEntregas(
        "pendente",
        useOnlyToday ? { dia: "hoje", data: getTodayISO() } : undefined
      );
      const excludeIds = getPendingExclusionSaidaIds(get().locallyFinalizedSaidaIds);
      const pendentes = excludeIds.size
        ? pendentesRaw.filter((d) => !excludeIds.has(d.id_saida))
        : pendentesRaw;

      if (pendentes.length === 0) {
        return {
          ok: false,
          reason: "no_pending",
          message: "Não há pedidos pendentes para montar outra rota agora.",
        };
      }

      const withAddr = pendentes.filter(withAddress);
      const withCoordsCount = withAddr.filter(
        (d) => d.latitude != null && d.longitude != null
      ).length;
      if (withCoordsCount < 2) {
        return {
          ok: false,
          reason: "no_pending",
          message:
            withCoordsCount === 0
              ? "Os pedidos pendentes ainda não têm endereço completo para montar a rota."
              : "É necessário pelo menos 2 entregas com coordenadas para montar a rota.",
        };
      }
      if (withAddr.length > 100) {
        return {
          ok: false,
          reason: "error",
          message: `Máximo de 100 pacotes por rota. Há ${withAddr.length} com endereço.`,
        };
      }

      const withoutAddr = pendentes.filter((d) => !withAddress(d));
      set({
        pendingDeliveries: pendentes,
        deliveriesWithAddress: withAddr,
        deliveriesWithoutAddress: withoutAddr,
        pendingRefreshError: null,
        locallyFinalizedSaidaIds: pruneExpiredLocallyFinalized(get().locallyFinalizedSaidaIds),
      });

      // Inclui sem pin — API coloca sem_coordenadas no fim (igual gerar rota na prep).
      get().setRouteDeliveries(withAddr);
      const destState = useRouteDestinationStore.getState();
      const endOpts =
        destState.useDestination && destState.end
          ? { toLat: destState.end.latitude, toLon: destState.end.longitude }
          : {};
      let gpsOpts: { fromLat?: number; fromLon?: number } = {};
      try {
        const Location = await import("expo-location");
        // Não solicitar permissão aqui: só usa GPS se já concedido.
        const { status } = await Location.getForegroundPermissionsAsync();
        if (status === "granted") {
          const pos = await Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          });
          gpsOpts = {
            fromLat: pos.coords.latitude,
            fromLon: pos.coords.longitude,
          };
        }
      } catch {
        // segue sem GPS
      }
      const optimizeResult = await get().optimizeRoute({
        fromDeliveryIndex: 0,
        persistActive: false,
        ...gpsOpts,
        ...endOpts,
      });
      if (!optimizeResult.ok) {
        if (optimizeResult.message !== "transient") {
          get().clearRoute();
        }
        return {
          ok: false,
          reason: "optimize_failed",
          message:
            optimizeResult.message === "transient"
              ? "A conexão falhou durante o cálculo. A rota pronta foi preservada. Tente novamente."
              : "Não foi possível montar a nova rota. Tente novamente.",
        };
      }

      try {
        const ativa = await getRotasAtiva(getTodayISO());
        if (ativa?.rota_id && ativa.status === "em_entrega") {
          set({
            activeRouteId: ativa.rota_id,
            persistedRouteId: ativa.rota_id,
            activeStopIndex: ativa.parada_atual ?? 0,
            routeStarted: true,
          });
        } else if (ativa?.rota_id && ativa.status === "rota_pronta") {
          set({
            activeRouteId: null,
            persistedRouteId: ativa.rota_id,
            routeStarted: false,
          });
        }
      } catch {
        /* rota local permanece utilizável */
      }

      return { ok: true, count: withCoords.length };
    } catch (err: unknown) {
      return {
        ok: false,
        reason: "error",
        message: formatApiError(err, "Não foi possível refazer a rota."),
      };
    }
  },
  optimizeRoute: async (opts) => {
    const { routeDeliveries, routeOrder, activeRouteId, activeStopIndex } = get();
    const noop: OptimizeRouteResult = {
      ok: false,
      mode: null,
      semCoordenadas: [],
      message: "noop",
    };
    if (routeOrder.length === 0) return noop;

    const fromIndex =
      opts?.fromDeliveryIndex ?? (activeRouteId != null ? activeStopIndex : 0);
    const prefix = routeOrder.slice(0, fromIndex);
    const suffix = routeOrder.slice(fromIndex);
    const usePartial = fromIndex > 0 || activeRouteId != null;
    const idsForApi = usePartial ? suffix : routeOrder;

    if (idsForApi.length < 2) {
      if (usePartial && suffix.length > 0) {
        return { ok: true, mode: null, semCoordenadas: [], message: "noop" };
      }
      return noop;
    }

    let fromLat = opts?.fromLat;
    let fromLon = opts?.fromLon;
    if ((fromLat == null || fromLon == null) && fromIndex > 0 && prefix.length > 0) {
      const lastPrefixId = prefix[prefix.length - 1];
      const anchorDelivery = routeDeliveries.find((d) => d.id_saida === lastPrefixId);
      if (anchorDelivery?.latitude != null && anchorDelivery?.longitude != null) {
        fromLat = anchorDelivery.latitude;
        fromLon = anchorDelivery.longitude;
      }
    }

    const start =
      fromLat != null && fromLon != null
        ? { latitude: fromLat, longitude: fromLon }
        : undefined;

    const destState = useRouteDestinationStore.getState();
    let toLat = opts?.toLat;
    let toLon = opts?.toLon;
    if (
      (toLat == null || toLon == null) &&
      destState.useDestination &&
      destState.end
    ) {
      toLat = destState.end.latitude;
      toLon = destState.end.longitude;
    }
    const end =
      toLat != null && toLon != null
        ? { latitude: toLat, longitude: toLon }
        : undefined;

    const applyOrder = async (
      newSuffix: number[],
      mode: RouteOptimizationMode,
      message: OptimizeRouteResult["message"],
      semCoordenadas: number[],
      stats?: {
        distanceM: number | null;
        durationS: number | null;
        geometryProvider?: "google" | "osrm" | null;
        geometryStatus?: "valid" | "stale" | "missing" | "failed" | null;
        routeRevision?: number | null;
        polylineCoords?: RoutePolylineCoord[] | null;
        rotaId?: string | null;
      }
    ) => {
      let newOrder = usePartial ? [...prefix, ...newSuffix] : newSuffix;
      newOrder = clusterRouteOrderByAddress(routeDeliveries, newOrder);
      const snapshotUpdate =
        fromIndex === 0 && get().routeOriginalOrder == null
          ? { routeOriginalOrder: [...newOrder] }
          : {};
      set({
        routeOrder: newOrder,
        routeOptimizationMode: mode,
        routeDistanceM: stats?.distanceM ?? null,
        routeDurationS: stats?.durationS ?? null,
        routeGeometryProvider: stats?.geometryProvider ?? null,
        routeGeometryStatus: stats?.geometryStatus ?? null,
        routeRevision: stats?.routeRevision ?? null,
        routePolylineCoords:
          stats?.geometryStatus === "valid" ? stats?.polylineCoords ?? null : null,
        persistedRouteId: stats?.rotaId ?? get().persistedRouteId,
        ...snapshotUpdate,
      });
      if (activeRouteId != null && opts?.persistActive !== false) {
        await persistActiveRouteOrder(activeRouteId, newOrder);
      }
      return { ok: true, mode, semCoordenadas, message } as OptimizeRouteResult;
    };

    const routePriority: RoutePriority = useMotoboyPrefsStore.getState().routePriority;
    const apiPriority = toApiPriorityPayload(routePriority);
    const fingerprint = idsForApi.join(",");
    const idemKey = beginOptimizeIdempotencyKey(fingerprint);

    const transientOptimize = (err: unknown): boolean => {
      if (isTransientRefreshError(err)) return true;
      const detail =
        err && typeof err === "object" && "response" in err
          ? (err as { response?: { status?: number; data?: { detail?: unknown } } }).response
          : null;
      const code =
        detail?.data?.detail &&
        typeof detail.data.detail === "object" &&
        detail.data.detail !== null &&
        "code" in detail.data.detail
          ? String((detail.data.detail as { code?: string }).code || "")
          : "";
      return code === "OPTIMIZATION_IN_PROGRESS" || detail?.status === 408 || detail?.status === 429;
    };

    try {
      let res;
      try {
        res = await postRotasOtimizar(idsForApi, start, apiPriority, end, idemKey);
      } catch (firstError) {
        if (!transientOptimize(firstError)) throw firstError;
        await new Promise((resolve) => setTimeout(resolve, 800));
        res = await postRotasOtimizar(idsForApi, start, apiPriority, end, idemKey);
      }
      clearOptimizeRecovery();
      const semCoordenadas = res.sem_coordenadas ?? [];
      const message: OptimizeRouteResult["message"] =
        semCoordenadas.length > 0 ? "partial" : "success";
      const rawMode = String(res.optimization_mode || res.modo || "nearest_fallback");
      const mode: RouteOptimizationMode =
        rawMode === "google"
          ? "google"
          : rawMode === "osrm" || rawMode === "osrm_trip"
            ? "osrm_trip"
            : rawMode === "priority_soft"
              ? "priority_soft"
              : rawMode === "nearest_fallback"
                ? "nearest_fallback"
                : "osrm_trip";
      const geomStatus =
        res.geometry_status === "valid" ||
        res.geometry_status === "stale" ||
        res.geometry_status === "missing" ||
        res.geometry_status === "failed"
          ? res.geometry_status
          : null;
      return await applyOrder(res.ordem, mode, message, semCoordenadas, {
        distanceM: res.distancia_total_m ?? null,
        durationS: res.duracao_total_s ?? null,
        geometryProvider:
          res.geometry_provider === "google" || res.geometry_provider === "osrm"
            ? res.geometry_provider
            : null,
        geometryStatus: geomStatus,
        routeRevision: res.route_revision ?? null,
        polylineCoords: res.polyline_coords ?? null,
        rotaId: res.rota_id ?? null,
      });
    } catch (err: unknown) {
      const detail =
        err && typeof err === "object" && "response" in err
          ? (err as { response?: { data?: { detail?: unknown } } }).response?.data?.detail
          : null;
      const code =
        detail && typeof detail === "object" && detail !== null && "code" in detail
          ? String((detail as { code?: string }).code || "")
          : "";
      if (transientOptimize(err) || code === "OPTIMIZATION_IN_PROGRESS") {
        keepOptimizeRecovery(fingerprint);
        return {
          ok: false,
          mode: null,
          semCoordenadas: [],
          message: "transient",
        };
      }
      if (code.startsWith("ROUTING_")) {
        throw err;
      }
      const suffixDeliveries = getOrderedRouteDeliveries(
        routeDeliveries.filter((d) => suffix.includes(d.id_saida)),
        suffix
      );
      const orderedIds =
        routePriority.type !== "none" || end
          ? optimizeStopsSoftPriority(
              suffixDeliveries,
              suffix,
              routePriority,
              fromLat,
              fromLon,
              end
            )
          : optimizeRouteLocal(suffixDeliveries, suffix, fromLat, fromLon);
      const semCoordenadas = suffixDeliveries
        .filter((d) => d.latitude == null || d.longitude == null)
        .map((d) => d.id_saida);
      const distKm = estimateRouteDistanceKm(suffixDeliveries, orderedIds);
      const mode: RouteOptimizationMode =
        routePriority.type !== "none" ? "priority_soft" : "local_fallback";
      return applyOrder(orderedIds, mode, "local_fallback", semCoordenadas, {
        distanceM: Math.round(distKm * 1000),
        durationS: Math.round((distKm / 30) * 3600),
        geometryProvider: null,
        geometryStatus: "missing",
        polylineCoords: null,
      });
    } finally {
      endOptimizeIdempotencyKey();
    }
  },
  reorderRoute: (order) => {
    const { activeRouteId, activeStopIndex, routeOrder } = get();
    if (activeRouteId != null) {
      const prefix = routeOrder.slice(0, activeStopIndex);
      if (order.slice(0, activeStopIndex).join(",") !== prefix.join(",")) return;
    }
    set({ routeOrder: order });
    if (activeRouteId != null) {
      void persistActiveRouteOrder(activeRouteId, order);
    }
  },
  setRouteDeliveryStatus: (idSaida, status) =>
    set((state) => ({ routeDeliveryStatus: { ...state.routeDeliveryStatus, [idSaida]: status } })),
  removeFromRoute: (idSaidas) => {
    const { activeRouteId } = get();
    const removeSet = new Set(idSaidas);
    let nextOrder: number[] = [];
    set((state) => {
      const nextStatus = { ...state.routeDeliveryStatus };
      for (const id of idSaidas) delete nextStatus[id];
      nextOrder = state.routeOrder.filter((id) => !removeSet.has(id));
      return {
        routeDeliveries: state.routeDeliveries.filter((d) => !removeSet.has(d.id_saida)),
        routeOrder: nextOrder,
        routeDeliveryStatus: nextStatus,
      };
    });
    if (activeRouteId != null) {
      void persistActiveRouteOrder(activeRouteId, nextOrder);
    }
  },
  moveGroupedStopToIndex: (fromStopIndex, toStopIndex) => {
    const { routeDeliveries, routeOrder, activeRouteId, activeStopIndex } = get();
    const ordered = getOrderedRouteDeliveries(routeDeliveries, routeOrder);
    const groups = groupOrderedByAddress(ordered);
    const minGroup =
      activeRouteId != null ? getActiveGroupIndex(groups, activeStopIndex) : 0;
    if (fromStopIndex < minGroup || fromStopIndex >= groups.length) return;
    const to = Math.max(minGroup, Math.min(toStopIndex, groups.length - 1));
    const reordered = moveGroupInOrder(groups, fromStopIndex, to);
    const newOrder = flattenGroupsToRouteOrder(reordered);
    set({ routeOrder: newOrder });
    if (activeRouteId != null) {
      void persistActiveRouteOrder(activeRouteId, newOrder);
    }
  },
  moveGroupedStopToStart: (stopIndex) => {
    const { routeDeliveries, routeOrder, activeRouteId, activeStopIndex } = get();
    let target = 0;
    if (activeRouteId != null) {
      const ordered = getOrderedRouteDeliveries(routeDeliveries, routeOrder);
      const groups = groupOrderedByAddress(ordered);
      target = getActiveGroupIndex(groups, activeStopIndex);
    }
    get().moveGroupedStopToIndex(stopIndex, target);
  },
  moveGroupedStopToEnd: (stopIndex) => {
    const { routeDeliveries, routeOrder } = get();
    const ordered = getOrderedRouteDeliveries(routeDeliveries, routeOrder);
    const groups = groupOrderedByAddress(ordered);
    get().moveGroupedStopToIndex(stopIndex, groups.length - 1);
  },
  updateRouteDelivery: (idSaida, partial) => {
    set((state) => ({
      routeDeliveries: state.routeDeliveries.map((d) =>
        d.id_saida === idSaida
          ? mergeEntregaPreservingCampos(d, { ...d, ...partial })
          : d
      ),
    }));
  },
  findInRouteByCodigo: (codigo) => {
    const matches = get().findInRouteByQuery(codigo);
    const exact = matches.find(
      (m) => (m.delivery.codigo ?? "").trim().toLowerCase() === codigo.trim().toLowerCase()
    );
    return exact ?? matches[0] ?? null;
  },
  findInRouteByQuery: (query) => {
    const { routeDeliveries, routeOrder } = get();
    const ordered = getOrderedRouteDeliveries(routeDeliveries, routeOrder);
    const groups = groupOrderedByAddress(ordered);
    return findInRouteByQueryUtil(groups, query).map(({ score: _score, ...rest }) => rest);
  },
  reoptimizeFromGroupAnchor: async ({ fromGroupIndex, toGroupIndex, mode = "recalculate" }) => {
    const previousOrder = [...get().routeOrder];
    get().moveGroupedStopToIndex(fromGroupIndex, toGroupIndex);

    if (mode === "swap_only") {
      set({
        routeManuallyAdjusted: true,
        routeAdjustMode: "swap_only",
        routeLastRecalcAnchor: toGroupIndex + 1,
        routeGeometryStatus:
          get().routeGeometryProvider === "google" ? "stale" : get().routeGeometryStatus,
        routePolylineCoords:
          get().routeGeometryProvider === "google" ? null : get().routePolylineCoords,
      });
      const routeId = get().activeRouteId ?? get().persistedRouteId;
      if (routeId) {
        try {
          await putRotasOrdem(routeId, get().routeOrder);
          if (get().routeGeometryProvider === "google") {
            const geom = await postRotasGeometryRefresh(routeId);
            if (geom.ok && geom.polyline_coords?.length) {
              set({
                routeGeometryStatus: "valid",
                routeGeometryProvider: "google",
                routePolylineCoords: geom.polyline_coords,
                routeRevision: geom.route_revision ?? get().routeRevision,
                routeDistanceM: geom.distancia_total_m ?? get().routeDistanceM,
                routeDurationS: geom.duracao_total_s ?? get().routeDurationS,
              });
            } else {
              set({
                routeGeometryStatus: geom.discarded ? "stale" : "failed",
                routePolylineCoords: null,
              });
            }
          }
        } catch {
          // Ordem local já aplicada; geometria pode ficar stale.
          set({
            routeGeometryStatus:
              get().routeGeometryProvider === "google" ? "stale" : get().routeGeometryStatus,
          });
        }
      }
      return { ok: true, mode: "swap_only" };
    }

    const { routeDeliveries, routeOrder } = get();
    const ordered = getOrderedRouteDeliveries(routeDeliveries, routeOrder);
    const groups = groupOrderedByAddress(ordered);
    const fromDeliveryIndex = getDeliveryIndexAfterGroup(groups, toGroupIndex);

    if (routeOrder.length - fromDeliveryIndex < 2) {
      set({
        routeOrder: clusterRouteOrderByAddress(routeDeliveries, routeOrder),
        routeManuallyAdjusted: true,
        routeAdjustMode: "recalculate",
        routeLastRecalcAnchor: toGroupIndex + 1,
      });
      return { ok: true, mode: "recalculate", result: { ok: true, mode: null, semCoordenadas: [], message: "noop" } };
    }

    const prefix = routeOrder.slice(0, fromDeliveryIndex);
    const lastPrefixId = prefix[prefix.length - 1];
    const anchorDelivery = routeDeliveries.find((d) => d.id_saida === lastPrefixId);
    const result = await get().optimizeRoute({
      fromDeliveryIndex,
      fromLat: anchorDelivery?.latitude ?? undefined,
      fromLon: anchorDelivery?.longitude ?? undefined,
    });

    if (!result.ok) {
      set({ routeOrder: previousOrder });
      return { ok: false, mode: "recalculate", error: "optimize_failed" };
    }

    set({
      routeManuallyAdjusted: true,
      routeAdjustMode: "recalculate",
      routeLastRecalcAnchor: toGroupIndex + 1,
    });
    return { ok: true, mode: "recalculate", result };
  },
  restoreOriginalRoute: () => {
    const { routeOriginalOrder, routeOrder } = get();
    if (!routeOriginalOrder) return { ok: false, reason: "no_snapshot" };
    if (routeOriginalOrder.join(",") === routeOrder.join(",")) {
      return { ok: false, reason: "unchanged" };
    }
    set({
      routeOrder: [...routeOriginalOrder],
      routeManuallyAdjusted: false,
      routeAdjustMode: null,
      routeLastRecalcAnchor: null,
    });
    return { ok: true };
  },
  reoptimizeFullRoute: async () => {
    const result = await get().optimizeRoute({ fromDeliveryIndex: 0 });
    if (result.ok && result.message !== "noop") {
      set({
        routeManuallyAdjusted: false,
        routeAdjustMode: null,
        routeLastRecalcAnchor: null,
        routeOriginalOrder: get().routeOrder.length > 0 ? [...get().routeOrder] : null,
      });
    }
    return result;
  },
  appendToRoute: (deliveries) => {
    if (get().activeRouteId != null) return;
    set((state) => {
      const existingIds = new Set(state.routeOrder);
      const newOnes = deliveries.filter((d) => !existingIds.has(d.id_saida));
      if (newOnes.length === 0) return state;
      const nextStatus = { ...state.routeDeliveryStatus };
      for (const d of newOnes) nextStatus[d.id_saida] = "pendente";
      const routeDeliveries = [...state.routeDeliveries, ...newOnes];
      const routeOrder = clusterRouteOrderByAddress(routeDeliveries, [
        ...state.routeOrder,
        ...newOnes.map((d) => d.id_saida),
      ]);
      return {
        routeDeliveries,
        routeOrder,
        routeDeliveryStatus: nextStatus,
      };
    });
  },
  appendToRouteAtEnd: (deliveries) => {
    if (get().activeRouteId != null) return;
    set((state) => {
      const existingIds = new Set(state.routeOrder);
      const newOnes = deliveries.filter((d) => !existingIds.has(d.id_saida));
      if (newOnes.length === 0) return state;
      const nextStatus = { ...state.routeDeliveryStatus };
      for (const d of newOnes) nextStatus[d.id_saida] = "pendente";
      const routeDeliveries = [...state.routeDeliveries, ...newOnes];
      const routeOrder = [
        ...state.routeOrder,
        ...newOnes.map((d) => d.id_saida),
      ];
      return {
        routeDeliveries,
        routeOrder,
        routeDeliveryStatus: nextStatus,
        routeManuallyAdjusted: true,
        routeAdjustMode: "swap_only",
      };
    });
  },
}));
