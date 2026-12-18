import * as FileSystem from "expo-file-system/legacy";
import { create } from "zustand";

const FILE_NAME = "coleta_transfer_pending.json";
const VERSION = 1 as const;

export type ColetaTransferPending = {
  actionId: string;
  codigo: string;
  id_saida: number;
  baseOrigem: string;
  baseDestino: string;
  baseDestinoId: number;
  servico: string;
  dataOperacao: string;
  createdAt: number;
};

type DiskShape = {
  version: typeof VERSION;
  items: ColetaTransferPending[];
};

export type ColetaConflictFeedback = {
  baseId: number;
  tipo: "ja_coletado" | "outra_base";
  mensagem: string;
  codigo?: string;
};

type State = {
  hydrated: boolean;
  items: ColetaTransferPending[];
  /** Incrementa a cada mudança de totais locais por conflito — UI sincroniza contadores. */
  totaisEpoch: number;
  lastTotaisBaseId: number | null;
  lastFeedback: ColetaConflictFeedback | null;
  /** Códigos removidos da outbox por descarte — limpa sessão de bip (fila, não só o último). */
  pendingLeiturasDescartadas: Array<{ baseId: number; codigo: string }>;
  leituraDescartadaEpoch: number;
  /** Finalizar falhou no sync — UI desfaz status "coletado" otimista. */
  lastFinalizarRevertido: { baseId: number; mensagem?: string } | null;
  finalizarRevertidoEpoch: number;
  hydrate: () => Promise<void>;
  upsert: (item: ColetaTransferPending) => Promise<void>;
  remove: (actionId: string) => Promise<void>;
  removeByCodigoBase: (codigo: string, baseDestinoId: number) => Promise<void>;
  listForBase: (baseDestinoId: number) => ColetaTransferPending[];
  bumpTotaisEpoch: (baseId: number) => void;
  setFeedback: (feedback: ColetaConflictFeedback | null) => void;
  consumeFeedback: () => ColetaConflictFeedback | null;
  notifyLeituraDescartada: (baseId: number, codigo: string) => void;
  consumeLeiturasDescartadas: () => Array<{ baseId: number; codigo: string }>;
  notifyFinalizarRevertido: (baseId: number, mensagem?: string) => void;
  consumeFinalizarRevertido: () => { baseId: number; mensagem?: string } | null;
};

function filePath(): string {
  return `${FileSystem.documentDirectory || ""}${FILE_NAME}`;
}

async function readDisk(): Promise<ColetaTransferPending[]> {
  try {
    const path = filePath();
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return [];
    const raw = await FileSystem.readAsStringAsync(path);
    const parsed = JSON.parse(raw) as DiskShape;
    if (!parsed || parsed.version !== VERSION || !Array.isArray(parsed.items)) return [];
    return parsed.items.filter(
      (it) =>
        it &&
        typeof it.actionId === "string" &&
        typeof it.codigo === "string" &&
        Number(it.id_saida) > 0 &&
        Number(it.baseDestinoId) > 0
    );
  } catch {
    return [];
  }
}

async function writeDisk(items: ColetaTransferPending[]): Promise<void> {
  const payload: DiskShape = { version: VERSION, items };
  await FileSystem.writeAsStringAsync(filePath(), JSON.stringify(payload));
}

export const useColetaTransferPendingStore = create<State>((set, get) => ({
  hydrated: false,
  items: [],
  totaisEpoch: 0,
  lastTotaisBaseId: null,
  lastFeedback: null,
  pendingLeiturasDescartadas: [],
  leituraDescartadaEpoch: 0,
  lastFinalizarRevertido: null,
  finalizarRevertidoEpoch: 0,

  hydrate: async () => {
    if (get().hydrated) return;
    const items = await readDisk();
    set({ items, hydrated: true });
  },

  upsert: async (item) => {
    await get().hydrate();
    const key = `${item.baseDestinoId}:${item.codigo.trim().toUpperCase()}`;
    const next = [
      ...get().items.filter(
        (it) => `${it.baseDestinoId}:${it.codigo.trim().toUpperCase()}` !== key
      ),
      item,
    ];
    set({ items: next });
    await writeDisk(next);
  },

  remove: async (actionId) => {
    await get().hydrate();
    const next = get().items.filter((it) => it.actionId !== actionId);
    set({ items: next });
    await writeDisk(next);
  },

  removeByCodigoBase: async (codigo, baseDestinoId) => {
    await get().hydrate();
    const code = codigo.trim().toUpperCase();
    const next = get().items.filter(
      (it) =>
        !(it.baseDestinoId === baseDestinoId && it.codigo.trim().toUpperCase() === code)
    );
    set({ items: next });
    await writeDisk(next);
  },

  listForBase: (baseDestinoId) =>
    get().items.filter((it) => it.baseDestinoId === baseDestinoId),

  bumpTotaisEpoch: (baseId) =>
    set((s) => ({
      totaisEpoch: s.totaisEpoch + 1,
      lastTotaisBaseId: baseId,
    })),

  setFeedback: (feedback) => set({ lastFeedback: feedback }),

  consumeFeedback: () => {
    const current = get().lastFeedback;
    if (current) set({ lastFeedback: null });
    return current;
  },

  notifyLeituraDescartada: (baseId, codigo) => {
    const code = codigo.trim().toUpperCase();
    if (!baseId || !code) return;
    set((s) => ({
      pendingLeiturasDescartadas: [
        ...s.pendingLeiturasDescartadas,
        { baseId, codigo: code },
      ],
      leituraDescartadaEpoch: s.leituraDescartadaEpoch + 1,
    }));
  },

  consumeLeiturasDescartadas: () => {
    const current = get().pendingLeiturasDescartadas;
    if (current.length) set({ pendingLeiturasDescartadas: [] });
    return current;
  },

  notifyFinalizarRevertido: (baseId, mensagem) => {
    if (!baseId) return;
    set((s) => ({
      lastFinalizarRevertido: {
        baseId,
        ...(mensagem ? { mensagem } : {}),
      },
      finalizarRevertidoEpoch: s.finalizarRevertidoEpoch + 1,
    }));
  },

  consumeFinalizarRevertido: () => {
    const current = get().lastFinalizarRevertido;
    if (current) set({ lastFinalizarRevertido: null });
    return current;
  },
}));
