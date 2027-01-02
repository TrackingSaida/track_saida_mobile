import type { FluxoRemocaoLeitura } from "./leiturasRemocaoApi";

export type LeituraSessaoListaItem = {
  id_saida: number;
  codigo: string;
  servico?: string | null;
  statusLabel?: string | null;
  pode_remover?: boolean;
};

export type LeiturasSessaoListaSnapshot = {
  fluxo: Extract<FluxoRemocaoLeitura, "entrada" | "saida">;
  titulo: string;
  subtitulo: string;
  items: LeituraSessaoListaItem[];
  motoboyId?: number;
  repasseBaseId?: number;
  dataOperacao?: string;
  /** Incrementado a cada `prepare` para evitar clear de sessão mais nova. */
  generation: number;
};

type RemovidoEvent = {
  id_saida: number;
  codigo: string;
};

type Listener = (snapshot: LeiturasSessaoListaSnapshot | null) => void;

let snapshot: LeiturasSessaoListaSnapshot | null = null;
let generationCounter = 0;
const listeners = new Set<Listener>();
let onRemovidoHandler: ((event: RemovidoEvent) => void) | null = null;

function emit() {
  listeners.forEach((listener) => listener(snapshot));
}

export function prepareLeiturasSessaoLista(
  next: Omit<LeiturasSessaoListaSnapshot, "generation">,
  opts?: { onRemovido?: (event: RemovidoEvent) => void }
): number {
  generationCounter += 1;
  snapshot = {
    ...next,
    generation: generationCounter,
    items: next.items.map((item) => ({ ...item })),
  };
  onRemovidoHandler = opts?.onRemovido ?? null;
  emit();
  return generationCounter;
}

export function getLeiturasSessaoLista(): LeiturasSessaoListaSnapshot | null {
  return snapshot;
}

export function setLeiturasSessaoListaItems(items: LeituraSessaoListaItem[]): void {
  if (!snapshot) return;
  snapshot = { ...snapshot, items: items.map((item) => ({ ...item })) };
  emit();
}

export function notifyLeiturasSessaoListaRemovido(event: RemovidoEvent): void {
  if (!snapshot) return;
  const code = String(event.codigo || "").trim().toUpperCase();
  const items = snapshot.items.filter(
    (item) =>
      item.id_saida !== event.id_saida &&
      String(item.codigo || "").trim().toUpperCase() !== code
  );
  snapshot = { ...snapshot, items };
  emit();
  onRemovidoHandler?.(event);
}

export function subscribeLeiturasSessaoLista(listener: Listener): () => void {
  listeners.add(listener);
  listener(snapshot);
  return () => {
    listeners.delete(listener);
  };
}

/** Solta o callback do pai sem apagar items (próximo prepare sobrescreve). */
export function detachLeiturasSessaoListaSync(): void {
  onRemovidoHandler = null;
}

/** Limpa só se a generation ainda for a da tela que está desmontando. */
export function clearLeiturasSessaoLista(expectedGeneration?: number): void {
  if (
    expectedGeneration != null &&
    snapshot != null &&
    snapshot.generation !== expectedGeneration
  ) {
    return;
  }
  snapshot = null;
  onRemovidoHandler = null;
  emit();
}
