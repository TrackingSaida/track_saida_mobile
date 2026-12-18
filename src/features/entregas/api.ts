import { AxiosError } from "axios";
import { apiClient } from "../../services/apiClient";
import {
  chaveDaTentativa,
  ConfirmacaoCanceladaError,
  encerrarTentativa,
  idTentativaConfirmacao,
  isSaidaNaoConfirmada,
  pedirConfirmacaoContextual,
} from "./confirmacaoSaidaGate";
import type {
  EntregaListItem,
  EntregaHistoricoItem,
  ResumoEntregas,
  MotivoAusencia,
  ScanConflito,
  ExtratoFinanceiro,
  ExtratoStatusFiltro,
  MarcacaoEntregaResponse,
  RotasResumo,
  FinalizarLoteBody,
  FinalizarLoteResponse,
  EnderecoSugestoesBody,
  EnderecoSugestoesResponse,
  PlaceDetailsBody,
  PlaceDetailsResponse,
} from "./types";

const client = apiClient;

export async function getResumoEntregas(): Promise<ResumoEntregas> {
  const dataHoje = getTodayISO();
  const { data } = await client.get<ResumoEntregas>("/mobile/entregas/resumo", {
    params: { data: dataHoje },
  });
  return data;
}

/** Data de hoje no fuso LOCAL do dispositivo (YYYY-MM-DD) para filtrar por "hoje". */
export function getTodayISO(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export type FinalizadasSubtipo = "entregue" | "cancelado";

export type FinalizadasListParams = { dia?: "hoje"; data?: string };

function sortEntregasDesc(items: EntregaListItem[]): EntregaListItem[] {
  return [...items].sort((a, b) => {
    const da = String(a.data_hora_entrega || a.data || "");
    const db = String(b.data_hora_entrega || b.data || "");
    return db.localeCompare(da);
  });
}

/** Lista finalizadas conforme filtros independentes (entregue / cancelado). */
export async function fetchFinalizadasFiltradas(
  params: FinalizadasListParams | undefined,
  filtros: { entregue: boolean; cancelado: boolean }
): Promise<EntregaListItem[]> {
  const { entregue, cancelado } = filtros;
  if (entregue && cancelado) {
    const [entregues, cancelados] = await Promise.all([
      getEntregas("finalizadas", { ...params, subtipo: "entregue" }),
      getEntregas("finalizadas", { ...params, subtipo: "cancelado" }),
    ]);
    const byId = new Map<number, EntregaListItem>();
    [...entregues, ...cancelados].forEach((d) => byId.set(d.id_saida, d));
    return sortEntregasDesc(Array.from(byId.values()));
  }
  if (entregue) return getEntregas("finalizadas", { ...params, subtipo: "entregue" });
  if (cancelado) return getEntregas("finalizadas", { ...params, subtipo: "cancelado" });
  return [];
}

export async function getEntregas(
  status: "pendente" | "finalizadas" | "ausentes",
  params?: { dia?: "hoje"; data?: string; subtipo?: FinalizadasSubtipo }
): Promise<EntregaListItem[]> {
  const dataHoje = getTodayISO();
  const useHoje = params?.dia === "hoje";
  const query: Record<string, string | number> = {
    status,
    _: Date.now(), // evita cache
  };
  if (useHoje) {
    query.dia = "hoje";
    query.data = params?.data ?? dataHoje;
  }
  if (status === "finalizadas" && params?.subtipo) {
    query.subtipo = params.subtipo;
  }
  const { data } = await client.get<EntregaListItem[]>("/mobile/entregas", {
    params: query,
  });
  return data;
}

export async function getExtratoFinanceiro(params?: {
  data_inicio?: string;
  data_fim?: string;
  status_filtro?: ExtratoStatusFiltro;
}): Promise<ExtratoFinanceiro> {
  const { data } = await client.get<ExtratoFinanceiro>("/mobile/entregas/extrato", {
    params: {
      data_inicio: params?.data_inicio,
      data_fim: params?.data_fim,
      status_filtro: params?.status_filtro ?? "grupo_entregue",
    },
  });
  return {
    ...data,
    itens_cancelados: data.itens_cancelados ?? [],
    dias: (data.dias ?? []).map((d) => ({
      ...d,
      itens: d.itens ?? [],
      itens_cancelados: d.itens_cancelados ?? [],
    })),
  };
}

export async function getEntrega(idSaida: number): Promise<EntregaListItem> {
  const { data } = await client.get<EntregaListItem>(`/mobile/entrega/${idSaida}`);
  return data;
}

export async function getEntregaHistorico(idSaida: number): Promise<EntregaHistoricoItem[]> {
  const { data } = await client.get<EntregaHistoricoItem[]>(
    `/mobile/entrega/${encodeURIComponent(String(idSaida))}/historico`
  );
  return Array.isArray(data) ? data : [];
}

export async function iniciarRota(deliveryIds?: number[]): Promise<{ atualizados: number }> {
  const body = deliveryIds?.length ? { delivery_ids: deliveryIds } : {};
  const { data } = await client.post<{ atualizados: number }>("/mobile/iniciar-rota", body);
  return data;
}

export interface SaidaSessaoPendenteItem {
  sessao_id: number;
  id_saida: number;
  codigo?: string | null;
  servico?: string | null;
  situacao: string;
  situacao_label?: string | null;
  acao: string;
  acao_label?: string | null;
  finalizada_em?: string | null;
}

export interface SaidaSessoesPendentesResponse {
  fluxo_confirmacao_ativo: boolean;
  sessao_ids: number[];
  total: number;
  itens: SaidaSessaoPendenteItem[];
}

export async function getSaidaSessoesPendentes(): Promise<SaidaSessoesPendentesResponse> {
  const { data } = await client.get<SaidaSessoesPendentesResponse>(
    "/mobile/saida-sessoes/pendentes"
  );
  return data;
}

export async function confirmarSaidaSessoes(input?: {
  sessao_ids?: number[];
  ids_removidos?: number[];
  chave_idempotente?: string;
}): Promise<{
  sessao_ids: number[];
  ids_confirmados: number[];
  ids_removidos: number[];
  ids_ignorados?: number[];
  total_confirmado: number;
}> {
  const tentativa = idTentativaConfirmacao(input);
  const chaveInformada = input?.chave_idempotente?.trim();
  const chave = chaveInformada || chaveDaTentativa(tentativa);
  try {
    const { data } = await client.post("/mobile/saida-sessoes/confirmar", {
      sessao_ids: input?.sessao_ids ?? [],
      ids_removidos: input?.ids_removidos ?? [],
      chave_idempotente: chave,
    });
    if (!chaveInformada) encerrarTentativa(tentativa);
    // Invalida UI local (Scan/Home) para não reoferecer confirmação stale.
    try {
      const { useScanSessionStore } = await import("../../store/scanSessionStore");
      const scan = useScanSessionStore.getState();
      scan.clearLeituras();
      scan.setRotaIniciada(true);
      const { useSaidaConfirmacaoUiStore } = await import("../../store/saidaConfirmacaoUiStore");
      useSaidaConfirmacaoUiStore.getState().markConfirmed();
    } catch {
      /* best-effort */
    }
    try {
      const { trackTelemetry } = await import("../../services/telemetry/telemetryClient");
      void trackTelemetry({
        event_name: "saida_confirmada_client",
        props: {
          sessao_ids_count: Array.isArray(data?.sessao_ids)
            ? data.sessao_ids.length
            : Array.isArray(input?.sessao_ids)
              ? input.sessao_ids.length
              : 0,
        },
      });
    } catch {
      /* best-effort */
    }
    return data;
  } catch (error) {
    throw error;
  }
}

async function retomarAposConfirmacao<T>(chave: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isSaidaNaoConfirmada(error)) throw error;
    const pendentes = await getSaidaSessoesPendentes();
    const total = pendentes.fluxo_confirmacao_ativo ? pendentes.total : 0;
    if (total <= 0) throw error;
    const confirmou = await pedirConfirmacaoContextual(total);
    if (!confirmou) throw new ConfirmacaoCanceladaError();
    await confirmarSaidaSessoes({
      sessao_ids: pendentes.sessao_ids,
      chave_idempotente: chave,
    });
    return await run();
  }
}

function chaveRetomada(prefixo: string, headers?: Record<string, string>): string {
  const actionId = headers?.["X-Client-Action-Id"] || headers?.["x-client-action-id"];
  if (actionId) return chaveDaTentativa(`${prefixo}:${actionId}`);
  return `saida-${prefixo}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface EntregueBody {
  tipo_recebedor?: string | null;
  nome_recebedor?: string | null;
  tipo_documento?: string | null;
  numero_documento?: string | null;
  observacao_entrega?: string | null;
}

export interface CamposObrigatoriosValidationError {
  code?: string;
  campos_faltantes?: string[];
  message?: string;
}

export async function marcarEntregue(
  idSaida: number,
  body?: EntregueBody,
  headers?: Record<string, string>
): Promise<MarcacaoEntregaResponse> {
  const chave = chaveRetomada(`entregue-${idSaida}`, headers);
  return retomarAposConfirmacao(chave, async () => {
    const { data } = await client.post<MarcacaoEntregaResponse>(
      `/mobile/entrega/${idSaida}/entregue`,
      body ?? {},
      headers ? { headers } : undefined
    );
    return data;
  });
}

export async function marcarAusente(
  idSaida: number,
  motivoId: number,
  observacao?: string,
  headers?: Record<string, string>
): Promise<MarcacaoEntregaResponse> {
  const chave = chaveRetomada(`ausente-${idSaida}`, headers);
  return retomarAposConfirmacao(chave, async () => {
    const { data } = await client.post<MarcacaoEntregaResponse>(
      `/mobile/entrega/${idSaida}/ausente`,
      { motivo_id: motivoId, observacao: observacao || null },
      headers ? { headers } : undefined
    );
    return data;
  });
}

export interface DevolverBody {
  observacao?: string | null;
  recebido_por: string;
  base_coletada?: string | null;
}

export interface DevolucaoBuscaItem {
  id_saida: number;
  codigo?: string | null;
  codigo_exibicao?: string | null;
  status: string;
  status_label: string;
  servico?: string | null;
  base?: string | null;
  cliente?: string | null;
  endereco?: string | null;
  endereco_formatado?: string | null;
  ja_cancelado: boolean;
}

export async function buscarPacoteDevolucao(codigo: string): Promise<DevolucaoBuscaItem> {
  const { data } = await client.get<DevolucaoBuscaItem>("/mobile/devolucao/buscar", {
    params: { codigo },
  });
  return data;
}

export async function marcarDevolver(
  idSaida: number,
  body: DevolverBody,
  headers?: Record<string, string>
): Promise<MarcacaoEntregaResponse> {
  const { data } = await client.post<MarcacaoEntregaResponse>(
    `/mobile/entrega/${idSaida}/devolver`,
    body,
    headers ? { headers } : undefined
  );
  return data;
}

export type DeliveryPhotoTipo = "entregue" | "ausente" | "devolucao" | "lancar_avulso";

export async function finalizarLote(body: FinalizarLoteBody): Promise<FinalizarLoteResponse> {
  const tentativa = `lote:${body.acao}:${[...body.ids].sort((a, b) => a - b).join(",")}`;
  const chave = chaveDaTentativa(tentativa);
  const data = await retomarAposConfirmacao(chave, async () => {
    const { data: resposta } = await client.post<FinalizarLoteResponse>(
      "/mobile/entregas/finalizar-lote",
      body
    );
    return resposta;
  });
  encerrarTentativa(tentativa);
  return data;
}

export interface PresignUploadResponse {
  upload_url: string;
  object_key: string;
  headers: { "Content-Type"?: string };
}

export async function getPresignUpload(params: {
  filename: string;
  /** Omitido para foto pendente de lançamento avulso (antes de criar a saída). */
  id_saida?: number;
  tipo: DeliveryPhotoTipo;
  content_type: string;
  photo_id?: string;
}): Promise<PresignUploadResponse> {
  const { data } = await client.post<PresignUploadResponse>("/upload/presign", params);
  return data;
}

export async function patchFotoSaida(
  idSaida: number,
  fotoUrl: string,
  status: DeliveryPhotoTipo,
  validarCamposObrigatorios = true,
  alterarStatus = true,
  photoId?: string,
  headers?: Record<string, string>
): Promise<void> {
  await client.patch(
    `/saidas/${idSaida}/foto`,
    {
      foto_url: fotoUrl,
      status,
      photo_id: photoId || undefined,
      validar_campos_obrigatorios: !!validarCamposObrigatorios,
      alterar_status: !!alterarStatus,
    },
    headers ? { headers } : undefined
  );
}

export async function getMotivosAusencia(): Promise<MotivoAusencia[]> {
  const { data } = await client.get<MotivoAusencia[]>("/mobile/motivos-ausencia");
  return data;
}

export interface EnderecoBody {
  destinatario: string;
  rua: string;
  numero: string;
  complemento?: string | null;
  bairro: string;
  cidade: string;
  estado: string;
  cep: string;
  latitude?: number | null;
  longitude?: number | null;
  origem?: "manual" | "ocr" | "voz" | "suggestion" | "autocomplete" | "mapa" | "google_places";
  coord_precision?: "rooftop" | "street" | "approx" | null;
  geocode_source?: string | null;
  geocode_score?: number | null;
  /** Bairro informado pelo usuário antes da sugestão (telemetria). */
  bairro_informado?: string | null;
  address_events?: string[] | null;
}

export async function putEndereco(idSaida: number, body: EnderecoBody): Promise<EntregaListItem> {
  const { data } = await client.put<EntregaListItem>(`/mobile/entrega/${idSaida}/endereco`, body);
  return data;
}

const ENDERECO_SUGESTOES_TIMEOUT_MS = 10_000;
const ROUTE_OPTIMIZE_TIMEOUT_MS = 30_000;

export async function postEnderecoSugestoes(
  body: EnderecoSugestoesBody
): Promise<EnderecoSugestoesResponse> {
  const { data } = await client.post<EnderecoSugestoesResponse>(
    "/mobile/enderecos/sugestoes",
    body,
    { timeout: ENDERECO_SUGESTOES_TIMEOUT_MS }
  );
  return data;
}

export type CidadeOperacaoApi = {
  cidade: string;
  estado: string;
  peso?: number;
};

/** Top cidades da sub_base do motoboy (endereços conhecidos / operação). */
export async function getCidadesOperacao(): Promise<CidadeOperacaoApi[]> {
  const { data } = await client.get<{ cidades: CidadeOperacaoApi[] }>(
    "/mobile/enderecos/cidades-operacao",
    { timeout: 10_000 }
  );
  return data?.cidades ?? [];
}

export async function postEnderecoPlaceDetails(
  body: PlaceDetailsBody
): Promise<PlaceDetailsResponse> {
  const { data } = await client.post<PlaceDetailsResponse>("/mobile/enderecos/place-details", body);
  return data;
}

export interface ScanSuccess {
  ok: true;
  conflito: false;
  ja_existia?: boolean;
  entrega: EntregaListItem;
  qr_atualizado?: boolean;
  qr_alerta?: boolean;
  qr_alerta_mensagem?: string;
  fluxo_confirmacao_ativo?: boolean;
  sessao_id?: number | null;
  sessao_status?: string | null;
  sessao_total?: number | null;
}

export interface ScanConflict {
  conflito: true;
  motoboy_atual: string;
  id_saida: number;
}

export interface ScanLeituraDiaAnterior {
  code: "LEITURA_DIA_ANTERIOR";
  conflito?: false;
  id_saida: number;
  data_operacional_anterior: string;
  status_atual?: string;
  motoboy_id?: number | null;
  motoboy_nome?: string | null;
}

export interface ScanLeituraEncerrado {
  code: "LEITURA_ENCERRADO_SISTEMA";
  conflito?: false;
  id_saida: number;
  status_atual?: string;
  motoboy_id?: number | null;
  motoboy_nome?: string | null;
  message?: string;
}

export interface ScanStatusFinalizado {
  code: "STATUS_FINALIZADO";
  id_saida?: number;
  status_atual?: string;
  message?: string;
}

/**
 * Envia para /mobile/scan o valor bruto lido do scanner quando disponível.
 * O backend faz normalize_codigo(...) e extrai codigo/servico/qr_payload_raw.
 */
export type ScanOrigem = "camera" | "manual" | "selecao";

export async function scanCodigo(
  codigoBrutoOuNormalizado: string,
  origem: ScanOrigem = "camera"
): Promise<
  ScanSuccess | ScanConflict | ScanLeituraDiaAnterior | ScanLeituraEncerrado | ScanStatusFinalizado
> {
  try {
    const { data } = await client.post<ScanSuccess>("/mobile/scan", {
      codigo: codigoBrutoOuNormalizado,
      origem,
    });
    return data;
  } catch (err) {
    const ax = err as AxiosError<
      ScanConflict | ScanLeituraDiaAnterior | ScanLeituraEncerrado | ScanStatusFinalizado
    >;
    if (ax.response?.status === 409 && ax.response?.data) {
      return ax.response.data;
    }
    if (ax.response?.status === 422 && ax.response?.data && (ax.response.data as ScanStatusFinalizado).code === "STATUS_FINALIZADO") {
      return ax.response.data as ScanStatusFinalizado;
    }
    throw err;
  }
}

export async function assumirEntrega(idSaida: number): Promise<void> {
  await client.post(`/mobile/entrega/${idSaida}/assumir`);
}

export type TransferenciaPendenteResumo = {
  transferencia_id: number;
  id_saida: number;
  codigo?: string | null;
  rota_id?: string | null;
  motoboy_destino_id?: number | null;
  motoboy_destino_nome?: string | null;
  motoboy_origem_id?: number | null;
  motoboy_origem_nome?: string | null;
  criada_em?: string | null;
};

export async function listarTransferenciasPendentes(): Promise<TransferenciaPendenteResumo[]> {
  const { data } = await client.get<{ items: TransferenciaPendenteResumo[] }>(
    "/mobile/transferencias/pendentes"
  );
  return data?.items ?? [];
}

export async function aceitarTransferencia(transferenciaId: number): Promise<void> {
  await client.post(`/mobile/transferencias/${transferenciaId}/aceitar`);
}

export async function recusarTransferencia(transferenciaId: number): Promise<void> {
  await client.post(`/mobile/transferencias/${transferenciaId}/recusar`);
}

export function isTransferenciaAguardandoAceite(err: unknown): {
  transferenciaId?: number;
  message: string;
  motoboyOrigemNome?: string | null;
} | null {
  const ax = err as { response?: { status?: number; data?: { detail?: unknown } } };
  if (ax?.response?.status !== 409) return null;
  const detail = ax.response.data?.detail;
  const obj =
    detail && typeof detail === "object"
      ? (detail as {
          code?: string;
          transferencia_id?: number;
          message?: string;
          motoboy_origem_nome?: string | null;
        })
      : null;
  if (obj?.code !== "TRANSFERENCIA_AGUARDANDO_ACEITE") return null;
  const origemNome =
    typeof obj.motoboy_origem_nome === "string" && obj.motoboy_origem_nome.trim()
      ? obj.motoboy_origem_nome.trim()
      : null;
  return {
    transferenciaId: obj.transferencia_id,
    motoboyOrigemNome: origemNome,
    message:
      obj.message ||
      (origemNome
        ? `Este pedido está com ${origemNome} em rota iniciada. A transferência aguarda o aceite dele.`
        : "Aguardando aceite do entregador atual. As paradas da rota dele podem mudar."),
  };
}

export async function confirmarNovaSaidaMesmoEntregador(idSaida: number): Promise<void> {
  await client.post(`/mobile/entrega/${idSaida}/confirmar-nova-saida-mesmo-entregador`, { origem: "mobile" });
}

export async function confirmarReativacaoEncerrado(idSaida: number): Promise<void> {
  await client.post(`/mobile/entrega/${idSaida}/confirmar-reativacao-encerrado`, { origem: "mobile" });
}

export interface LancarAvulsoResult {
  quantidade_criada: number;
  codigos: string[];
  saidas: Array<{
    id_saida: number;
    codigo: string;
    servico: string;
    status: string;
  }>;
  mensagem: string;
}

export async function lancarAvulsoMobile(body: {
  identificacao?: string | null;
  quantidade: number;
  foto_object_key?: string;
  photo_id?: string;
  foto_object_keys?: string[];
  photo_ids?: string[];
  campos?: Record<string, string>;
  motivo_excepcional?: string;
}): Promise<LancarAvulsoResult> {
  const { data } = await client.post<LancarAvulsoResult>("/pedidos/lancar-avulso", body);
  return data;
}

export async function removerEntrega(idSaida: number): Promise<void> {
  await client.post(`/leituras/${idSaida}/remover`, {
    motivo: "Remoção de leitura pelo app do entregador",
  });
}

export async function removerLeituraPorCodigoSaida(params: {
  codigo: string;
  motoboyId?: number;
}): Promise<{ removido: boolean; id_saida: number; codigo: string }> {
  const { data } = await client.post<{ removido: boolean; id_saida: number; codigo: string }>(
    "/leituras/remover-por-codigo",
    {
      codigo: params.codigo,
      fluxo: "saida",
      ...(params.motoboyId != null ? { motoboy_id: params.motoboyId } : {}),
    }
  );
  return data;
}

export async function postNovaTentativa(idSaida: number): Promise<{ tentativa: number }> {
  const { data } = await client.post<{ ok: boolean; id_saida: number; tentativa: number }>(
    `/mobile/entrega/${idSaida}/nova-tentativa`
  );
  return { tentativa: data.tentativa };
}

export interface ComprovanteWatermarkResponse {
  tem_comprovante: boolean;
  image_count?: number;
  image_url?: string | null;
}

export async function getComprovanteWatermark(idSaida: number): Promise<ComprovanteWatermarkResponse> {
  const { data } = await client.get<ComprovanteWatermarkResponse>(`/upload/saida/${idSaida}/comprovante-watermark`);
  return data;
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET[a >>> 2];
    out += BASE64_ALPHABET[((a & 3) << 4) | (b >>> 4)];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[((b & 15) << 2) | (c >>> 6)] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[c & 63] : "=";
  }
  return out;
}

async function fetchComprovanteImageDataUriAtIndex(idSaida: number, index: number): Promise<string | null> {
  try {
    const { data } = await client.get<ArrayBuffer>(`/upload/saida/${idSaida}/comprovante-watermark/image`, {
      responseType: "arraybuffer",
      params: { index },
    });
    return `data:image/jpeg;base64,${arrayBufferToBase64(data)}`;
  } catch {
    return null;
  }
}

/** Baixa todos os JPEGs com watermark via axios (auth) e retorna data URIs para <Image>. */
export async function fetchComprovanteImagesDataUris(idSaida: number): Promise<string[]> {
  const meta = await getComprovanteWatermark(idSaida);
  if (!meta?.tem_comprovante) return [];
  const count = Math.max(1, meta.image_count ?? 1);
  const results = await Promise.all(
    Array.from({ length: count }, (_, index) => fetchComprovanteImageDataUriAtIndex(idSaida, index))
  );
  return results.filter((uri): uri is string => !!uri);
}

/** Baixa só os índices pedidos (ex.: fotos do último evento). */
export async function fetchComprovanteImagesDataUrisAtIndexes(
  idSaida: number,
  indexes: number[]
): Promise<string[]> {
  const unique = [...new Set(indexes.map((i) => Number(i)).filter((i) => i >= 0))].sort(
    (a, b) => a - b
  );
  if (unique.length === 0) return [];
  const results = await Promise.all(
    unique.map((index) => fetchComprovanteImageDataUriAtIndex(idSaida, index))
  );
  return results.filter((uri): uri is string => !!uri);
}

/** Baixa o JPEG com watermark via axios (auth) e retorna data URI para <Image>. */
export async function fetchComprovanteImageDataUri(idSaida: number): Promise<string | null> {
  const images = await fetchComprovanteImagesDataUris(idSaida);
  return images[0] ?? null;
}

export type ComprovanteExportResult = {
  buffer: ArrayBuffer;
  codigo?: string;
  status?: string;
  dataHora?: string;
  recebedor?: string;
  entregador?: string;
  caption: string;
};

/** Exporta JPEG com cartão + até 3 fotos do mesmo evento (WhatsApp/share). */
export async function exportComprovante(
  idSaida: number,
  index = 0
): Promise<ComprovanteExportResult> {
  const response = await client.post<ArrayBuffer>(
    `/upload/saida/${idSaida}/comprovante-export`,
    { index },
    { responseType: "arraybuffer" }
  );
  const headers = response.headers || {};
  const getHeader = (name: string): string => {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase());
    const raw = key ? headers[key] : undefined;
    return typeof raw === "string" ? raw.trim() : "";
  };
  const codigo = getHeader("x-comprovante-codigo");
  const status = getHeader("x-comprovante-status");
  const dataHora = getHeader("x-comprovante-data");
  const recebedor = getHeader("x-comprovante-recebedor");
  const entregador = getHeader("x-comprovante-entregador");
  const labelEntregador =
    String(status || "").toLowerCase() === "entregue" ? "Entregue por" : "Motoboy";
  const captionParts = [
    status ? `Comprovante — ${status}` : "Comprovante de entrega",
    codigo ? `Código: ${codigo}` : null,
    dataHora ? `Data/hora: ${dataHora}` : null,
    recebedor ? `Recebido por: ${recebedor}` : null,
    entregador ? `${labelEntregador}: ${entregador}` : null,
  ].filter(Boolean) as string[];
  return {
    buffer: response.data,
    codigo: codigo || undefined,
    status: status || undefined,
    dataHora: dataHora || undefined,
    recebedor: recebedor || undefined,
    entregador: entregador || undefined,
    caption: captionParts.join("\n"),
  };
}

// --- Otimização e rotas ativas persistidas ---

export type RotasOtimizarModo =
  | "osrm_trip"
  | "osrm"
  | "google"
  | "nearest_fallback"
  | "priority_soft"
  | "local_fallback";

export type RouteGeometryStatus = "valid" | "stale" | "missing" | "failed";

export type RoutePolylineCoord = { latitude: number; longitude: number };

export interface RotasOtimizarResponse {
  ordem: number[];
  modo: RotasOtimizarModo | string;
  sem_coordenadas: number[];
  distancia_total_m?: number | null;
  duracao_total_s?: number | null;
  optimization_mode?: string | null;
  geometry_provider?: "google" | "osrm" | string | null;
  geometry_status?: RouteGeometryStatus | string | null;
  route_revision?: number | null;
  polyline_encoded?: string | null;
  polyline_coords?: RoutePolylineCoord[] | null;
  rota_id?: string | null;
}

export type RotasOtimizarPriority =
  | { type: "service"; value: string }
  | { type: "delivery"; id_saida: number };

export async function postRotasOtimizar(
  deliveryIds: number[],
  start?: { latitude: number; longitude: number },
  priority?: RotasOtimizarPriority,
  end?: { latitude: number; longitude: number },
  idempotencyKey?: string
): Promise<RotasOtimizarResponse> {
  const body: {
    delivery_ids: number[];
    start?: { latitude: number; longitude: number };
    end?: { latitude: number; longitude: number };
    priority?: RotasOtimizarPriority;
  } = {
    delivery_ids: deliveryIds,
  };
  if (start) body.start = start;
  if (end) body.end = end;
  if (priority) body.priority = priority;
  const headers: Record<string, string> = {};
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const tentativa = `otimizar:${[...deliveryIds].sort((a, b) => a - b).join(",")}`;
  const chave = chaveDaTentativa(tentativa);
  const data = await retomarAposConfirmacao(chave, async () => {
    const { data: resposta } = await client.post<RotasOtimizarResponse>(
      "/mobile/rotas/otimizar",
      body,
      {
        timeout: ROUTE_OPTIMIZE_TIMEOUT_MS,
        headers,
      }
    );
    return resposta;
  });
  encerrarTentativa(tentativa);
  return data;
}

export type MotoboyHomeAddress = {
  rua: string;
  numero: string;
  complemento: string;
  bairro: string;
  cidade: string;
  estado: string;
  cep: string;
};

export function formatMotoboyHomeAddress(addr: MotoboyHomeAddress): string {
  const line1 = [addr.rua, addr.numero].filter(Boolean).join(", ");
  const line2 = [addr.bairro, [addr.cidade, addr.estado].filter(Boolean).join("/")].filter(Boolean).join(" — ");
  const cep = addr.cep ? `CEP ${addr.cep}` : "";
  return [line1, line2, cep].filter(Boolean).join("\n");
}

export function isMotoboyHomeAddressComplete(addr: Partial<MotoboyHomeAddress> | null | undefined): boolean {
  if (!addr) return false;
  const rua = (addr.rua ?? "").trim();
  const numero = (addr.numero ?? "").trim();
  const bairro = (addr.bairro ?? "").trim();
  const cidade = (addr.cidade ?? "").trim();
  const estado = (addr.estado ?? "").trim();
  const cep = (addr.cep ?? "").replace(/\D/g, "");
  return (
    rua.length > 0 &&
    numero.length > 0 &&
    bairro.length > 0 &&
    cidade.length > 0 &&
    estado.length > 0 &&
    cep.length === 8
  );
}

/** Endereço residencial do motoboy logado (cadastro). */
export async function fetchMotoboyHomeAddress(): Promise<MotoboyHomeAddress | null> {
  const { data } = await client.get<{
    motoboy?: Partial<MotoboyHomeAddress> | null;
    rua?: string | null;
    numero?: string | null;
    complemento?: string | null;
    bairro?: string | null;
    cidade?: string | null;
    estado?: string | null;
    cep?: string | null;
  }>("/users/me");
  const src = data.motoboy ?? data;
  const addr: MotoboyHomeAddress = {
    rua: (src.rua ?? "").trim(),
    numero: (src.numero ?? "").trim(),
    complemento: (src.complemento ?? "").trim(),
    bairro: (src.bairro ?? "").trim(),
    cidade: (src.cidade ?? "").trim(),
    estado: (src.estado ?? "").trim(),
    cep: (src.cep ?? "").replace(/\D/g, ""),
  };
  if (!isMotoboyHomeAddressComplete(addr)) return null;
  return addr;
}

export interface RotasAtivaResponse {
  status?: "sem_rota" | "rota_pronta" | "em_entrega";
  rota_id?: string | null;
  ordem: number[];
  parada_atual: number;
  data?: string;
  sub_base?: string;
  entregador_id?: number;
  sequencia_preservada?: boolean;
  started_at?: string | null;
  updated_at?: string | null;
  pending_sync?: boolean;
  optimization_mode?: string | null;
  geometry_provider?: string | null;
  geometry_status?: RouteGeometryStatus | string | null;
  route_revision?: number | null;
  polyline_encoded?: string | null;
  polyline_coords?: RoutePolylineCoord[] | null;
  distancia_total_m?: number | null;
  duracao_total_s?: number | null;
  transferencias_pendentes?: TransferenciaPendenteResumo[];
}

export async function postRotasIniciar(ordem: number[]): Promise<{ rota_id: string }> {
  const { data } = await client.post<{ rota_id: string }>("/mobile/rotas/iniciar", { ordem });
  return data;
}

export async function getRotasAtiva(dataHoje?: string): Promise<RotasAtivaResponse | null> {
  const params: Record<string, string | number> = { _: Date.now() };
  if (dataHoje) params.data = dataHoje;
  const { data } = await client.get<RotasAtivaResponse>("/mobile/rotas/ativa", { params });
  if (!data) return null;
  if (data.status === "sem_rota" || !data.rota_id) {
    return { ...data, status: data.status || "sem_rota", ordem: data.ordem || [], parada_atual: data.parada_atual ?? 0 };
  }
  return data;
}

export async function postRotasGeometryRefresh(rotaId: string): Promise<{
  ok: boolean;
  discarded?: boolean;
  route_revision: number;
  geometry_status: string;
  geometry_provider?: string | null;
  polyline_encoded?: string | null;
  polyline_coords?: RoutePolylineCoord[] | null;
  distancia_total_m?: number | null;
  duracao_total_s?: number | null;
  message?: string | null;
}> {
  const { data } = await client.post(`/mobile/rotas/${rotaId}/geometry/refresh`);
  return data;
}

export async function postRotasCancelar(rotaId: string): Promise<void> {
  await client.post(`/mobile/rotas/${rotaId}/cancelar`);
}

export async function postRotasAvancar(rotaId: string): Promise<{ parada_atual: number }> {
  const { data } = await client.post<{ parada_atual: number }>(`/mobile/rotas/${rotaId}/avancar`);
  return data;
}

export async function postRotasFinalizar(rotaId: string): Promise<void> {
  await client.post(`/mobile/rotas/${rotaId}/finalizar`);
}

export async function getRotaResumo(rotaId: string | number): Promise<RotasResumo> {
  const { data } = await client.get<RotasResumo>(`/mobile/rotas/${rotaId}/resumo`);
  return data;
}

export interface RotasOrdemResponse {
  ordem: number[];
  parada_atual: number;
}

export async function putRotasOrdem(
  rotaId: string,
  ordem: number[]
): Promise<RotasOrdemResponse> {
  const { data } = await client.put<RotasOrdemResponse>(`/mobile/rotas/${rotaId}/ordem`, { ordem });
  return data;
}

export type RotaCargaEvento = {
  id: number;
  id_saida?: number | null;
  codigo?: string | null;
  sentido: "entrou" | "saiu" | string;
  peer_nome?: string | null;
  ator_nome?: string | null;
  criado_em?: string | null;
};

export type RotaCargaEventosResponse = {
  data_ref: string;
  itens: RotaCargaEvento[];
};

/** Pedidos que entraram ou saíram da carga após o início da entrega (dia operacional). */
export async function getRotaCargaEventos(dataRef?: string): Promise<RotaCargaEventosResponse> {
  const params: Record<string, string | number> = { limit: 100 };
  if (dataRef) params.data = dataRef;
  const { data } = await client.get<RotaCargaEventosResponse>("/mobile/rota-carga-eventos", {
    params,
  });
  return {
    data_ref: data?.data_ref || dataRef || "",
    itens: Array.isArray(data?.itens) ? data.itens : [],
  };
}

export type EnsureMotoboyOperacionalResponse = {
  ok?: boolean;
  motoboy_id: number;
  motoboy_operacional_id?: number;
  created?: boolean;
  sub_base?: string;
};

/** Garante motoboy operacional do staff (entrega/ocorrência na rua). */
export async function ensureStaffMotoboyOperacional(): Promise<EnsureMotoboyOperacionalResponse> {
  const { data } = await client.post<EnsureMotoboyOperacionalResponse>(
    "/mobile/staff/motoboy-operacional/ensure"
  );
  return data;
}
