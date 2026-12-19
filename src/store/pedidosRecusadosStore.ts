import { create } from "zustand";
import * as SecureStore from "expo-secure-store";
import { listPedidosRecusados } from "../features/operacao/pedidosRecusadosApi";
import {
  recusadosFingerprint,
  recusadosNotificacaoPendente,
} from "../features/operacao/pedidosRecusadosNotif";
import { isAdminRole } from "../utils/role";
import { useAuthStore } from "./authStore";

type PedidosRecusadosState = {
  total: number;
  ids: number[];
  dismissedFingerprint: string | null;
  hydrated: boolean;
  refresh: () => Promise<void>;
  dismissNotificacao: () => Promise<void>;
  notificacaoPendente: () => boolean;
  clear: () => void;
};

function dismissKey(): string | null {
  const user = useAuthStore.getState().currentUser;
  const uid = String(user?.sub || "").trim();
  const subBase = String(user?.sub_base || "").trim();
  if (!uid || !subBase) return null;
  return `recusados_notif_dismiss_${uid}_${subBase}`;
}

async function loadDismissedFingerprint(): Promise<string | null> {
  const key = dismissKey();
  if (!key) return null;
  try {
    const raw = await SecureStore.getItemAsync(key);
    const value = (raw || "").trim();
    return value || null;
  } catch {
    return null;
  }
}

async function persistDismissedFingerprint(fingerprint: string): Promise<void> {
  const key = dismissKey();
  if (!key) return;
  try {
    await SecureStore.setItemAsync(key, fingerprint);
  } catch {
    // memória da sessão ainda esconde a faixa
  }
}

export const usePedidosRecusadosStore = create<PedidosRecusadosState>((set, get) => ({
  total: 0,
  ids: [],
  dismissedFingerprint: null,
  hydrated: false,
  clear: () => set({ total: 0, ids: [], dismissedFingerprint: null, hydrated: false }),
  notificacaoPendente: () =>
    recusadosNotificacaoPendente({
      total: get().total,
      ids: get().ids,
      dismissedFingerprint: get().dismissedFingerprint,
    }),
  refresh: async () => {
    const role = useAuthStore.getState().currentUser?.role as number | undefined;
    if (!isAdminRole(role)) {
      set({ total: 0, ids: [], hydrated: true });
      return;
    }
    const dismissedFingerprint = await loadDismissedFingerprint();
    try {
      const res = await listPedidosRecusados();
      const ids = res.items
        .map((item) => Number(item.id_saida))
        .filter((id) => Number.isFinite(id) && id > 0);
      set({
        total: res.total,
        ids,
        dismissedFingerprint,
        hydrated: true,
      });
    } catch {
      set({ dismissedFingerprint, hydrated: true });
    }
  },
  dismissNotificacao: async () => {
    const fingerprint = recusadosFingerprint(get().ids) || `total:${get().total || 0}`;
    if (!fingerprint || fingerprint === "total:0") {
      set({ dismissedFingerprint: fingerprint });
      return;
    }
    set({ dismissedFingerprint: fingerprint });
    await persistDismissedFingerprint(fingerprint);
  },
}));
