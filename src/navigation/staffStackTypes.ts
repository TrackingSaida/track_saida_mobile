import type {
  MotoboyEntregasTabParams,
  MotoboyRootStackParamList,
} from "./motoboyStackTypes";

export type ConferenciaSaidaParams =
  | {
      initialAba?: "pendente" | "reconferir" | "conferida";
      motoboyId?: number;
      dataRef?: string;
    }
  | undefined;

export type AcompanharMotoboyDiaParams = {
  motoboyId: number;
  motoboyNome: string;
  data: string;
  pedidos?: number;
  entregues?: number;
  emRota?: number;
  ocorrencias?: number;
  sla?: number | null;
  rotaStatus?: string | null;
  cepPredominante?: string | null;
  ultimaEntrega?: string | null;
  entreguesD0?: number;
  entreguesD1?: number;
  pctD0?: number | null;
  pctD1?: number | null;
  estadoD1?: string | null;
  sumShopee?: number;
  sumMercado?: number;
  sumAvulso?: number;
};

export type AcompanharRegiaoDiaParams = {
  regiao: string;
  data: string;
  pedidos: number;
  entregues: number;
  emRota: number;
  ocorrencias: number;
  responsaveis: Array<{ motoboy_id: number; motoboy_nome: string; pedidos: number }>;
};

export type InicioStackParamList = {
  StaffInicio: undefined;
  EntregasList: MotoboyEntregasTabParams;
  PedidosRecusados: undefined;
  DevolverPacotes: undefined;
  ConsultaCodigos:
    | {
        status?: string;
        de?: string;
        ate?: string;
        /** Nome do entregador (filtro GET /saidas/listar?entregador=). */
        motoboyNome?: string;
        /** Serviço (Shopee / Mercado Livre / Avulso → GET /saidas/listar?servico=). */
        servico?: string;
        /** Força reaplicar o mesmo filtro (atalho repetido). */
        filtroTs?: number;
        /** Códigos da sessão de leitura (lista fechada). */
        codigos?: string[];
        /** Itens ricos da sessão (serviço + motivo do erro). */
        itensSessao?: Array<{
          codigo: string;
          servico?: string | null;
          motivo?: string | null;
        }>;
        /** Rótulo operacional, ex.: "Não coletados desta leitura". */
        origemSessao?: string;
        /** Abre o detalhe do pedido ao montar (fila de recusados). */
        abrirIdSaida?: number;
      }
    | undefined;
};

/** Rotas compartilhadas do fluxo de coletas (Home motoboy + Operação staff). */
export type ColetasFluxoParamList = {
  LeituraColetas:
    | {
        baseId?: number;
        baseNome?: string;
        /** YYYY-MM-DD; omitido = dia atual. Retroativo: admin/operador. */
        dataOperacao?: string;
        /** Totais após remoção na lista de leituras. */
        totaisRefresh?: {
          total: number;
          shopee: number;
          mercado_livre: number;
          avulso: number;
          servicoRemovido?: string;
          codigoRemovido?: string;
        };
      }
    | undefined;
  LeiturasColeta: {
    baseId: number;
    baseNome: string;
    dataOperacao?: string;
  };
  ConsultarColetas: undefined;
};

export type OperacaoStackParamList = {
  StaffOperacao: undefined;
  EntregasList: MotoboyEntregasTabParams;
  LeituraSaidas: { resumeAvulso?: boolean } | undefined;
  LeituraEntradas: undefined;
  LeiturasEntrada: undefined;
  LeiturasSaida: undefined;
  ConferenciaSaida: ConferenciaSaidaParams;
  SaidasPorMotoboy: undefined;
} & ColetasFluxoParamList;

export type GestaoStackParamList = {
  StaffGestao: undefined;
  IndicadoresOperacao: undefined;
  AcompanharOperacao: undefined;
  AcompanharMotoboyDia: AcompanharMotoboyDiaParams;
  AcompanharRegiaoDia: AcompanharRegiaoDiaParams;
};

/** União das rotas staff (telas internas que ainda tipam neste contrato). */
export type StaffStackParamList = InicioStackParamList &
  OperacaoStackParamList &
  GestaoStackParamList;

/** Fluxo de carga/entrega do staff (mesmas telas profundas do motoboy). */
export type StaffEntregaFlowScreens = Pick<
  MotoboyRootStackParamList,
  | "PrepareDeliveries"
  | "RouteBuilder"
  | "DeliverScan"
  | "RotasHistorico"
  | "RotaCargaHistorico"
>;

export type StaffRootStackParamList = {
  StaffTabs:
    | {
        screen?: "Inicio" | "Operacao" | "Gestao" | "Mais";
        params?: { screen?: string; params?: object };
      }
    | undefined;
  Scan: MotoboyRootStackParamList["Scan"];
  EntregaDetail: MotoboyRootStackParamList["EntregaDetail"];
} & StaffEntregaFlowScreens;
