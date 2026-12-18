import * as FileSystem from "expo-file-system/legacy";
import { create } from "zustand";
import type { BaseItem } from "../features/operacao/basesApi";
import type {
  ColetaOperacionalConfig,
  SituacaoBaseColeta,
  TotaisColetaBase,
} from "../features/operacao/coletasApi";
import type { AvulsoCampoSchema } from "../features/operacao/saidasApi";
import { hojeOperacaoLocal } from "../features/operacao/utils/coletaSituacaoUi";

const SNAPSHOT_FILE = "coleta_day_snapshot.json";
const SNAPSHOT_VERSION = 1 as const;

export type ColetaBaseLocalState = {
  totaisLocais: TotaisColetaBase;
  pendentesLeitura: number;
  finalizadaLocal: boolean;
  idExecucao?: number | null;
  modoFinalizar?: "coletado" | "sem_volume";
};

export type ColetaDaySnapshot = {
  version: typeof SNAPSHOT_VERSION;
  dataOperacao: string;
  subBase: string;
  savedAt: string;
  config: ColetaOperacionalConfig | null;
  bases: BaseItem[];
  situacaoItens: SituacaoBaseColeta[];
  estadoPorBaseId: Record<number, ColetaBaseLocalState>;
  /** Schema de campos avulso por contexto (ex.: COLETA_AVULSO), cacheado online. */
  camposAvulsoPorContexto?: Record<string, AvulsoCampoSchema[]>;
};

type ColetaDaySnapshotState = {
  snapshot: ColetaDaySnapshot | null;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  saveSnapshot: (partial: Omit<ColetaDaySnapshot, "version" | "savedAt">) => Promise<void>;
  patchEstadoBase: (baseId: number, patch: Partial<ColetaBaseLocalState>) => Promise<void>;
  patchCamposAvulso: (
    contexto: string,
    campos: AvulsoCampoSchema[]
  ) => Promise<void>;
  clear: () => Promise<void>;
};

function snapshotPath(): string {
  return `${FileSystem.documentDirectory || ""}${SNAPSHOT_FILE}`;
}

const TOTAIS_VAZIOS: TotaisColetaBase = { total: 0, shopee: 0, mercado_livre: 0, avulso: 0 };

export function emptyBaseLocalState(): ColetaBaseLocalState {
  return {
    totaisLocais: { ...TOTAIS_VAZIOS },
    pendentesLeitura: 0,
    finalizadaLocal: false,
    idExecucao: null,
  };
}

async function readDisk(): Promise<ColetaDaySnapshot | null> {
  try {
    const path = snapshotPath();
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) return null;
    const raw = await FileSystem.readAsStringAsync(path);
    const parsed = JSON.parse(raw) as ColetaDaySnapshot;
    if (!parsed || parsed.version !== SNAPSHOT_VERSION) return null;
    if (!Array.isArray(parsed.bases) || !Array.isArray(parsed.situacaoItens)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Serializa gravações no mesmo arquivo (evita bases:[] por corrida). */
let writeChain: Promise<void> = Promise.resolve();

function enqueueWrite(task: () => Promise<void>): Promise<void> {
  const run = writeChain.then(task, task);
  writeChain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function writeDisk(snapshot: ColetaDaySnapshot): Promise<void> {
  await FileSystem.writeAsStringAsync(snapshotPath(), JSON.stringify(snapshot));
}

export const useColetaDaySnapshotStore = create<ColetaDaySnapshotState>((set, get) => ({
  snapshot: null,
  hydrated: false,

  hydrate: async () => {
    // Espera a fila (incl. clear) para não reler disco antes do delete do logout.
    await enqueueWrite(async () => {
      const fromDisk = await readDisk();
      const mem = get().snapshot;
      if (fromDisk) {
        set({ snapshot: fromDisk, hydrated: true });
      } else if (mem) {
        // Disco illegível/ausente: não zerar snapshot válido em memória.
        // Após clear()/logout a memória já é null — permanece null.
        set({ hydrated: true });
      } else {
        set({ snapshot: null, hydrated: true });
      }
    });
  },

  saveSnapshot: async (partial) => {
    await enqueueWrite(async () => {
      // Re-lê memória no início do job: fila pode ter aplicado patch/save anterior.
      const prev = get().snapshot;
      const sameDay =
        prev?.dataOperacao === partial.dataOperacao &&
        String(prev?.subBase || "").trim() === String(partial.subBase || "").trim();
      const next: ColetaDaySnapshot = {
        version: SNAPSHOT_VERSION,
        dataOperacao: partial.dataOperacao,
        subBase: partial.subBase,
        savedAt: new Date().toISOString(),
        config: partial.config,
        bases: partial.bases,
        situacaoItens: partial.situacaoItens,
        estadoPorBaseId: {
          ...(sameDay ? prev?.estadoPorBaseId || {} : {}),
          ...partial.estadoPorBaseId,
        },
        camposAvulsoPorContexto:
          partial.camposAvulsoPorContexto !== undefined
            ? partial.camposAvulsoPorContexto
            : sameDay
              ? prev?.camposAvulsoPorContexto
              : undefined,
      };
      await writeDisk(next);
      set({ snapshot: next, hydrated: true });
    });
  },

  patchEstadoBase: async (baseId, patch) => {
    await enqueueWrite(async () => {
      const current = get().snapshot;
      if (!current) return;
      const prev = current.estadoPorBaseId[baseId] || emptyBaseLocalState();
      const nextEstado = { ...prev, ...patch };
      if (patch.totaisLocais) {
        nextEstado.totaisLocais = { ...prev.totaisLocais, ...patch.totaisLocais };
      }
      const next: ColetaDaySnapshot = {
        ...current,
        savedAt: new Date().toISOString(),
        estadoPorBaseId: {
          ...current.estadoPorBaseId,
          [baseId]: nextEstado,
        },
      };
      await writeDisk(next);
      set({ snapshot: next });
    });
  },

  patchCamposAvulso: async (contexto, campos) => {
    await enqueueWrite(async () => {
      const current = get().snapshot;
      if (!current) return;
      const next: ColetaDaySnapshot = {
        ...current,
        savedAt: new Date().toISOString(),
        camposAvulsoPorContexto: {
          ...(current.camposAvulsoPorContexto || {}),
          [contexto]: campos,
        },
      };
      await writeDisk(next);
      set({ snapshot: next });
    });
  },

  clear: async () => {
    await enqueueWrite(async () => {
      try {
        await FileSystem.deleteAsync(snapshotPath(), { idempotent: true });
      } catch {
        /* ignore */
      }
      set({ snapshot: null });
    });
  },
}));

/** Snapshot válido para o dia operacional corrente (mesmo dataOperacao + sub_base). */
export function snapshotDoDiaAtual(
  snapshot: ColetaDaySnapshot | null,
  dataOperacao: string = hojeOperacaoLocal(),
  subBase?: string | null
): ColetaDaySnapshot | null {
  if (!snapshot) return null;
  if ((snapshot.dataOperacao || "").slice(0, 10) !== dataOperacao.slice(0, 10)) return null;
  if (subBase != null && String(subBase).trim()) {
    const expected = String(subBase).trim();
    const got = String(snapshot.subBase || "").trim();
    if (got && got !== expected) return null;
  }
  return snapshot;
}
