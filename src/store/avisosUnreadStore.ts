import { create } from "zustand";
import { getAvisosUnreadCount } from "../features/avisos/api";
import { playSound } from "../utils/sound";
import { usePedidosRecusadosStore } from "./pedidosRecusadosStore";

type AvisosUnreadState = {
  unreadCount: number;
  /** Evita tocar som no primeiro carregamento da sessão. */
  hydrated: boolean;
  refresh: (opts?: { playOnIncrease?: boolean }) => Promise<void>;
};

export const useAvisosUnreadStore = create<AvisosUnreadState>((set, get) => ({
  unreadCount: 0,
  hydrated: false,
  refresh: async (opts) => {
    const playOnIncrease = opts?.playOnIncrease !== false;
    try {
      const next = await getAvisosUnreadCount();
      const prev = get().unreadCount;
      const hydrated = get().hydrated;
      set({ unreadCount: next, hydrated: true });
      void usePedidosRecusadosStore.getState().refresh();
      if (playOnIncrease && hydrated && next > prev) {
        void playSound("warn");
      }
    } catch {
      // mantém o valor anterior em falha de rede
      void usePedidosRecusadosStore.getState().refresh();
    }
  },
}));
