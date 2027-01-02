import { create } from "zustand";
import type { OutboxDeliveryAction } from "../services/outbox/types";
import {
  countPendingActions,
  loadManifest,
} from "../services/outbox/outboxStorage";

const OPEN_OUTBOX_STATES = new Set<OutboxDeliveryAction["state"]>([
  "pending",
  "syncing",
  "failed",
]);

type OutboxState = {
  pendingCount: number;
  actions: OutboxDeliveryAction[];
  /** Inclui syncing: a Fila usa só pending/failed, mas a coleta precisa ver o envio em voo. */
  openActions: OutboxDeliveryAction[];
  isSyncing: boolean;
  lastSyncError: string | null;
  avisoCargaRemovida: string | null;
  refresh: () => Promise<void>;
  setSyncing: (v: boolean) => void;
  setLastSyncError: (msg: string | null) => void;
  setAvisoCargaRemovida: (msg: string | null) => void;
};

export const useOutboxStore = create<OutboxState>((set) => ({
  pendingCount: 0,
  actions: [],
  openActions: [],
  isSyncing: false,
  lastSyncError: null,
  avisoCargaRemovida: null,

  refresh: async () => {
    const manifest = await loadManifest();
    const openActions = manifest.actions.filter((a) => OPEN_OUTBOX_STATES.has(a.state));
    const actions = openActions.filter((a) => a.state === "pending" || a.state === "failed");
    const pendingCount = await countPendingActions();
    set({ actions, openActions, pendingCount });
  },

  setSyncing: (isSyncing) => set({ isSyncing }),
  setLastSyncError: (lastSyncError) => set({ lastSyncError }),
  setAvisoCargaRemovida: (avisoCargaRemovida) => set({ avisoCargaRemovida }),
}));

export async function hydrateOutboxStore(): Promise<void> {
  await useOutboxStore.getState().refresh();
}

export function getPendingOutboxCount(): number {
  return useOutboxStore.getState().pendingCount;
}

export async function getAllOutboxActions(): Promise<OutboxDeliveryAction[]> {
  const manifest = await loadManifest();
  return manifest.actions;
}

const ACTIVE_OUTBOX_STATES = OPEN_OUTBOX_STATES;

export function hasPendingOutboxForSaida(idSaida: number): boolean {
  if (idSaida <= 0) return false;
  return useOutboxStore.getState().actions.some(
    (action) =>
      ACTIVE_OUTBOX_STATES.has(action.state) && action.idSaidas.includes(idSaida)
  );
}

export async function findPendingOutboxActionForSaidas(
  idSaidas: number[]
): Promise<OutboxDeliveryAction | null> {
  await useOutboxStore.getState().refresh();
  const targets = new Set(idSaidas.filter((id) => id > 0));
  if (targets.size === 0) return null;
  return (
    useOutboxStore.getState().actions.find(
      (action) =>
        ACTIVE_OUTBOX_STATES.has(action.state) &&
        action.idSaidas.some((id) => targets.has(id))
    ) ?? null
  );
}

export async function resolveLocalComprovanteUris(idSaida: number): Promise<string[]> {
  if (idSaida <= 0) return [];
  await useOutboxStore.getState().refresh();
  const action = useOutboxStore.getState().actions.find(
    (item) =>
      ACTIVE_OUTBOX_STATES.has(item.state) &&
      item.idSaidas.includes(idSaida) &&
      item.photos.length > 0
  );
  if (!action) return [];
  return action.photos.map((photo) => photo.localUri).filter(Boolean);
}
