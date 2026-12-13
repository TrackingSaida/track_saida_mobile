import type { EntregaListItem } from "../types";

export function unionCamposObrigatorios(
  ...lists: Array<string[] | null | undefined>
): string[] {
  const out = new Set<string>();
  for (const list of lists) {
    for (const raw of list || []) {
      const c = String(raw || "").trim().toLowerCase();
      if (c) out.add(c);
    }
  }
  return [...out].sort();
}

export function camposEntregueFromDeliveries(
  deliveries: Array<
    Pick<EntregaListItem, "campos_obrigatorios_entregue"> | null | undefined
  >
): string[] {
  return unionCamposObrigatorios(...deliveries.map((d) => d?.campos_obrigatorios_entregue));
}

export function camposAusenteFromDeliveries(
  deliveries: Array<
    Pick<EntregaListItem, "campos_obrigatorios_ausente"> | null | undefined
  >
): string[] {
  return unionCamposObrigatorios(...deliveries.map((d) => d?.campos_obrigatorios_ausente));
}

type CamposKey =
  | "campos_obrigatorios"
  | "campos_obrigatorios_entregue"
  | "campos_obrigatorios_ausente";

function pickCamposList(
  prev: Pick<EntregaListItem, CamposKey> | undefined,
  updated: Pick<EntregaListItem, CamposKey>,
  key: CamposKey
): string[] {
  const next = updated[key];
  const old = prev?.[key];
  if (Array.isArray(next) && next.length > 0) return next;
  if (Array.isArray(old) && old.length > 0) return old;
  return Array.isArray(next) ? next : Array.isArray(old) ? old : [];
}

/** Só atualiza as listas de campos; não sobrescreve endereço/status. */
export function overlayCamposObrigatorios(
  prev: EntregaListItem,
  incoming: Pick<EntregaListItem, CamposKey>
): EntregaListItem {
  return {
    ...prev,
    campos_obrigatorios: pickCamposList(prev, incoming, "campos_obrigatorios"),
    campos_obrigatorios_entregue: pickCamposList(prev, incoming, "campos_obrigatorios_entregue"),
    campos_obrigatorios_ausente: pickCamposList(prev, incoming, "campos_obrigatorios_ausente"),
  };
}

function pickNonEmptyText(
  next: string | null | undefined,
  old: string | null | undefined
): string | null | undefined {
  if (typeof next === "string" && next.trim()) return next;
  if (typeof old === "string" && old.trim()) return old;
  return next ?? old;
}

function pickCoord(
  next: number | null | undefined,
  old: number | null | undefined
): number | null | undefined {
  if (typeof next === "number" && Number.isFinite(next) && next !== 0) return next;
  if (typeof old === "number" && Number.isFinite(old) && old !== 0) return old;
  return next ?? old;
}

/** Evita apagar regras e endereço locais quando o scan leve vem incompleto. */
export function mergeEntregaPreservingCampos(
  prev: EntregaListItem | undefined,
  updated: EntregaListItem
): EntregaListItem {
  if (!prev) return updated;
  const endereco = pickNonEmptyText(updated.endereco, prev.endereco) ?? null;
  return {
    ...prev,
    ...updated,
    cliente: pickNonEmptyText(updated.cliente, prev.cliente) ?? null,
    bairro: pickNonEmptyText(updated.bairro, prev.bairro) ?? null,
    endereco,
    numero: pickNonEmptyText(updated.numero, prev.numero),
    cep: pickNonEmptyText(updated.cep, prev.cep),
    cidade: pickNonEmptyText(updated.cidade, prev.cidade),
    estado: pickNonEmptyText(updated.estado, prev.estado),
    contato: pickNonEmptyText(updated.contato, prev.contato) ?? null,
    complemento: pickNonEmptyText(updated.complemento, prev.complemento),
    endereco_formatado: pickNonEmptyText(updated.endereco_formatado, prev.endereco_formatado),
    latitude: pickCoord(updated.latitude, prev.latitude),
    longitude: pickCoord(updated.longitude, prev.longitude),
    possui_endereco: Boolean(
      updated.possui_endereco || prev.possui_endereco || (typeof endereco === "string" && endereco.trim())
    ),
    campos_obrigatorios: pickCamposList(prev, updated, "campos_obrigatorios"),
    campos_obrigatorios_entregue: pickCamposList(prev, updated, "campos_obrigatorios_entregue"),
    campos_obrigatorios_ausente: pickCamposList(prev, updated, "campos_obrigatorios_ausente"),
  };
}

export const CAMPOS_OBRIGATORIOS_FILA_MSG =
  "Informe os dados obrigatórios da baixa.";

export function shouldWaitForCamposRules(opts: {
  knownFromProp: string[];
  online: boolean;
}): boolean {
  if ((opts.knownFromProp || []).length > 0) return false;
  return opts.online;
}

export const CAMPOS_REGRAS_CARREGAR_MSG =
  "Não foi possível carregar as regras agora. A baixa vai para a fila de sincronização.";

/**
 * GET falho/timeout: Confirmar segue (como offline). Regras na prop continuam exigidas.
 */
export function resolveCamposLoadState(opts: {
  knownFromProp: string[];
  fromApi: string[];
  online: boolean;
  fetchFailed: boolean;
}): { ready: boolean; fields: string[]; loadFailed: boolean } {
  const fields = unionCamposObrigatorios(opts.knownFromProp, opts.fromApi);
  if (fields.length > 0) {
    return { ready: true, fields, loadFailed: false };
  }
  if (!opts.online || opts.fetchFailed) {
    return { ready: true, fields: [], loadFailed: Boolean(opts.fetchFailed) };
  }
  return { ready: true, fields: [], loadFailed: false };
}

export function isCamposObrigatoriosFaltando(raw: unknown): boolean {
  if (raw == null) return false;
  if (typeof raw === "string") {
    return /CAMPOS_OBRIGATORIOS/i.test(raw);
  }
  if (typeof raw === "object") {
    const obj = raw as {
      code?: string;
      message?: string;
      response?: { data?: { detail?: { code?: string } | string } };
    };
    const detail = obj.response?.data?.detail;
    if (typeof detail === "string" && /CAMPOS_OBRIGATORIOS/i.test(detail)) return true;
    if (detail && typeof detail === "object" && /CAMPOS_OBRIGATORIOS/i.test(String(detail.code || ""))) {
      return true;
    }
    if (typeof obj.code === "string" && /CAMPOS_OBRIGATORIOS/i.test(obj.code)) return true;
    if (typeof obj.message === "string" && /CAMPOS_OBRIGATORIOS/i.test(obj.message)) return true;
  }
  return false;
}

export function extractCamposFaltantes(raw: unknown): string[] {
  if (raw == null || typeof raw !== "object") return [];
  const obj = raw as {
    campos_faltantes?: unknown;
    response?: { data?: { detail?: { campos_faltantes?: unknown } } };
  };
  const fromDetail = obj.response?.data?.detail?.campos_faltantes;
  const rawList = Array.isArray(fromDetail)
    ? fromDetail
    : Array.isArray(obj.campos_faltantes)
      ? obj.campos_faltantes
      : [];
  return unionCamposObrigatorios(rawList.map((c) => String(c || "")));
}

export type EntregueCamposSnapshot = {
  photosCount: number;
  nomeRecebedor?: string;
  tipoRecebedor?: string;
  numeroDocumento?: string;
  observacao?: string;
};

export function missingCamposEntregue(
  required: Iterable<string>,
  data: EntregueCamposSnapshot
): string[] {
  const set = new Set(
    [...required].map((f) => String(f || "").trim().toLowerCase()).filter(Boolean)
  );
  const missing: string[] = [];
  if (set.has("foto") && data.photosCount < 1) missing.push("foto");
  if (set.has("recebedor") && !String(data.nomeRecebedor || "").trim()) missing.push("recebedor");
  if (set.has("tipo_recebedor") && !String(data.tipoRecebedor || "").trim()) {
    missing.push("tipo_recebedor");
  }
  if (set.has("documento") && !String(data.numeroDocumento || "").trim()) missing.push("documento");
  if (set.has("observacao") && !String(data.observacao || "").trim()) missing.push("observacao");
  return missing;
}

export function missingCamposAusente(
  required: Iterable<string>,
  data: { photosCount: number; observacao?: string }
): string[] {
  const set = new Set(
    [...required].map((f) => String(f || "").trim().toLowerCase()).filter(Boolean)
  );
  const missing: string[] = [];
  if (set.has("foto") && data.photosCount < 1) missing.push("foto");
  if (set.has("observacao") && !String(data.observacao || "").trim()) missing.push("observacao");
  return missing;
}
