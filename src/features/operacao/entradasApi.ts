import { apiClient as client } from "../../services/apiClient";
import { formatApiError } from "../../utils/formatApiError";

export interface EntradaLerResult {
  ok: boolean;
  ja_existia?: boolean;
  promovido_coleta?: boolean;
  id_saida?: number;
  codigo?: string;
  servico?: string;
  status?: string;
  qr_atualizado?: boolean;
  qr_alerta?: boolean;
  qr_alerta_mensagem?: string;
}

export interface EntradaLancarAvulsoResult {
  quantidade_criada: number;
  codigos: string[];
  saidas: Array<{ id_saida: number; codigo: string; servico: string; status: string }>;
  mensagem: string;
}

export interface EntradaResumoDia {
  data_ref: string;
  total: number;
  sum_shopee: number;
  sum_mercado: number;
  sum_avulso: number;
}

export interface EntradaAguardandoItem {
  id_saida: number;
  codigo: string;
  servico?: string | null;
  coletado_em?: string | null;
}

export interface EntradaAguardando {
  controle_ativo: boolean;
  total: number;
  limit: number;
  offset: number;
  itens: EntradaAguardandoItem[];
}

export async function lerEntrada(params: {
  codigo: string;
  origem?: "camera" | "manual";
  qr_payload_raw?: string;
}): Promise<EntradaLerResult> {
  const { data } = await client.post<EntradaLerResult>("/entradas/ler", {
    codigo: params.codigo,
    origem: params.origem || "camera",
    ...(params.qr_payload_raw ? { qr_payload_raw: params.qr_payload_raw } : {}),
  });
  return data;
}

/** Avulso já em NA_BASE (fluxo Registrar entrada — sem motoboy). */
export async function lancarAvulsoEntrada(params: {
  identificacao?: string | null;
  quantidade: number;
  fotoObjectKeys?: string[];
  photoIds?: string[];
  campos?: Record<string, string>;
}): Promise<EntradaLancarAvulsoResult> {
  const keys = (params.fotoObjectKeys || []).map((k) => String(k || "").trim()).filter(Boolean);
  const ids = (params.photoIds || []).map((k) => (k == null ? null : String(k)));
  const { data } = await client.post<EntradaLancarAvulsoResult>("/entradas/lancar-avulso", {
    quantidade: params.quantidade,
    ...(params.identificacao ? { identificacao: params.identificacao } : {}),
    ...(params.campos && Object.keys(params.campos).length ? { campos: params.campos } : {}),
    ...(keys[0] ? { foto_object_key: keys[0] } : {}),
    ...(keys.length ? { foto_object_keys: keys } : {}),
    ...(ids[0] ? { photo_id: ids[0] } : {}),
    ...(ids.length ? { photo_ids: ids } : {}),
  });
  return data;
}

/** Pacotes coletados que ainda não tiveram entrada. Fora do resumo do bip. */
export async function getEntradaAguardando(limit = 30): Promise<EntradaAguardando> {
  const { data } = await client.get<EntradaAguardando>("/entradas/aguardando", {
    params: { limit, offset: 0 },
  });
  return data;
}

/** Totais do dia na base (todos os operadores da sub_base). */
export async function getEntradaResumoDia(dataRef?: string): Promise<EntradaResumoDia> {
  const { data } = await client.get<EntradaResumoDia>("/entradas/resumo-dia", {
    params: dataRef ? { data_ref: dataRef } : undefined,
  });
  return data;
}

export function isEntradaObrigatoriaError(err: unknown): boolean {
  const anyErr = err as {
    response?: { status?: number; data?: { code?: string; detail?: { code?: string } | string } };
  };
  const data = anyErr?.response?.data;
  if (!data || typeof data !== "object") return false;
  if ((data as { code?: string }).code === "ENTRADA_OBRIGATORIA") return true;
  const detail = (data as { detail?: { code?: string } | string }).detail;
  if (detail && typeof detail === "object" && detail.code === "ENTRADA_OBRIGATORIA") return true;
  return false;
}

export function mensagemErroEntrada(err: unknown): string {
  if (isEntradaObrigatoriaError(err)) {
    return "Este pacote ainda não teve entrada na base.";
  }
  return formatApiError(err, "Não foi possível registrar a entrada.");
}
