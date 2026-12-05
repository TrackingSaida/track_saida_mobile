import { apiClient as client } from "../../services/apiClient";

export type AgruparModo = "motoboy" | "regiao";

export interface AcompanhamentoResponsavelResumo {
  motoboy_id: number;
  motoboy_nome: string;
  pedidos: number;
}

export interface AcompanhamentoPrazo {
  total: number;
  entregues_d0: number;
  entregues_d1: number;
  em_aberto: number;
  fora: number;
  pct_d0: number;
  pct_d1: number;
  estado_d1: string;
}

export interface AcompanhamentoPrazoPorServico {
  shopee: AcompanhamentoPrazo;
  mercado_livre: AcompanhamentoPrazo;
  avulso: AcompanhamentoPrazo;
}

/** Item da lista — motoboy ou região conforme `agrupar`. */
export interface AcompanhamentoItem {
  data: string;
  motoboy_id?: number | null;
  motoboy_nome?: string | null;
  regiao?: string | null;
  cep_predominante?: string | null;
  responsaveis?: number | null;
  responsaveis_resumo?: AcompanhamentoResponsavelResumo[] | null;
  pedidos: number;
  entregues: number;
  em_rota: number;
  ausente_ou_ocorrencias: number;
  rota?: string | null;
  rota_status?: string | null;
  distancia_tempo?: string | null;
  ultima_entrega?: string | null;
  sla?: number | null;
  sum_shopee?: number;
  sum_mercado?: number;
  sum_avulso?: number;
  entregues_d0?: number;
  entregues_d1?: number;
  prazo_em_aberto?: number;
  prazo_fora?: number;
  pct_d0?: number;
  pct_d1?: number;
  estado_d1?: string;
}

/** @deprecated Use AcompanhamentoItem — alias de compatibilidade. */
export type AcompanhamentoMotoboyItem = AcompanhamentoItem;

export interface AcompanhamentoTotais {
  pedidos: number;
  entregues: number;
  em_rota: number;
  ausente_ou_ocorrencias: number;
  sla?: number | null;
  entrada_habilitada?: boolean;
  entradas?: number | null;
  saidas?: number | null;
  pct_saida_sobre_entrada?: number | null;
  aguardando_saida?: number | null;
  outras_situacoes?: number | null;
  entregues_d0?: number;
  entregues_d1?: number;
  prazo_em_aberto?: number;
  prazo_fora?: number;
  pct_d0?: number;
  pct_d1?: number;
  estado_d1?: string;
  prazo?: AcompanhamentoPrazo | null;
  prazo_por_servico?: AcompanhamentoPrazoPorServico | null;
}

export interface AcompanhamentoDiaResponse {
  items: AcompanhamentoItem[];
  totais: AcompanhamentoTotais;
  agrupar?: AgruparModo;
  data_inicio?: string | null;
  data_fim?: string | null;
}

export interface AcompanhamentoServicoBreakdown {
  total: number;
  pendentes: number;
  entregues: number;
  ausentes: number;
  entregues_d0?: number;
  entregues_d1?: number;
  pct_d0?: number;
  pct_d1?: number;
}

export interface AcompanhamentoPorServico {
  shopee: AcompanhamentoServicoBreakdown;
  mercado_livre: AcompanhamentoServicoBreakdown;
  avulso: AcompanhamentoServicoBreakdown;
}

export interface AcompanhamentoSaidasDiaResponse {
  data: string;
  motoboy_id: number;
  motoboy_nome: string;
  pendentes_hoje: number;
  sum_shopee: number;
  sum_mercado: number;
  sum_avulso: number;
  data_inicio?: string | null;
  data_fim?: string | null;
  por_servico?: AcompanhamentoPorServico | null;
  total_hoje?: number | null;
  entregues_hoje?: number | null;
  ausentes_hoje?: number | null;
}

export type PeriodoParams = {
  data?: string;
  dataInicio?: string;
  dataFim?: string;
  /** pendentes = web; saidas = totais históricos por data da saída */
  modo?: "pendentes" | "saidas";
};

export type AcompanhamentoDiaOpts = {
  motoboyId?: number;
  agrupar?: AgruparModo;
  regiao?: string;
};

function buildPeriodoQuery(periodo?: PeriodoParams): Record<string, string | number> {
  if (!periodo) return {};
  const out: Record<string, string | number> = {};
  if (periodo.dataInicio && periodo.dataFim) {
    if (periodo.dataInicio === periodo.dataFim) {
      out.data = periodo.dataInicio;
    } else {
      out.data_inicio = periodo.dataInicio;
      out.data_fim = periodo.dataFim;
    }
  } else if (periodo.data) {
    out.data = periodo.data;
  }
  if (periodo.modo) out.modo = periodo.modo;
  return out;
}

function emptyTotais(): AcompanhamentoTotais {
  return {
    pedidos: 0,
    entregues: 0,
    em_rota: 0,
    ausente_ou_ocorrencias: 0,
    sla: null,
    entrada_habilitada: false,
    entradas: null,
    saidas: null,
    pct_saida_sobre_entrada: null,
    aguardando_saida: null,
  };
}

export async function getAcompanhamentoSaidasDia(
  motoboyId: number,
  periodo: string | PeriodoParams
): Promise<AcompanhamentoSaidasDiaResponse> {
  const params =
    typeof periodo === "string"
      ? { motoboy_id: motoboyId, data: periodo }
      : { motoboy_id: motoboyId, ...buildPeriodoQuery(periodo) };
  const { data: res } = await client.get<AcompanhamentoSaidasDiaResponse>("/acompanhamento/saidas-dia", {
    params,
  });
  return res;
}

export async function getAcompanhamentoDia(
  dataOrPeriodo: string | PeriodoParams,
  motoboyIdOrOpts?: number | AcompanhamentoDiaOpts
): Promise<AcompanhamentoDiaResponse> {
  const params: Record<string, string | number> =
    typeof dataOrPeriodo === "string"
      ? { data: dataOrPeriodo }
      : { ...buildPeriodoQuery(dataOrPeriodo) };

  const opts: AcompanhamentoDiaOpts =
    typeof motoboyIdOrOpts === "number"
      ? { motoboyId: motoboyIdOrOpts }
      : motoboyIdOrOpts ?? {};

  if (opts.motoboyId != null) params.motoboy_id = opts.motoboyId;
  if (opts.agrupar) params.agrupar = opts.agrupar;
  if (opts.regiao) params.regiao = opts.regiao;

  const { data: res } = await client.get<AcompanhamentoDiaResponse>("/acompanhamento/dia", { params });
  return {
    items: res.items ?? [],
    totais: res.totais ?? emptyTotais(),
    agrupar: (res.agrupar as AgruparModo) || opts.agrupar || "motoboy",
    data_inicio: res.data_inicio,
    data_fim: res.data_fim,
  };
}
