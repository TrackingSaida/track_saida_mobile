/**
 * Regras puras do fluxo de foto (captura em disco, rascunho, retomada).
 * Sem React Native — testável com tsx.
 */

export const PREPARE_MAX_WIDTH = 1280;
/** Piso para pictureSize: evita captura ilegível se a lista do sensor for escassa. */
export const PICTURE_SIZE_MIN_WIDTH = 960;
/** Abaixo disso o JPEG já está pequeno o bastante — evita ImageManipulator (OOM) quando a largura é desconhecida. */
export const SKIP_RESIZE_MAX_BYTES = 500_000;
export const CAMERA_HARDWARE_RELEASE_MS = 500;
/** Tempo máximo para descobrir/aplicar pictureSize antes de liberar o disparo com fallback. */
export const PICTURE_SIZE_DISCOVERY_TIMEOUT_MS = 2_500;
/** Timeout shutter → prepare (câmera) ou pick → prepare (galeria). */
export const PHOTO_PIPELINE_TIMEOUT_MS = 25_000;
export const PHOTO_DRAFT_MAX_AGE_MS = 48 * 60 * 60 * 1000;

const PICTURE_SIZE_RE = /^(\d+)\s*[xX*]\s*(\d+)$/;

/**
 * Normaliza para `larguraxaltura` com `x` minúsculo (Android Size.parseSize / iOS preset).
 * Aceita "1280x720", "1280X720", "1280*720". Retorna null se inválido.
 */
export function normalizePictureSize(raw: string | null | undefined): string | null {
  const match = String(raw || "")
    .trim()
    .match(PICTURE_SIZE_RE);
  if (!match) return null;
  const a = Number(match[1]);
  const b = Number(match[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  return `${a}x${b}`;
}

/** Maior eixo do pictureSize normalizado; null se a string não for WxH. */
export function pictureSizeMaxEdge(size: string | null | undefined): number | null {
  const normalized = normalizePictureSize(size);
  if (!normalized) return null;
  const [a, b] = normalized.split("x").map(Number);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) return null;
  return Math.max(a, b);
}

/**
 * Escolhe o pictureSize mais próximo de `PREPARE_MAX_WIDTH`, sem ficar abaixo do piso.
 * Formatos aceitos: "1280x720", "1280*720". Retorna sempre normalizado com `x`, ou null.
 */
export function pickComprovantePictureSize(
  sizes: string[],
  targetWidth = PREPARE_MAX_WIDTH,
  minWidth = PICTURE_SIZE_MIN_WIDTH
): string | null {
  if (!Array.isArray(sizes) || sizes.length === 0) return null;

  type Parsed = { normalized: string; width: number; height: number };
  const parsed: Parsed[] = [];
  for (const raw of sizes) {
    const normalized = normalizePictureSize(raw);
    if (!normalized) continue;
    const [a, b] = normalized.split("x").map(Number);
    // Largura = maior eixo (retrato/paisagem do sensor).
    const width = Math.max(a, b);
    const height = Math.min(a, b);
    parsed.push({ normalized, width, height });
  }
  if (parsed.length === 0) return null;

  const eligible = parsed.filter((p) => p.width >= minWidth);
  const pool = eligible.length > 0 ? eligible : parsed;

  pool.sort((a, b) => {
    const da = Math.abs(a.width - targetWidth);
    const db = Math.abs(b.width - targetWidth);
    if (da !== db) return da - db;
    // Empate: preferir o menor arquivo (menor área).
    return a.width * a.height - b.width * b.height;
  });

  return pool[0]?.normalized ?? null;
}

export type PhotoPickResult = {
  uri: string;
  mimeType: string;
  filename: string;
};

export type PhotoFlowKind = "entregue" | "ausente" | "avulso" | "devolucao";
export type AvulsoPhotoSource = "scan" | "saidas" | "coleta" | "entrada";

export type EntregueDraftFields = {
  tipoRecebedor: string;
  nomeRecebedor: string;
  tipoDocumento: "RG" | "CPF";
  numeroDocumento: string;
  observacao: string;
};

export type AusenteDraftFields = {
  motivoId: number | null;
  observacao: string;
};

export type AvulsoDraftPhoto = {
  id: string;
  uri: string;
  objectKey?: string;
  photoId?: string;
};

export type EntreguePhotoDraft = {
  kind: "entregue";
  idSaida: number;
  photoUris: string[];
  fields?: EntregueDraftFields;
  updatedAt: number;
};

export type AusentePhotoDraft = {
  kind: "ausente";
  idSaida: number;
  photoUris: string[];
  fields?: AusenteDraftFields;
  updatedAt: number;
};

export type AvulsoPhotoDraft = {
  kind: "avulso";
  source: AvulsoPhotoSource;
  identificacao: string;
  quantidade: string;
  photos: AvulsoDraftPhoto[];
  updatedAt: number;
};

export type DevolucaoPhotoDraftItem = {
  idSaida: number;
  codigo?: string;
  photoUris: string[];
};

export type DevolucaoPhotoDraft = {
  kind: "devolucao";
  idSaida: number | null;
  codigo?: string;
  /** Legado: uma foto. Preferir `photoUris` / `items`. */
  photoUri: string | null;
  photoUris?: string[];
  /** Lote: um item por pacote (fotos isoladas). */
  items?: DevolucaoPhotoDraftItem[];
  recebidoPor?: string;
  baseColetada?: string | null;
  updatedAt: number;
};

export type PhotoFlowDraft =
  | EntreguePhotoDraft
  | AusentePhotoDraft
  | AvulsoPhotoDraft
  | DevolucaoPhotoDraft;

export type PhotoResumeItem = {
  kind: PhotoFlowKind;
  title: string;
  subtitle: string;
  idSaida?: number;
  source?: AvulsoPhotoSource;
  updatedAt: number;
};

export function shouldSkipImageResize(sizeBytes: number | undefined | null): boolean {
  return typeof sizeBytes === "number" && Number.isFinite(sizeBytes) && sizeBytes > 0 && sizeBytes <= SKIP_RESIZE_MAX_BYTES;
}

/**
 * Pula o ImageManipulator quando a largura **confirmada** da captura já é ≤ 1280.
 * Se a largura for desconhecida ou não confiável (galeria / timeout / fallback),
 * mantém a rede de 500 KB — não confiar só no pictureSize declarado.
 */
export function shouldSkipPrepareResize(opts: {
  captureMaxEdge?: number | null;
  sizeBytes?: number | null;
  /** false/omitido: não usa captureMaxEdge (trata como desconhecida). */
  sizeTrusted?: boolean | null;
}): boolean {
  const edge = opts.captureMaxEdge;
  if (
    opts.sizeTrusted === true &&
    typeof edge === "number" &&
    Number.isFinite(edge) &&
    edge > 0
  ) {
    return edge <= PREPARE_MAX_WIDTH;
  }
  return shouldSkipImageResize(opts.sizeBytes);
}

export function isDraftFresh(updatedAt: number, now = Date.now()): boolean {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return false;
  return now - updatedAt <= PHOTO_DRAFT_MAX_AGE_MS;
}

export function isResumeWorthyDraft(draft: PhotoFlowDraft, now = Date.now()): boolean {
  if (!isDraftFresh(draft.updatedAt, now)) return false;
  if (draft.kind === "avulso") return draft.photos.length > 0;
  if (draft.kind === "devolucao") return !!draft.photoUri;
  return draft.photoUris.length > 0;
}

export function resumeCopyForKind(kind: PhotoFlowKind): { title: string; subtitle: string } {
  if (kind === "ausente") {
    return {
      title: "Foto de ocorrência não concluída",
      subtitle: "O app fechou depois da foto. Continuar de onde parou?",
    };
  }
  if (kind === "avulso") {
    return {
      title: "Lançamento avulso não concluído",
      subtitle: "A foto ficou salva neste aparelho. Continuar o lançamento?",
    };
  }
  if (kind === "devolucao") {
    return {
      title: "Devolução não concluída",
      subtitle: "A foto do comprovante ficou salva. Continuar a devolução?",
    };
  }
  return {
    title: "Comprovante não concluído",
    subtitle: "A foto ficou salva neste aparelho. Continuar o registro da entrega?",
  };
}

export function toResumeItem(draft: PhotoFlowDraft): PhotoResumeItem | null {
  if (!isResumeWorthyDraft(draft)) return null;
  const copy = resumeCopyForKind(draft.kind);
  if (draft.kind === "avulso") {
    return {
      kind: "avulso",
      title: copy.title,
      subtitle: copy.subtitle,
      source: draft.source,
      updatedAt: draft.updatedAt,
    };
  }
  if (draft.kind === "devolucao") {
    return {
      kind: "devolucao",
      title: copy.title,
      subtitle: copy.subtitle,
      idSaida: draft.idSaida ?? undefined,
      updatedAt: draft.updatedAt,
    };
  }
  return {
    kind: draft.kind,
    title: copy.title,
    subtitle: copy.subtitle,
    idSaida: draft.idSaida,
    updatedAt: draft.updatedAt,
  };
}

export function pickLatestResumeItem(items: PhotoResumeItem[]): PhotoResumeItem | null {
  if (items.length === 0) return null;
  return items.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

export type PendingCaptureScope = {
  kind: PhotoFlowKind;
  idSaida?: number | null;
  /** Correlação telemetria do formulário de baixa. */
  clientActionId?: string | null;
  /** ID único desta tentativa de captura/processamento. */
  attemptId?: string | null;
};

export type PhotoPipelineSource = "camera" | "gallery";

export type TakePhotoResult =
  | { ok: true; photo: PhotoPickResult }
  | { ok: false; reason: "cancel" }
  | { ok: false; reason: "error" | "timeout"; message: string; errorCode?: string };

export function createPhotoAttemptId(): string {
  return `foto_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export type PendingCaptureRecord = {
  uri: string;
  updatedAt: number;
  kind?: PhotoFlowKind;
  idSaida?: number | null;
};

export function parsePendingCaptureKind(value: unknown): PhotoFlowKind | undefined {
  if (value === "entregue" || value === "ausente" || value === "avulso" || value === "devolucao") {
    return value;
  }
  return undefined;
}

export function parsePendingCaptureIdSaida(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  return null;
}

/**
 * Pending antigo (sem kind) não entra em outro pedido.
 * Entregue/ausente só mesclam se o idSaida for o mesmo.
 */
export function pendingCaptureMatchesScope(
  pending: Pick<PendingCaptureRecord, "kind" | "idSaida"> | null | undefined,
  scope: PendingCaptureScope
): boolean {
  if (!pending?.kind) return false;
  if (pending.kind !== scope.kind) return false;
  if (scope.kind === "entregue" || scope.kind === "ausente") {
    const pendingId = parsePendingCaptureIdSaida(pending.idSaida);
    const scopeId = parsePendingCaptureIdSaida(scope.idSaida);
    return pendingId != null && pendingId === scopeId;
  }
  if (scope.kind === "devolucao") {
    const pendingId = parsePendingCaptureIdSaida(pending.idSaida);
    const scopeId = parsePendingCaptureIdSaida(scope.idSaida);
    if (pendingId != null && scopeId != null) return pendingId === scopeId;
    return true;
  }
  return true;
}

export function mergePendingCaptureUri(photoUris: string[], pendingUri: string | null): string[] {
  const uri = (pendingUri || "").trim();
  if (!uri) return photoUris;
  if (photoUris.includes(uri)) return photoUris;
  return [...photoUris, uri];
}

export function mergePendingCaptureUriForScope(
  photoUris: string[],
  pendingUri: string | null,
  matchesScope: boolean
): string[] {
  if (!matchesScope) return photoUris;
  return mergePendingCaptureUri(photoUris, pendingUri);
}

export function parseTipoDocumento(value: unknown): "RG" | "CPF" {
  return value === "CPF" ? "CPF" : "RG";
}

export function parseAvulsoSource(value: unknown): AvulsoPhotoSource {
  if (value === "saidas" || value === "coleta" || value === "entrada") return value;
  return "scan";
}
