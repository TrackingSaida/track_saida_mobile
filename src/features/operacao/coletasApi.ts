import { apiClient as client } from "../../services/apiClient";

export type ServicoColeta = "Shopee" | "Mercado Livre" | "Avulso";

export interface ColetaItemPayload {
  codigo: string;
  servico: ServicoColeta | string;
  qr_payload_raw?: string;
  is_grande?: boolean;
}

export interface ResumoLote {
  inseridos: number;
  duplicados: number;
  codigos_duplicados: string[];
  contagem: Record<string, number>;
  precos: Record<string, string>;
  total: string;
}

export interface ColetaOut {
  id_coleta: number;
  timestamp: string;
  base: string;
  sub_base: string;
  username_entregador: string;
  shopee: number;
  mercado_livre: number;
  avulso: number;
  valor_total: string;
  origem: string;
  pacotes_g: number;
  g_shopee: number;
  g_ml: number;
  g_avulso: number;
}

export interface SaidaCriadaLote {
  codigo: string;
  id_saida: number;
}

export interface LoteResponse {
  coleta: ColetaOut | null;
  resumo: ResumoLote;
  saidas_criadas: SaidaCriadaLote[];
  totais?: TotaisColetaBase | null;
  qr_atualizado?: boolean;
  qr_alerta?: boolean;
  qr_alerta_mensagem?: string | null;
  codigos_qr_atualizados?: string[];
}

export interface TotaisColetaBase {
  total: number;
  shopee: number;
  mercado_livre: number;
  avulso: number;
}

export interface ColetaLancarAvulsoResult {
  quantidade_criada: number;
  codigos: string[];
  saidas: Array<{
    id_saida: number;
    codigo: string;
    servico: string;
    status: string;
  }>;
  coleta: ColetaOut;
  mensagem: string;
  totais?: TotaisColetaBase | null;
}

export interface EnviarColetaParams {
  base: string;
  item: ColetaItemPayload;
  entregadorId?: number | null;
  dataOperacao?: string | null;
  clientActionId?: string | null;
}

export async function enviarColetaUnica({
  base,
  item,
  entregadorId,
  dataOperacao,
  clientActionId,
}: EnviarColetaParams): Promise<LoteResponse> {
  const body: {
    base: string;
    itens: ColetaItemPayload[];
    entregador_id?: number;
    data_operacao?: string;
  } = {
    base,
    itens: [
      {
        codigo: item.codigo,
        servico: item.servico,
        ...(item.qr_payload_raw ? { qr_payload_raw: item.qr_payload_raw } : {}),
        ...(item.is_grande ? { is_grande: true } : {}),
      },
    ],
  };

  if (typeof entregadorId === "number") {
    body.entregador_id = entregadorId;
  }
  if (dataOperacao) {
    body.data_operacao = dataOperacao;
  }

  const headers =
    clientActionId && String(clientActionId).trim()
      ? { "X-Client-Action-Id": String(clientActionId).trim() }
      : undefined;
  const { data } = await client.post<LoteResponse>("/coletas/lote", body, { headers });
  return data;
}

export type ColetaImportLinha = {
  linha?: number;
  pacote?: string;
  cliente?: string | null;
  endereco_raw?: string | null;
  acao?: string;
  motivo?: string | null;
  erro_tipo?: string | null;
  servico?: string | null;
  servico_key?: string | null;
  codigo?: string | null;
  codigo_exibicao?: string | null;
  endereco?: Record<string, unknown> | null;
  campos_avulso?: Record<string, string> | null;
};

export type ColetaImportErroPotencialAvulso = {
  linha?: number;
  pacote: string;
  motivo: string;
};

export type ColetaImportPreview = {
  base?: string;
  total_linhas: number;
  /** Linhas do arquivo sem pacote/endereço/cliente (não entram na análise). */
  linhas_ignoradas_vazias?: number;
  total_importar: number;
  total_flex: number;
  total_shopee: number;
  total_avulso: number;
  total_pular: number;
  total_erro: number;
  total_erro_potencial_avulso?: number;
  erros_potencial_avulso?: ColetaImportErroPotencialAvulso[];
  enderecos_completos: number;
  enderecos_incompletos: number;
  linhas: ColetaImportLinha[];
};

export type ColetaImportPreviewJobStatus = {
  job_id: string;
  status: "queued" | "running" | "done" | "error" | string;
  done: number;
  total: number;
  message?: string | null;
  result?: ColetaImportPreview | null;
};

export type ColetaImportItemGravado = {
  id_saida: number;
  codigo: string;
  servico: string;
};

export type ColetaImportConfirmResult = {
  inseridos: number;
  adotados: number;
  pulados: number;
  erros: number;
  contagem: Record<string, number>;
  totais?: TotaisColetaBase | null;
  /** Status operacional da base no seletor (ColetaExecucao). */
  status_base?: SituacaoBaseColeta["status"] | string | null;
  id_execucao?: number | null;
  id_coleta?: number;
  id_saidas: number[];
  /** Pacotes inseridos/adotados para listar e permitir remoção na sessão. */
  itens_gravados?: ColetaImportItemGravado[];
  geocode_pendentes: number[];
};

export type ColetaImportConfirmJobStatus = {
  job_id: string;
  status: "queued" | "running" | "done" | "error" | string;
  done: number;
  total: number;
  message?: string | null;
  result?: ColetaImportConfirmResult | null;
};

export type ColetaImportGeocodeResult = {
  processados: number;
  com_coordenada: number;
  falhas: number;
};

export async function startPreviewImportColeta(params: {
  base: string;
  uri: string;
  name: string;
  mimeType?: string | null;
}): Promise<{ job_id: string }> {
  const form = new FormData();
  form.append("file", {
    uri: params.uri,
    name: params.name || "import.csv",
    type: params.mimeType || "application/octet-stream",
  } as unknown as Blob);
  const { data } = await client.post<{ job_id: string }>(
    `/coletas/import/preview?base=${encodeURIComponent(params.base)}`,
    form,
    {
      headers: { "Content-Type": "multipart/form-data" },
      timeout: 120_000,
    }
  );
  return data;
}

export async function getPreviewImportColetaStatus(
  jobId: string
): Promise<ColetaImportPreviewJobStatus> {
  const { data } = await client.get<ColetaImportPreviewJobStatus>(
    `/coletas/import/preview/${encodeURIComponent(jobId)}`,
    { timeout: 60_000 }
  );
  return data;
}

export async function previewImportColeta(params: {
  base: string;
  uri: string;
  name: string;
  mimeType?: string | null;
  onProgress?: (done: number, total: number) => void;
}): Promise<ColetaImportPreview> {
  const start = await startPreviewImportColeta(params);
  const jobId = start?.job_id;
  if (!jobId) throw new Error("Resposta inválida da análise.");
  const started = Date.now();
  const maxMs = 10 * 60 * 1000;
  while (Date.now() - started < maxMs) {
    const status = await getPreviewImportColetaStatus(jobId);
    params.onProgress?.(Number(status.done || 0), Number(status.total || 0));
    if (status.status === "done") {
      if (!status.result) {
        // Snapshot incompleto: continua o poll.
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      return status.result;
    }
    if (status.status === "error") {
      throw new Error(status.message || "Falha ao analisar o arquivo. Analise novamente.");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("A análise demorou demais. Analise novamente.");
}

export async function startConfirmarImportColeta(params: {
  base: string;
  dataOperacao?: string | null;
  linhas: ColetaImportLinha[];
}): Promise<{ job_id: string }> {
  const { data } = await client.post<{ job_id: string }>(
    "/coletas/import/confirmar",
    {
      base: params.base,
      ...(params.dataOperacao ? { data_operacao: params.dataOperacao } : {}),
      linhas: params.linhas,
    },
    { timeout: 120_000 }
  );
  return data;
}

export async function getConfirmarImportColetaStatus(
  jobId: string
): Promise<ColetaImportConfirmJobStatus> {
  const { data } = await client.get<ColetaImportConfirmJobStatus>(
    `/coletas/import/confirmar/${encodeURIComponent(jobId)}`,
    { timeout: 60_000 }
  );
  return data;
}

export async function confirmarImportColeta(params: {
  base: string;
  dataOperacao?: string | null;
  linhas: ColetaImportLinha[];
  onProgress?: (done: number, total: number) => void;
}): Promise<ColetaImportConfirmResult> {
  const start = await startConfirmarImportColeta(params);
  const jobId = start?.job_id;
  if (!jobId) throw new Error("Resposta inválida da confirmação.");
  const started = Date.now();
  const maxMs = 15 * 60 * 1000;
  while (Date.now() - started < maxMs) {
    const status = await getConfirmarImportColetaStatus(jobId);
    params.onProgress?.(Number(status.done || 0), Number(status.total || 0));
    if (status.status === "done") {
      if (!status.result) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      return status.result;
    }
    if (status.status === "error") {
      throw new Error(status.message || "Falha ao confirmar a importação. Tente novamente.");
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("A confirmação demorou demais. Tente novamente.");
}

export async function geocodeImportColeta(idSaidas: number[]): Promise<ColetaImportGeocodeResult> {
  const { data } = await client.post<ColetaImportGeocodeResult>("/coletas/import/geocode", {
    id_saidas: idSaidas,
  });
  return data;
}

export async function lancarAvulsoColeta(params: {
  base: string;
  identificacao?: string | null;
  quantidade: number;
  fotoObjectKeys?: string[];
  photoIds?: string[];
  campos?: Record<string, string>;
  dataOperacao?: string | null;
  clientActionId?: string | null;
}): Promise<ColetaLancarAvulsoResult> {
  const keys = (params.fotoObjectKeys || []).map((k) => String(k || "").trim()).filter(Boolean);
  const ids = (params.photoIds || []).map((k) => (k == null ? null : String(k)));
  const headers =
    params.clientActionId && String(params.clientActionId).trim()
      ? { "X-Client-Action-Id": String(params.clientActionId).trim() }
      : undefined;
  const { data } = await client.post<ColetaLancarAvulsoResult>(
    "/coletas/lancar-avulso",
    {
      base: params.base,
      quantidade: params.quantidade,
      ...(params.identificacao ? { identificacao: params.identificacao } : {}),
      ...(params.campos && Object.keys(params.campos).length ? { campos: params.campos } : {}),
      ...(keys[0] ? { foto_object_key: keys[0] } : {}),
      ...(keys.length ? { foto_object_keys: keys } : {}),
      ...(ids[0] ? { photo_id: ids[0] } : {}),
      ...(ids.length ? { photo_ids: ids } : {}),
      ...(params.dataOperacao ? { data_operacao: params.dataOperacao } : {}),
    },
    headers ? { headers } : undefined
  );
  return data;
}

export interface ParticipanteSituacaoColeta {
  user_id: number;
  username: string;
  status: "em_coleta" | "finalizado";
  total: number;
  id_participante?: number;
  shopee?: number;
  mercado_livre?: number;
  avulso?: number;
  versao?: number;
  sem_volume?: boolean;
  valor_total?: string;
  pode_editar?: boolean;
  pode_corrigir?: boolean;
}

export interface SituacaoBaseColeta {
  base_id: number;
  base: string;
  endereco_completo?: string | null;
  /** Dia da coleta (YYYY-MM-DD); útil em períodos multi-dia. */
  data_operacao?: string | null;
  status: "pendente" | "em_coleta" | "coletado" | "sem_volume" | "nao_programado";
  id_execucao: number | null;
  modo: "codigo" | "coleta_manual" | "ambos" | null;
  total: number;
  shopee: number;
  mercado_livre: number;
  avulso: number;
  valor_total?: string;
  precos?: { shopee: string; mercado_livre: string; avulso: string };
  participantes: ParticipanteSituacaoColeta[];
  participando: boolean;
  pode_ajudar: boolean;
  pode_corrigir?: boolean;
  /** Dia sem execução, montado na consulta do período. */
  sintetico?: boolean;
  atualizado_em?: string | null;
  /** Contas de marketplace conectadas ao seller. */
  contas?: ContaConectadaSeller[];
  /** Pedidos sincronizados aguardando coleta; null fora do dia de hoje ou sem conta conectada. */
  a_coletar?: AColetarSeller | null;
}

export interface ContaConectadaSeller {
  canal: "Mercado Livre" | "Shopee";
  conta: string | null;
}

export interface AColetarSeller {
  total: number;
  mercado_livre: number;
  shopee: number;
}

export interface SituacaoColetasResponse {
  data_operacao: string;
  data_inicio?: string;
  data_fim?: string;
  pode_corrigir_quantidades?: boolean;
  resumo: {
    pendentes: number;
    em_coleta: number;
    sem_volume?: number;
    coletadas: number;
    a_coletar?: (AColetarSeller & { sellers: number }) | null;
  };
  itens: SituacaoBaseColeta[];
}

export async function consultarSituacaoColetas(dataOperacao: string): Promise<SituacaoColetasResponse> {
  const { data } = await client.get<SituacaoColetasResponse>("/coletas/operacionais/situacao", {
    params: { data_operacao: dataOperacao },
  });
  return data;
}

export interface ExecucaoOperacionalParticipante {
  id_participante: number;
  user_id: number;
  motoboy_id?: number | null;
  username: string;
  shopee: number;
  mercado_livre: number;
  avulso: number;
  pacotes_g?: number;
  g_shopee?: number;
  g_ml?: number;
  g_avulso?: number;
  sem_volume: boolean;
  status: "em_coleta" | "finalizado" | string;
  versao: number;
  total: number;
  pode_editar?: boolean;
}

export interface ExecucaoOperacional {
  id_execucao: number;
  base_id: number;
  base: string;
  data_operacao: string;
  modo: "codigo" | "coleta_manual" | "ambos" | string;
  status: "em_coleta" | "coletado" | "sem_volume" | string;
  total: number;
  shopee: number;
  mercado_livre: number;
  avulso: number;
  participantes: ExecucaoOperacionalParticipante[];
}

export async function listarExecucoesOperacionais(params: {
  dataInicio: string;
  dataFim: string;
  somenteMinhas?: boolean;
}): Promise<ExecucaoOperacional[]> {
  const { data } = await client.get<ExecucaoOperacional[]>("/coletas/operacionais/", {
    params: {
      data_inicio: params.dataInicio,
      data_fim: params.dataFim,
      ...(params.somenteMinhas ? { somente_minhas: true } : {}),
    },
  });
  return Array.isArray(data) ? data : [];
}

function normalizarStatusExecucao(status: string): SituacaoBaseColeta["status"] {
  if (status === "em_coleta" || status === "coletado" || status === "sem_volume" || status === "pendente") {
    return status;
  }
  return "coletado";
}

function mapExecucaoParaSituacao(item: ExecucaoOperacional): SituacaoBaseColeta {
  const dataOp =
    typeof item.data_operacao === "string"
      ? item.data_operacao.slice(0, 10)
      : String(item.data_operacao || "").slice(0, 10);
  const modo =
    item.modo === "codigo" || item.modo === "coleta_manual" || item.modo === "ambos" ? item.modo : null;
  return {
    base_id: item.base_id,
    base: item.base,
    data_operacao: dataOp || null,
    status: normalizarStatusExecucao(item.status),
    id_execucao: item.id_execucao,
    modo,
    total: Number(item.total || 0),
    shopee: Number(item.shopee || 0),
    mercado_livre: Number(item.mercado_livre || 0),
    avulso: Number(item.avulso || 0),
    participantes: (item.participantes || []).map((p) => ({
      id_participante: p.id_participante,
      user_id: p.user_id,
      username: p.username,
      status: p.status === "em_coleta" ? "em_coleta" : "finalizado",
      total: Number(p.total || 0),
      shopee: Number(p.shopee || 0),
      mercado_livre: Number(p.mercado_livre || 0),
      avulso: Number(p.avulso || 0),
      versao: Number(p.versao || 1),
      sem_volume: Boolean(p.sem_volume),
      pode_editar: Boolean(p.pode_editar),
      pode_corrigir: false,
    })),
    participando: false,
    pode_ajudar: false,
    pode_corrigir: false,
  };
}

function resumoDeItens(itens: SituacaoBaseColeta[]): SituacaoColetasResponse["resumo"] {
  let pendentes = 0;
  let em_coleta = 0;
  let sem_volume = 0;
  let coletadas = 0;
  for (const item of itens) {
    if (item.status === "pendente") pendentes += 1;
    else if (item.status === "em_coleta") em_coleta += 1;
    else if (item.status === "sem_volume") sem_volume += 1;
    else coletadas += 1;
  }
  return { pendentes, em_coleta, sem_volume, coletadas };
}

/**
 * Dia único → situação (todas as bases).
 * Intervalo → listagem de execuções no período.
 */
export async function carregarConsultaColetasPorPeriodo(
  dataInicio: string,
  dataFim: string
): Promise<SituacaoColetasResponse> {
  if (dataInicio === dataFim) {
    const payload = await consultarSituacaoColetas(dataInicio);
    const itens = (payload.itens || []).map((item) => ({
      ...item,
      data_operacao: item.data_operacao || dataInicio,
    }));
    return {
      ...payload,
      data_operacao: payload.data_operacao || dataInicio,
      data_inicio: dataInicio,
      data_fim: dataFim,
      itens,
      resumo: payload.resumo || resumoDeItens(itens),
    };
  }

  const rows = await listarExecucoesOperacionais({ dataInicio, dataFim });
  const itens = rows.map(mapExecucaoParaSituacao);
  return {
    data_operacao: dataFim,
    data_inicio: dataInicio,
    data_fim: dataFim,
    itens,
    resumo: resumoDeItens(itens),
  };
}

/** A listagem de período não traz permissão nem preço. A situação de hoje completa só as execuções desse dia. */
export function complementarExecucoesComSituacaoHoje(
  itens: SituacaoBaseColeta[],
  situacao: SituacaoColetasResponse,
  hoje: string
): SituacaoBaseColeta[] {
  const porBase = new Map(situacao.itens.map((item) => [item.base_id, item]));
  return itens.map((item) => {
    const data = (item.data_operacao || "").slice(0, 10);
    if (data !== hoje) return item;
    const origemBase = porBase.get(item.base_id);
    if (!origemBase) return item;
    const porParticipante = new Map(
      origemBase.participantes
        .filter((participante) => participante.id_participante != null)
        .map((participante) => [participante.id_participante as number, participante])
    );
    return {
      ...item,
      precos: origemBase.precos || item.precos,
      atualizado_em: origemBase.atualizado_em ?? item.atualizado_em,
      pode_corrigir: Boolean(origemBase.pode_corrigir),
      participantes: item.participantes.map((participante) => {
        const origem = participante.id_participante != null ? porParticipante.get(participante.id_participante) : undefined;
        if (!origem) return participante;
        return {
          ...participante,
          pode_corrigir: Boolean(origem.pode_corrigir),
          versao: origem.versao ?? participante.versao,
          valor_total: origem.valor_total ?? participante.valor_total,
        };
      }),
    };
  });
}

export interface CorrigirQuantidadesPayload {
  shopee: number;
  mercado_livre: number;
  avulso: number;
  versao: number;
  origem_cliente: "mobile" | "web";
}

export interface CorrigirQuantidadesResult {
  id_participante: number;
  base: string;
  data_operacao: string;
  modo: string;
  tipo_ajuste: "manual" | "leitura";
  shopee: number;
  mercado_livre: number;
  avulso: number;
  delta_shopee: number;
  delta_mercado_livre: number;
  delta_avulso: number;
  valor_anterior: string;
  valor_novo: string;
  versao: number;
}

export async function corrigirQuantidadesParticipante(
  idParticipante: number,
  payload: CorrigirQuantidadesPayload
): Promise<CorrigirQuantidadesResult> {
  const { data } = await client.post<CorrigirQuantidadesResult>(
    `/coletas/operacionais/participantes/${idParticipante}/corrigir`,
    payload
  );
  return data;
}

export interface ColetaOperacionalConfig {
  modo_operacao: "desativado" | "codigo" | "coleta_manual" | "ambos";
  coleta_habilitada: boolean;
  permite_leitura: boolean;
  permite_manual: boolean;
}

export async function obterConfigColetaOperacional(): Promise<ColetaOperacionalConfig> {
  const { data } = await client.get<ColetaOperacionalConfig>("/coletas/operacionais/config");
  return data;
}

export interface IniciarColetaOperacionalPayload {
  metodo: "codigo" | "coleta_manual";
  ajudar?: boolean;
  data_operacao?: string;
}

/** Marca a base como Em coleta para o dia (visível aos demais usuários). */
export async function iniciarColetaOperacional(
  baseId: number,
  payload: IniciarColetaOperacionalPayload
): Promise<ExecucaoOperacional> {
  const { data } = await client.post<ExecucaoOperacional>(
    `/coletas/operacionais/bases/${baseId}/iniciar`,
    {
      metodo: payload.metodo,
      ajudar: Boolean(payload.ajudar),
      ...(payload.data_operacao ? { data_operacao: payload.data_operacao } : {}),
    }
  );
  return data;
}

/** Sai da coleta sem volume: base volta a Pendente se ninguém mais estiver nela. */
export async function liberarParticipacaoColeta(idExecucao: number): Promise<void> {
  await client.delete(`/coletas/operacionais/execucoes/${idExecucao}/participacao`);
}

/** Finaliza a participação/execução da coleta (status → Coletado ou Sem volume). */
export async function finalizarColetaOperacional(
  idExecucao: number,
  opts?: { clientActionId?: string | null }
): Promise<ExecucaoOperacional> {
  const headers =
    opts?.clientActionId && String(opts.clientActionId).trim()
      ? { "X-Client-Action-Id": String(opts.clientActionId).trim() }
      : undefined;
  const { data } = await client.post<ExecucaoOperacional>(
    `/coletas/operacionais/execucoes/${idExecucao}/finalizar`,
    {},
    { headers }
  );
  return data;
}

export interface ColetaManualOperacionalPayload {
  base_id: number;
  data_operacao: string;
  shopee: number;
  mercado_livre: number;
  avulso: number;
  sem_volume: boolean;
  origem_cliente: "mobile";
  /** Soma ao volume já lançado (retroativo). */
  acrescentar?: boolean;
  /** Pacotes grandes por categoria e serviço (ml = Mercado Livre/Flex). */
  g_categorias?: Array<{ categoria_g_id: number; shopee: number; ml: number; avulso: number }>;
  /** Idempotência no backend (`/manual` deduplica por body, não pelo header). */
  client_request_id?: string | null;
}

export async function lancarColetaManualOperacional(
  payload: ColetaManualOperacionalPayload,
  opts?: { clientActionId?: string | null }
): Promise<unknown> {
  const fromOpt =
    opts?.clientActionId && String(opts.clientActionId).trim()
      ? String(opts.clientActionId).trim()
      : "";
  const fromBody =
    payload.client_request_id && String(payload.client_request_id).trim()
      ? String(payload.client_request_id).trim()
      : "";
  const clientRequestId = fromOpt || fromBody;
  const body: ColetaManualOperacionalPayload = {
    ...payload,
    ...(clientRequestId.length >= 8 ? { client_request_id: clientRequestId } : {}),
  };
  const headers = clientRequestId
    ? { "X-Client-Action-Id": clientRequestId }
    : undefined;
  const { data } = await client.post("/coletas/operacionais/manual", body, {
    ...(headers ? { headers } : {}),
  });
  return data;
}

export interface ResumoBaseColeta {
  base_id: number;
  base: string;
  data_operacao: string;
  status: string;
  id_execucao: number | null;
  total: number;
  shopee: number;
  mercado_livre: number;
  avulso: number;
  atualizado_em?: string | null;
}

export async function consultarResumoBaseColeta(
  baseId: number,
  dataOperacao: string
): Promise<ResumoBaseColeta> {
  const { data } = await client.get<ResumoBaseColeta>(
    `/coletas/operacionais/bases/${baseId}/resumo`,
    { params: { data_operacao: dataOperacao } }
  );
  return data;
}

export interface LeituraColetaItem {
  id_saida: number;
  codigo: string;
  servico: string | null;
  horario: string;
  operador: string;
  operador_user_id?: number | null;
  situacao: string;
  status?: string | null;
  pode_remover: boolean;
  motivo_bloqueio?: string | null;
}

export interface LeiturasColetaResponse {
  base_id: number;
  base: string;
  data_operacao: string;
  itens: LeituraColetaItem[];
  next_cursor: string | null;
  has_more: boolean;
}

export async function listarLeiturasColeta(params: {
  baseId: number;
  dataOperacao: string;
  limit?: number;
  cursor?: string | null;
  somenteMinhas?: boolean;
}): Promise<LeiturasColetaResponse> {
  const { data } = await client.get<LeiturasColetaResponse>("/coletas/operacionais/leituras", {
    params: {
      base_id: params.baseId,
      data_operacao: params.dataOperacao,
      limit: params.limit ?? 40,
      ...(params.cursor ? { cursor: params.cursor } : {}),
      ...(params.somenteMinhas ? { somente_minhas: true } : {}),
    },
  });
  return data;
}

export interface RemoverLeituraColetaResult {
  removido: boolean;
  id_saida: number;
  codigo: string;
  totais: TotaisColetaBase;
  idempotente?: boolean;
}

export async function removerLeituraColeta(
  idSaida: number,
  motivo?: string
): Promise<RemoverLeituraColetaResult> {
  const { data } = await client.post<RemoverLeituraColetaResult>(`/leituras/${idSaida}/remover`, {
    ...(motivo ? { motivo } : {}),
  });
  return data;
}

export interface TransferirBaseColetaResult {
  transferidos: number;
  base_origem: string;
  base_destino: string;
  data_operacao: string;
  contagem: Record<string, number>;
  status_origem: string;
  status_destino: string;
  totais_origem: TotaisColetaBase | Record<string, number>;
  totais_destino: TotaisColetaBase | Record<string, number>;
}

export async function transferirBaseColeta(params: {
  idsSaida: number[];
  baseDestino: string;
}): Promise<TransferirBaseColetaResult> {
  const { data } = await client.post<TransferirBaseColetaResult>(
    "/coletas/operacionais/transferir-base",
    {
      ids_saida: params.idsSaida,
      base_destino: params.baseDestino,
      origem_cliente: "mobile",
    }
  );
  return data;
}
