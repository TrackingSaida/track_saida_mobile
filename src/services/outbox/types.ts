import type { EntregueBody } from "../../features/entregas/api";

export type OutboxActionKind =
  | "entregue"
  | "ausente"
  | "devolucao"
  | "coleta_leitura"
  | "coleta_avulso"
  | "coleta_quantidades"
  | "coleta_finalizar";

export type ColetaQuantidadesPayload = {
  shopee: number;
  mercado_livre: number;
  avulso: number;
  sem_volume: boolean;
  acrescentar?: boolean;
  g_categorias?: Array<{
    categoria_g_id: number;
    shopee: number;
    ml: number;
    avulso: number;
  }>;
};

export type OutboxPhotoEntry = {
  localUri: string;
  photoId?: string;
  uploadedKeys?: string[];
  status: "pending" | "uploaded" | "failed";
};

export function createPhotoId(): string {
  return `ph_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export type OutboxActionState = "pending" | "syncing" | "failed" | "done";

export type ColetaLeituraItemPayload = {
  codigo: string;
  servico: string;
  qr_payload_raw?: string;
  is_grande?: boolean;
};

export type OutboxDeliveryAction = {
  actionId: string;
  clientActionId: string;
  kind: OutboxActionKind;
  /** Entregas; vazio para ações de coleta. */
  idSaidas: number[];
  createdAt: number;
  attempts: number;
  state: OutboxActionState;
  lastError?: string;
  entregueBody?: EntregueBody;
  motivoId?: number;
  observacao?: string;
  /** Devolução: nome de quem recebeu na base. */
  recebidoPor?: string;
  /** Devolução: base escolhida quando o pacote não tem `saidas.base`. */
  baseColetada?: string;
  photos: OutboxPhotoEntry[];
  fotoObrigatoria: boolean;
  /** Código do pedido para título na fila. */
  codigo?: string;
  /** Campos exigidos na baixa (quando conhecidos no enqueue). */
  requiredCampos?: string[];
  /** Offline sem comprovante: não envia API até completar no form da fila. */
  camposPendentes?: boolean;
  /** PRD-020 coleta offline */
  baseId?: number;
  baseNome?: string;
  dataOperacao?: string;
  item?: ColetaLeituraItemPayload;
  idExecucao?: number;
  finalizarModo?: "coletado" | "sem_volume";
  /** PRD-020.1 avulso offline */
  avulsoIdentificacao?: string | null;
  avulsoQuantidade?: number;
  avulsoCampos?: Record<string, string>;
  /** Informar quantidades (coleta manual) offline */
  quantidades?: ColetaQuantidadesPayload;
  /** Snapshot dos totais locais antes de aplicar coleta_quantidades (para discard). */
  totaisAntes?: {
    total: number;
    shopee: number;
    mercado_livre: number;
    avulso: number;
  };
};

export type OutboxManifest = {
  version: 1;
  actions: OutboxDeliveryAction[];
};

export const OUTBOX_MANIFEST_KEY = "delivery_outbox_manifest_v1";
export const OUTBOX_DIR = "outbox/";

export function createActionId(): string {
  return `oa_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createClientActionId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function isColetaOutboxKind(kind: OutboxActionKind): boolean {
  return (
    kind === "coleta_leitura" ||
    kind === "coleta_avulso" ||
    kind === "coleta_quantidades" ||
    kind === "coleta_finalizar"
  );
}

export function isCamposPendentesOutbox(action: {
  kind: OutboxActionKind;
  camposPendentes?: boolean;
}): boolean {
  return Boolean(action.camposPendentes) && (action.kind === "entregue" || action.kind === "ausente");
}

/** Ações que registram volume antes do finalizar. */
export function isColetaVolumeOutboxKind(kind: OutboxActionKind): boolean {
  return (
    kind === "coleta_leitura" ||
    kind === "coleta_avulso" ||
    kind === "coleta_quantidades"
  );
}
