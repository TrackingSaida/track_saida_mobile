import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Alert,
  Modal,
  Dimensions,
  Platform,
  Pressable,
  KeyboardAvoidingView,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { CameraView, useCameraPermissions } from "expo-camera";
import type { BarcodeScanningResult } from "expo-camera";
import type { AxiosError } from "axios";
import { Ionicons } from "@expo/vector-icons";
import { useThemeColors } from "../../../theme/colors";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import { useAuthStore } from "../../../store/authStore";
import { usePhotoCaptureStore } from "../../../store/photoCaptureStore";
import type { OperacaoStackParamList } from "../../../navigation/staffStackTypes";
import { playSound } from "../../../utils/sound";
import * as Haptics from "expo-haptics";
import { formatApiError } from "../../../utils/formatApiError";
import {
  effectiveConferenciaSaida,
  effectiveConfirmacaoSaidaSessoes,
  effectivePodeDigitarCodigoManual,
  effectivePodeCriarAvulsoSaida,
  effectivePodeLerSaida,
  effectiveAvulsoExigeFoto,
  effectiveAvulsoPermitirFotos,
  isStaffOperacaoRole,
  ownerExigeSelecaoAvulso,
} from "../../../utils/role";
import {
  lerSaidaAdmin,
  lancarAvulso,
  listMotoboysOperacao,
  listBasesQueEntregam,
  updateSaidaAdmin,
  confirmarNovaSaidaMesmoEntregadorAdmin,
  type MotoboyItem,
  type BaseQueEntregaItem,
  type AvulsoPendenteItem,
} from "../saidasApi";
import { trabalhaComBases } from "../../../utils/ownerLabels";
import {
  confirmarLeituraStaff,
  getConferenciaDetalhe,
  recuperarSessaoAbertaStaff,
  type ConfirmarLeituraResult,
} from "../conferenciaApi";
import { classifyCodigoParaOperacao, inferServicoSaida, isMlQrCompleto } from "../parseCodigoQr";
import AvulsoLancamentoModal from "../components/AvulsoLancamentoModal";
import AvulsoSelecionarModal from "../components/AvulsoSelecionarModal";
import PhysicalScannerInput from "../components/PhysicalScannerInput";
import ServicoCanalBadge from "../components/ServicoCanalBadge";
import { prepareLeiturasSessaoLista } from "../leiturasSessaoListaStore";
import { normalizeSearchText } from "../../entregas/utils/matchAvulsoSearch";
import {
  staffSessionTemPendenciaConfirmacao,
  useStaffScanSessionStore,
} from "../../../store/staffScanSessionStore";

const FRAME_SIZE = Math.min(Dimensions.get("window").width, Dimensions.get("window").height) * 0.65;
const CORNER_LENGTH = 40;
const CORNER_THICKNESS = 5;
const CORNER_COLOR = "#00bfff";
const FEEDBACK_MS = 1100;

type SessaoServidorLeitura = {
  id: number | null;
  versao: number | null;
  total: number;
  status: string | null;
  saidaIds: number[];
  carregando: boolean;
  erro: string | null;
};

type ItemDiaRemovivel = {
  id_saida: number;
  codigo: string;
  servico?: string | null;
};

const SESSAO_SERVIDOR_VAZIA: SessaoServidorLeitura = {
  id: null,
  versao: null,
  total: 0,
  status: null,
  saidaIds: [],
  carregando: false,
  erro: null,
};

type TotaisDiaMotoboy = {
  total: number;
  shopee: number;
  ml: number;
  avulso: number;
  carregado: boolean;
};

const TOTAIS_DIA_VAZIO: TotaisDiaMotoboy = {
  total: 0,
  shopee: 0,
  ml: 0,
  avulso: 0,
  carregado: false,
};

function codigoErroAxios(err: unknown): string | null {
  const ax = err as AxiosError<{ detail?: { code?: string } | string; code?: string }>;
  const data = ax.response?.data;
  if (!data || typeof data !== "object") return null;
  const detail = data.detail;
  if (detail && typeof detail === "object" && typeof detail.code === "string") return detail.code;
  return typeof data.code === "string" ? data.code : null;
}

function semRespostaDeRede(err: unknown): boolean {
  const ax = err as AxiosError;
  return ax.response == null;
}

type ConfirmadoMotoboyResumo = {
  qtdConfirmada: number;
  totalDia: number;
  shopee: number;
  ml: number;
  avulso: number;
};

/** Resumo da última sessão finalizada (mantém Sucesso/Troca/Última visíveis após Finalizar). */
type SessaoResumoSnapshot = {
  sucesso: number;
  troca: number;
  naoColetado: number;
  erros: number;
  ultima: LeituraSaidaItem | null;
  itens: LeituraSaidaItem[];
};

type StatusLeituraSaida = "sucesso" | "nao_coletado" | "erro" | "alterado" | "removido";

type FeedbackTipo = "sucesso" | "nao_coletado" | "alterado" | "erro" | "duplicado" | "info";

type DestinoLeituraTipo = "motoboy" | "base";

interface LeituraSaidaItem {
  codigo: string;
  /** Rótulo amigável (avulso); se ausente, a UI usa `codigo`. */
  codigoExibicao?: string | null;
  servico?: string | null;
  /** Motivo amigável (erros da sessão). */
  motivo?: string | null;
  entregador: string;
  /** Destino da leitura (motoboy ou base parceira). */
  motoboyId: number;
  destinoTipo?: DestinoLeituraTipo;
  status: StatusLeituraSaida;
  id_saida?: number;
}

function payloadDestinoSaida(
  tipo: DestinoLeituraTipo,
  id: number,
  nome: string
): { motoboy_id?: number; entregador?: string; repasse_base_id?: number } {
  if (tipo === "base") return { repasse_base_id: id };
  return { motoboy_id: id, entregador: nome };
}

function leituraDoDestinoAtual(
  item: Pick<LeituraSaidaItem, "motoboyId" | "destinoTipo">,
  destinoTipo: DestinoLeituraTipo,
  destinoId: number | null
): boolean {
  if (destinoId == null) return false;
  return item.motoboyId === destinoId && (item.destinoTipo || "motoboy") === destinoTipo;
}

function textoCodigoLeitura(item: Pick<LeituraSaidaItem, "codigo" | "codigoExibicao">): string {
  const exibicao = String(item.codigoExibicao || "").trim();
  return exibicao || item.codigo;
}

type ItemListaRemovivelHoje = {
  id_saida: number;
  codigo: string;
  servico?: string | null;
  statusLabel: string;
};

/** União por id_saida; fontes posteriores sobrescrevem (labels locais preferidos). */
function unirItensRemoviveisHoje(
  ...fontes: ItemListaRemovivelHoje[][]
): ItemListaRemovivelHoje[] {
  const mapa = new Map<number, ItemListaRemovivelHoje>();
  for (const fonte of fontes) {
    for (const item of fonte) {
      const id = Number(item.id_saida) || 0;
      if (id <= 0) continue;
      mapa.set(id, { ...item, id_saida: id });
    }
  }
  return Array.from(mapa.values());
}

interface FeedbackVisual {
  tipo: FeedbackTipo;
  mensagem: string;
  codigo?: string;
}

const SCAN_DEBOUNCE_MS = 1500;
const recentCodes = new Map<string, number>();
/** QR completo do ML já enviado para upgrade — evita loop com etiqueta parada na câmera. */
const qrUpgradeEnviado = new Set<string>();
const DUPLICATE_ALERT_THROTTLE_MS = 2800;
const duplicateAlertAt = new Map<string, number>();

function isRecentlyScanned(data: string): boolean {
  const key = String(data || "").trim();
  if (!key) return true;
  const ts = recentCodes.get(key) ?? 0;
  return Date.now() - ts < SCAN_DEBOUNCE_MS;
}

function markScanned(data: string): void {
  const key = String(data || "").trim();
  if (key) recentCodes.set(key, Date.now());
}

function shouldNotifyDuplicate(key: string): boolean {
  const k = String(key || "").trim();
  if (!k) return true;
  const now = Date.now();
  const last = duplicateAlertAt.get(k) ?? 0;
  if (now - last < DUPLICATE_ALERT_THROTTLE_MS) return false;
  duplicateAlertAt.set(k, now);
  return true;
}

const BARCODE_TYPES: import("expo-camera").BarcodeType[] = [
  "qr",
];

function ScanFrameOverlay({ wrapStyle }: { wrapStyle: ViewStyle }) {
  const cornerStyle = {
    position: "absolute" as const,
    width: CORNER_LENGTH,
    height: CORNER_LENGTH,
    borderColor: CORNER_COLOR,
    shadowColor: CORNER_COLOR,
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 4,
    elevation: 8,
  };
  return (
    <View style={[wrapStyle, { width: FRAME_SIZE, height: FRAME_SIZE }]} pointerEvents="none">
      <View
        style={[
          cornerStyle,
          { top: 0, left: 0, borderTopWidth: CORNER_THICKNESS, borderLeftWidth: CORNER_THICKNESS },
        ]}
      />
      <View
        style={[
          cornerStyle,
          { top: 0, right: 0, borderTopWidth: CORNER_THICKNESS, borderRightWidth: CORNER_THICKNESS },
        ]}
      />
      <View
        style={[
          cornerStyle,
          { bottom: 0, left: 0, borderBottomWidth: CORNER_THICKNESS, borderLeftWidth: CORNER_THICKNESS },
        ]}
      />
      <View
        style={[
          cornerStyle,
          { bottom: 0, right: 0, borderBottomWidth: CORNER_THICKNESS, borderRightWidth: CORNER_THICKNESS },
        ]}
      />
    </View>
  );
}

interface ConflitoTrocaEntregador {
  codigo: string;
  idSaida: number;
  entregadorAtual: string;
  usuarioRegistro: string;
  novoEntregador: string;
  motoboyId: number;
  destinoTipo?: DestinoLeituraTipo;
  servico?: string | null;
}

interface ConflitoLeituraDiaAnterior {
  codigo: string;
  idSaida: number;
  dataAnterior: string;
  motoboyNome: string;
  novoEntregador: string;
  motoboyId: number;
  destinoTipo?: DestinoLeituraTipo;
}

function uniqueCodigosLeitura(items: LeituraSaidaItem[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const code = String(item.codigo || "").trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push(code);
  }
  return out;
}

function labelConsultaSessao(status: StatusLeituraSaida): string {
  switch (status) {
    case "nao_coletado":
      return "Não coletados desta leitura";
    case "alterado":
      return "Trocas desta leitura";
    case "erro":
      return "Erros desta leitura";
    default:
      return "Confirmados desta leitura";
  }
}

function labelResumoStatus(status: StatusLeituraSaida): string {
  switch (status) {
    case "sucesso":
      return "Registrado com sucesso";
    case "nao_coletado":
      return "Código não coletado";
    case "alterado":
      return "Entregador alterado";
    case "removido":
      return "Leitura removida";
    case "erro":
      return "Erro ao registrar";
    default:
      return "—";
  }
}

function coresFeedback(tipo: FeedbackTipo): { bg: string; border: string; fg: string } {
  switch (tipo) {
    case "sucesso":
      return { bg: "rgba(25,135,84,0.2)", border: "rgba(25,135,84,0.55)", fg: "#b8f5d0" };
    case "nao_coletado":
    case "duplicado":
      return { bg: "rgba(255,193,7,0.22)", border: "rgba(255,193,7,0.55)", fg: "#fff3cd" };
    case "alterado":
      return { bg: "rgba(13,110,253,0.25)", border: "rgba(13,110,253,0.55)", fg: "#cfe2ff" };
    case "erro":
      return { bg: "rgba(220,53,69,0.25)", border: "rgba(220,53,69,0.55)", fg: "#f8d7da" };
    default:
      return { bg: "rgba(255,255,255,0.12)", border: "rgba(255,255,255,0.35)", fg: "#fff" };
  }
}

function coresBadgeServicoLabel(servico: string): { bg: string; fg: string } {
  const s = servico.trim().toLowerCase();
  if (s.includes("shopee")) return { bg: "rgba(238,77,45,0.15)", fg: "#ee4d2d" };
  if (s.includes("mercado") || s.includes("livre") || s === "ml" || s.includes("flex")) {
    return { bg: "rgba(255,230,0,0.35)", fg: "#2d3277" };
  }
  if (!s || s === "—") return { bg: "rgba(108,117,125,0.15)", fg: "#6c757d" };
  return { bg: "rgba(13,110,253,0.12)", fg: "#0d6efd" };
}

/** Buckets alinhados ao scan do motoboy / conferência (Shopee | ML | Avulso). */
function classifyServicoBucket(serv?: string | null): "Shopee" | "ML" | "Avulso" {
  const s = (serv || "").trim().toLowerCase();
  if (s.includes("shopee")) return "Shopee";
  if (s.includes("mercado") || s.includes("livre") || s === "ml" || s.includes("flex")) return "ML";
  return "Avulso";
}

function dataRefHojeLocal(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function coresFeedbackMain(tipo: FeedbackTipo, colors: ReturnType<typeof useThemeColors>) {
  switch (tipo) {
    case "sucesso":
      return { bg: "rgba(25,135,84,0.12)", border: "rgba(25,135,84,0.35)", fg: "#198754" };
    case "nao_coletado":
    case "duplicado":
      return { bg: "rgba(255,193,7,0.15)", border: "rgba(200,150,0,0.4)", fg: "#856404" };
    case "alterado":
      return { bg: "rgba(13,110,253,0.12)", border: "rgba(13,110,253,0.35)", fg: "#0d6efd" };
    case "erro":
      return { bg: "rgba(220,53,69,0.12)", border: "rgba(220,53,69,0.35)", fg: "#dc3545" };
    default:
      return { bg: colors.primarySoft, border: colors.inputBorder, fg: colors.text };
  }
}

export default function LeituraSaidasScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<OperacaoStackParamList>>();
  const route = useRoute<RouteProp<OperacaoStackParamList, "LeituraSaidas">>();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const currentUser = useAuthStore((s) => s.currentUser);
  const photoCaptureActive = usePhotoCaptureStore((s) => s.hardwareBusy);
  const [permission, requestPermission] = useCameraPermissions();
  const [motoboys, setMotoboys] = useState<MotoboyItem[]>([]);
  const [basesQueEntregam, setBasesQueEntregam] = useState<BaseQueEntregaItem[]>([]);
  const [destinoTipo, setDestinoTipo] = useState<DestinoLeituraTipo>("motoboy");
  const [motoboyId, setMotoboyId] = useState<number | null>(null);
  const [motoboyNome, setMotoboyNome] = useState("");
  const destinoEhBase = destinoTipo === "base" && motoboyId != null;
  const motoboySessaoId = destinoEhBase ? null : motoboyId;
  const [sessaoServidor, setSessaoServidor] = useState<SessaoServidorLeitura>(SESSAO_SERVIDOR_VAZIA);
  const [totaisDiaMotoboy, setTotaisDiaMotoboy] = useState<TotaisDiaMotoboy>(TOTAIS_DIA_VAZIO);
  const [codigoInput, setCodigoInput] = useState("");
  const [leituras, setLeituras] = useState<LeituraSaidaItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [confirmandoLeitura, setConfirmandoLeitura] = useState(false);
  const [cameraAtiva, setCameraAtiva] = useState(false);
  const [carregandoMotoboys, setCarregandoMotoboys] = useState(false);
  const [conflito, setConflito] = useState<ConflitoTrocaEntregador | null>(null);
  const [conflitoDiaAnterior, setConflitoDiaAnterior] = useState<ConflitoLeituraDiaAnterior | null>(null);
  const [confirmandoTroca, setConfirmandoTroca] = useState(false);
  const [confirmandoDiaAnterior, setConfirmandoDiaAnterior] = useState(false);
  const [modalSelecaoMotoboyVisible, setModalSelecaoMotoboyVisible] = useState(false);
  const [buscaDestino, setBuscaDestino] = useState("");
  const [gruposDestinoExpandidos, setGruposDestinoExpandidos] = useState({
    motoboys: true,
    bases: true,
  });
  const termoBuscaDestino = normalizeSearchText(buscaDestino);
  const buscandoDestino = termoBuscaDestino.length > 0;
  const motoboysFiltrados = useMemo(
    () =>
      motoboys.filter(
        (m) => !termoBuscaDestino || normalizeSearchText(m.nome).includes(termoBuscaDestino)
      ),
    [motoboys, termoBuscaDestino]
  );
  const basesFiltradas = useMemo(
    () =>
      basesQueEntregam.filter(
        (b) => !termoBuscaDestino || normalizeSearchText(b.base).includes(termoBuscaDestino)
      ),
    [basesQueEntregam, termoBuscaDestino]
  );
  const motoboysGrupoAberto = buscandoDestino
    ? motoboysFiltrados.length > 0
    : gruposDestinoExpandidos.motoboys;
  const basesGrupoAberto = buscandoDestino
    ? basesFiltradas.length > 0
    : gruposDestinoExpandidos.bases;
  const nenhumDestinoEncontrado =
    buscandoDestino && motoboysFiltrados.length === 0 && basesFiltradas.length === 0;

  const fecharSeletorDestino = useCallback(() => {
    setBuscaDestino("");
    setModalSelecaoMotoboyVisible(false);
  }, []);
  const [modoManual, setModoManual] = useState(false);
  const [modoLeitorFisico, setModoLeitorFisico] = useState(false);
  const [avulsoModalVisible, setAvulsoModalVisible] = useState(false);
  const [avulsoSelecionarVisible, setAvulsoSelecionarVisible] = useState(false);
  const holdScannerCamera = avulsoModalVisible || avulsoSelecionarVisible || photoCaptureActive;
  const [opcoesCameraAbertas, setOpcoesCameraAbertas] = useState(false);
  const [feedbackVisual, setFeedbackVisual] = useState<FeedbackVisual | null>(null);
  const recuperarSessaoAposRemocaoRef = useRef<(id: number) => void>(() => undefined);
  const cameraPausadaPorLeituras = useRef(false);
  /** Resumo confirmado do dia por motoboy (persiste ao trocar e voltar). */
  const [confirmadoPorMotoboy, setConfirmadoPorMotoboy] = useState<
    Record<number, ConfirmadoMotoboyResumo>
  >({});
  const [carregandoConfirmado, setCarregandoConfirmado] = useState(false);
  /** Após Finalizar: mantém Sucesso/Troca/Última até a próxima leitura. */
  const [sessaoFinalizadaSnap, setSessaoFinalizadaSnap] = useState<SessaoResumoSnapshot | null>(
    null
  );
  /** Pacotes do dia vindos da API (mesmo quando não há sessão ABERTA). */
  const [itensDiaRemoviveis, setItensDiaRemoviveis] = useState<ItemDiaRemovivel[]>([]);

  const scanLocked = useRef(false);
  const suppressAutoCameraRef = useRef(false);
  const feedbackClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!route.params?.resumeAvulso) return;
    if (ownerExigeSelecaoAvulso(useAuthStore.getState().currentUser)) {
      setAvulsoSelecionarVisible(true);
    } else {
      setAvulsoModalVisible(true);
    }
    navigation.setParams({ resumeAvulso: undefined } as never);
  }, [route.params?.resumeAvulso, navigation]);

  const pushFeedback = useCallback((tipo: FeedbackTipo, mensagem: string, codigo?: string) => {
    if (feedbackClearRef.current) {
      clearTimeout(feedbackClearRef.current);
      feedbackClearRef.current = null;
    }
    setFeedbackVisual({ tipo, mensagem, codigo });
    feedbackClearRef.current = setTimeout(() => {
      setFeedbackVisual(null);
      feedbackClearRef.current = null;
    }, FEEDBACK_MS);
  }, []);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { padding: 20, paddingBottom: 48 },
        feedbackStrip: {
          borderRadius: 12,
          borderWidth: 1,
          paddingVertical: 10,
          paddingHorizontal: 12,
          marginBottom: 14,
        },
        feedbackTitulo: { fontSize: 14, fontWeight: "700" },
        feedbackCodigo: { fontSize: 13, fontWeight: "600", marginTop: 4 },
        motoboyBlock: {
          borderRadius: 14,
          padding: 16,
          backgroundColor: colors.backgroundCard,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          marginBottom: 16,
        },
        motoboyBadge: {
          alignSelf: "flex-start",
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: colors.primarySoft,
          marginBottom: 10,
        },
        motoboyBadgeText: { fontSize: 11, fontWeight: "700", color: colors.primary, textTransform: "uppercase" },
        motoboyLabel: { fontSize: 12, color: colors.textSecondary, marginBottom: 6, fontWeight: "600" },
        motoboyNome: { fontSize: 22, fontWeight: "800", color: colors.text, marginBottom: 12 },
        motoboyCta: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: 12,
          backgroundColor: colors.primarySoft,
          borderWidth: 1,
          borderColor: colors.primary,
        },
        motoboyCtaText: { fontSize: 15, fontWeight: "600", color: colors.primary, flex: 1 },
        bloqueioText: {
          fontSize: 14,
          color: colors.textSecondary,
          marginTop: 10,
          lineHeight: 20,
        },
        resumoCard: {
          borderRadius: 14,
          padding: 18,
          backgroundColor: colors.backgroundCard,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          marginBottom: 16,
        },
        sessaoTitulo: {
          fontSize: 13,
          fontWeight: "700",
          color: colors.textSecondary,
          textTransform: "uppercase",
          letterSpacing: 0.4,
          marginBottom: 12,
        },
        totalGigante: {
          fontSize: 44,
          fontWeight: "800",
          color: colors.text,
          textAlign: "center",
          marginBottom: 4,
        },
        totalLegenda: {
          fontSize: 13,
          color: colors.textSecondary,
          textAlign: "center",
          marginBottom: 16,
        },
        contadoresRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "space-between" },
        contadorItem: {
          flex: 1,
          minWidth: "45%",
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 10,
          borderRadius: 12,
          backgroundColor: colors.inputBackground,
        },
        contadorChip: {
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 999,
          backgroundColor: colors.inputBackground,
        },
        contadorChipText: { fontSize: 12, color: colors.textSecondary, fontWeight: "600" },
        contadorItemText: { fontSize: 13, color: colors.text, fontWeight: "600", flex: 1 },
        contadorItemClicavel: { borderWidth: 1, borderColor: colors.inputBorder },
        servicoBadgesRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          marginTop: 12,
          justifyContent: "center",
        },
        servicoBadge: {
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 999,
        },
        servicoBadgeText: { fontSize: 12, fontWeight: "700" },
        ultimaCard: {
          marginTop: 4,
          padding: 14,
          borderRadius: 12,
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
        },
        ultimaTitulo: { fontSize: 12, color: colors.textSecondary, marginBottom: 6 },
        ultimaCodigo: { fontSize: 17, fontWeight: "700", color: colors.text },
        ultimaStatus: { fontSize: 14, color: colors.textSecondary, marginTop: 6 },
        vazioText: { fontSize: 14, color: colors.textSecondary, textAlign: "center", paddingVertical: 8 },
        input: {
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 12,
          paddingHorizontal: 14,
          paddingVertical: 12,
          fontSize: 16,
          color: colors.text,
          marginBottom: 10,
        },
        btnPrimary: {
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
        },
        btnSecondary: {
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 12,
          backgroundColor: colors.backgroundCard,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
          borderColor: colors.inputBorder,
        },
        btnOutline: {
          paddingVertical: 14,
          paddingHorizontal: 16,
          borderRadius: 12,
          borderWidth: 1.5,
          borderColor: colors.primary,
          backgroundColor: "transparent",
          alignItems: "center",
          justifyContent: "center",
        },
        btnTextPrimary: { color: colors.primaryContrast, fontSize: 15, fontWeight: "600" },
        btnTextSecondary: { color: colors.text, fontSize: 14, fontWeight: "500" },
        btnTextOutline: { color: colors.primary, fontSize: 15, fontWeight: "600" },
        cameraCta: {
          paddingVertical: 14,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 12,
        },
        cameraCtaText: { color: colors.primaryContrast, fontSize: 15, fontWeight: "700" },
        scanChoiceRow: { flexDirection: "row", gap: 10, marginBottom: 12 },
        scanChoice: {
          flex: 1,
          minHeight: 78,
          paddingVertical: 12,
          paddingHorizontal: 10,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        scanChoiceOutline: {
          backgroundColor: colors.backgroundCard,
          borderWidth: 1.5,
          borderColor: colors.primary,
        },
        scanChoiceOutlineText: { color: colors.primary, fontSize: 14, fontWeight: "700" },
        listaContainer: {
          marginTop: 8,
          borderRadius: 14,
          backgroundColor: colors.backgroundCard,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          maxHeight: 280,
          overflow: "hidden",
        },
        listaHeader: {
          flexDirection: "row",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        },
        listaHeaderText: { fontSize: 13, fontWeight: "700", color: colors.textSecondary },
        listaItem: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        },
        listaCodigo: { fontSize: 14, fontWeight: "700", color: colors.text, flexShrink: 1 },
        listaSubtitle: { fontSize: 11, color: colors.textSecondary, marginTop: 3 },
        statusBadge: {
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 999,
          marginLeft: 8,
        },
        statusText: { fontSize: 10, fontWeight: "700" },
        statusSucesso: { backgroundColor: "rgba(25,135,84,0.18)" },
        statusSucessoText: { color: "#198754" },
        statusAlterado: { backgroundColor: "rgba(13,110,253,0.18)" },
        statusAlteradoText: { color: "#0d6efd" },
        statusNaoColetado: { backgroundColor: "rgba(255,193,7,0.22)" },
        statusNaoColetadoText: { color: "#856404" },
        statusErro: { backgroundColor: "rgba(220,53,69,0.18)" },
        statusErroText: { color: "#dc3545" },
        badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
        badge: {
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 999,
          backgroundColor: colors.backgroundCard,
          borderWidth: 1,
          borderColor: colors.inputBorder,
        },
        badgeText: { fontSize: 12, color: colors.textSecondary },
        pickerOverlay: {
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.5)",
          justifyContent: "flex-end",
        },
        pickerSheet: {
          backgroundColor: colors.backgroundCard,
          borderTopLeftRadius: 18,
          borderTopRightRadius: 18,
          paddingHorizontal: 18,
          paddingTop: 12,
          paddingBottom: Platform.OS === "ios" ? 28 : 18,
          maxHeight: "88%",
        },
        pickerTitle: { fontSize: 17, fontWeight: "700", color: colors.text, marginBottom: 12 },
        pickerSearch: {
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 12,
          paddingHorizontal: 14,
          paddingVertical: 12,
          fontSize: 16,
          color: colors.text,
          marginBottom: 12,
        },
        pickerGroupToggle: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingVertical: 10,
          paddingHorizontal: 4,
          marginTop: 4,
          marginBottom: 4,
        },
        pickerGroupHeading: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flex: 1,
        },
        pickerGroupBadge: {
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 999,
          borderWidth: 1,
          backgroundColor: colors.primarySoft,
          borderColor: colors.primary,
        },
        pickerGroupBadgeText: {
          fontSize: 12,
          fontWeight: "800",
          color: colors.primary,
        },
        pickerGroupCount: {
          fontSize: 13,
          fontWeight: "700",
          color: colors.textSecondary,
          minWidth: 22,
          textAlign: "center",
        },
        pickerItem: {
          paddingVertical: 14,
          paddingHorizontal: 14,
          borderRadius: 12,
          marginBottom: 8,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.inputBackground,
        },
        pickerItemActive: {
          borderColor: colors.primary,
          backgroundColor: colors.primarySoft,
        },
        pickerItemText: { fontSize: 16, color: colors.text, fontWeight: "600" },
        pickerItemSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
        pickerClose: { alignSelf: "center", paddingVertical: 12 },
        pickerCloseText: { fontSize: 15, color: colors.primary, fontWeight: "600" },
        loadingOverlay: {
          ...StyleSheet.absoluteFillObject,
          backgroundColor: "rgba(0,0,0,0.35)",
          justifyContent: "center",
          alignItems: "center",
          zIndex: 20,
        },
        loadingText: { color: "#fff", marginTop: 8, fontSize: 15 },
        cameraModalOverlay: {
          flex: 1,
          backgroundColor: "#000",
        },
        cameraHeader: {
          position: "absolute",
          top: insets.top + 10,
          left: 14,
          right: 14,
          zIndex: 12,
        },
        cameraHeaderRow: {
          flexDirection: "row",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 12,
        },
        cameraBackText: { fontSize: 16, color: "#fff", fontWeight: "600" },
        cameraMeta: { flex: 1, alignItems: "flex-end" },
        cameraMetaLine: { fontSize: 13, color: "rgba(255,255,255,0.92)", fontWeight: "600", textAlign: "right" },
        cameraMetaMuted: { fontSize: 12, color: "rgba(255,255,255,0.75)", marginTop: 2, textAlign: "right" },
        cameraContadorRow: {
          flexDirection: "row",
          justifyContent: "center",
          alignItems: "center",
          gap: 6,
          marginBottom: 8,
        },
        cameraContadorBadge: {
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          borderRadius: 999,
          paddingVertical: 5,
          paddingHorizontal: 10,
        },
        cameraContadorNum: { fontSize: 13, fontWeight: "800", color: "#fff" },
        cameraContadorLabel: { fontSize: 11, fontWeight: "700", color: "rgba(255,255,255,0.92)" },
        badgeShopeeCam: { backgroundColor: "rgba(238,77,45,0.85)" },
        badgeMlCam: { backgroundColor: "rgba(255,230,0,0.9)" },
        badgeAvulsoCam: { backgroundColor: "rgba(13,110,253,0.85)" },
        badgeMlCamText: { color: "#1a1a2e" },
        cameraMaisOpcoesToggle: {
          paddingVertical: 8,
          alignItems: "center",
          flexDirection: "row",
          justifyContent: "center",
          gap: 4,
        },
        cameraMaisOpcoesText: {
          fontSize: 14,
          color: "rgba(255,255,255,0.88)",
          fontWeight: "600",
        },
        btnLeiturasRemoverCard: {
          marginTop: 14,
          paddingVertical: 14,
          paddingHorizontal: 16,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: "#0F766E",
          backgroundColor: "rgba(15,118,110,0.06)",
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        },
        btnLeiturasRemoverCardText: {
          fontSize: 15,
          fontWeight: "700",
          color: "#0F766E",
        },
        btnConfirmarLeitura: {
          marginTop: 14,
          paddingVertical: 14,
          paddingHorizontal: 16,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
        },
        btnConfirmarLeituraText: {
          color: colors.primaryContrast,
          fontSize: 16,
          fontWeight: "800",
        },
        cameraFooter: {
          position: "absolute",
          bottom: 0,
          left: 14,
          right: 14,
          zIndex: 12,
          paddingBottom: Math.max(20, insets.bottom + 6),
          gap: 8,
        },
        cameraFooterBox: {
          backgroundColor: "rgba(0,0,0,0.55)",
          borderRadius: 10,
          paddingVertical: 8,
          paddingHorizontal: 12,
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.15)",
          marginBottom: 4,
        },
        cameraFooterLabel: { fontSize: 10, color: "rgba(255,255,255,0.7)", marginBottom: 2 },
        cameraFooterCodigo: { fontSize: 14, fontWeight: "700", color: "#fff" },
        cameraFooterStatus: { fontSize: 12, color: "rgba(255,255,255,0.88)", marginTop: 2 },
        btnAvulsoFooter: {
          backgroundColor: colors.primary,
          paddingVertical: 14,
          borderRadius: 12,
          alignItems: "center",
        },
        btnAvulsoFooterText: { color: colors.primaryContrast, fontSize: 16, fontWeight: "600" },
        btnAvulsoGhost: {
          backgroundColor: "transparent",
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.45)",
          paddingVertical: 11,
          borderRadius: 12,
          alignItems: "center",
        },
        btnAvulsoGhostText: { color: "#fff", fontSize: 14, fontWeight: "600" },
        btnDisabled: { opacity: 0.7 },
        linkManualWhite: { paddingVertical: 8, alignItems: "center" },
        linkManualTextWhite: { fontSize: 14, color: "rgba(255,255,255,0.92)" },
        modoManualWrap: {
          flex: 1,
          backgroundColor: colors.background,
          paddingHorizontal: 20,
          paddingTop: insets.top + 12,
          paddingBottom: Math.max(24, insets.bottom + 12),
        },
        modoManualTitle: { fontSize: 22, fontWeight: "700", color: colors.text, marginTop: 8, marginBottom: 4 },
        modoManualSubtitle: { fontSize: 14, color: colors.textSecondary, marginBottom: 20 },
        linkManual: { marginTop: 20, alignItems: "center" },
        linkManualText: { fontSize: 15, color: colors.primary },
        cameraFeedbackAbs: {
          position: "absolute",
          top: insets.top + 72,
          left: 14,
          right: 14,
          zIndex: 15,
          borderRadius: 12,
          borderWidth: 1,
          padding: 12,
        },
        cameraSending: {
          position: "absolute",
          top: insets.top + 56,
          right: 14,
          zIndex: 14,
        },
        permissionText: {
          fontSize: 16,
          color: colors.text,
          textAlign: "center",
          marginBottom: 16,
        },
        modalOverlay: {
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.5)",
          justifyContent: "center",
          alignItems: "center",
          padding: 22,
        },
        modalCard: {
          width: "100%",
          borderRadius: 16,
          padding: 20,
          backgroundColor: colors.backgroundCard,
        },
        modalTitle: { fontSize: 18, fontWeight: "800", color: colors.text, marginBottom: 12 },
        modalCodigoBox: {
          alignSelf: "stretch",
          padding: 12,
          borderRadius: 12,
          backgroundColor: colors.inputBackground,
          marginBottom: 14,
        },
        modalCodigoLabel: { fontSize: 12, color: colors.textSecondary, marginBottom: 4 },
        modalCodigoValor: { fontSize: 20, fontWeight: "800", color: colors.text },
        modalRow: { marginBottom: 10 },
        modalRowLabel: { fontSize: 12, color: colors.textSecondary, marginBottom: 2 },
        modalRowValue: { fontSize: 15, fontWeight: "600", color: colors.text },
        modalHint: { fontSize: 14, color: colors.textSecondary, marginTop: 8, marginBottom: 18, lineHeight: 20 },
        modalActions: { flexDirection: "row", gap: 10 },
        modalBtnCancel: {
          flex: 1,
          paddingVertical: 14,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          alignItems: "center",
        },
        modalBtnCancelText: { fontSize: 15, fontWeight: "600", color: colors.textSecondary },
        modalBtnPrimary: {
          flex: 1,
          paddingVertical: 14,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: "center",
        },
        modalBtnPrimaryText: { fontSize: 15, fontWeight: "700", color: colors.primaryContrast },
        modalMessage: { fontSize: 14, color: colors.textSecondary, marginBottom: 10 },
        modalHelp: { fontSize: 12, color: colors.textSecondary, marginBottom: 10, marginTop: -4 },
      }),
    [colors, insets.bottom, insets.top]
  );

  const podeLerSaida = effectivePodeLerSaida(currentUser);
  const podeDigitarManual = effectivePodeDigitarCodigoManual(currentUser);
  const podeLancarAvulso = effectivePodeCriarAvulsoSaida(currentUser);
  const exigeSelecaoAvulso = ownerExigeSelecaoAvulso(currentUser);
  const motoboySelecionado = useMemo(
    () =>
      destinoTipo === "motoboy"
        ? motoboys.find((m) => m.id_motoboy === motoboyId) ?? null
        : null,
    [destinoTipo, motoboys, motoboyId]
  );
  const avulsoExigeFoto = effectiveAvulsoExigeFoto(currentUser, motoboySelecionado);
  const avulsoPermitirFotos = effectiveAvulsoPermitirFotos(currentUser, motoboySelecionado);
  const avulsoAcoesDisabled = loading || !motoboyId || !motoboyNome || !podeLerSaida;
  const renderAvulsoAcoes = (opts: {
    selectStyle: object | object[];
    launchStyle: object | object[];
    selectTextStyle: object;
    launchTextStyle: object;
  }) => (
    <>
      <TouchableOpacity
        style={opts.selectStyle}
        onPress={() => setAvulsoSelecionarVisible(true)}
        disabled={avulsoAcoesDisabled}
        accessibilityLabel="Selecionar avulso"
      >
        <Text style={opts.selectTextStyle}>Selecionar avulso</Text>
      </TouchableOpacity>
      {podeLancarAvulso ? (
        <TouchableOpacity
          style={opts.launchStyle}
          onPress={() => setAvulsoModalVisible(true)}
          disabled={avulsoAcoesDisabled}
          accessibilityLabel={exigeSelecaoAvulso ? "Cadastrar avulso não registrado" : "Lançar Avulso"}
        >
          <Text style={opts.launchTextStyle}>
            {exigeSelecaoAvulso ? "Cadastrar avulso não registrado" : "Lançar Avulso"}
          </Text>
        </TouchableOpacity>
      ) : null}
    </>
  );
  const username = currentUser?.username ?? "";
  const hideStaffBadges = isStaffOperacaoRole(currentUser?.role);

  const leiturasDoMotoboy = useMemo(() => {
    if (motoboyId == null) return [];
    return leituras.filter((l) => leituraDoDestinoAtual(l, destinoTipo, motoboyId));
  }, [leituras, motoboyId, destinoTipo]);

  const totalSucesso = useMemo(
    () => leiturasDoMotoboy.filter((l) => l.status === "sucesso").length,
    [leiturasDoMotoboy]
  );
  const totalAlterado = useMemo(
    () => leiturasDoMotoboy.filter((l) => l.status === "alterado").length,
    [leiturasDoMotoboy]
  );
  const totalNaoColetado = useMemo(
    () => leiturasDoMotoboy.filter((l) => l.status === "nao_coletado").length,
    [leiturasDoMotoboy]
  );
  const totalErros = useMemo(
    () => leiturasDoMotoboy.filter((l) => l.status === "erro").length,
    [leiturasDoMotoboy]
  );
  const totalValidas = useMemo(
    () => totalSucesso + totalAlterado + totalNaoColetado,
    [totalSucesso, totalAlterado, totalNaoColetado]
  );
  const contagensServico = useMemo(() => {
    let Shopee = 0;
    let ML = 0;
    let Avulso = 0;
    for (const l of leiturasDoMotoboy) {
      if (l.status === "erro" || l.status === "removido") continue;
      const b = classifyServicoBucket(l.servico);
      if (b === "Shopee") Shopee += 1;
      else if (b === "ML") ML += 1;
      else Avulso += 1;
    }
    return { Shopee, ML, Avulso };
  }, [leiturasDoMotoboy]);

  const temRemocaoRecente = useMemo(
    () => leiturasDoMotoboy.some((l) => l.status === "removido"),
    [leiturasDoMotoboy]
  );

  const conferenciaHabilitada = effectiveConferenciaSaida(currentUser) && !destinoEhBase;
  const fluxoSessaoAtivo = effectiveConfirmacaoSaidaSessoes(currentUser) && !destinoEhBase;
  const bloquearSaidaSemColeta = currentUser?.bloquear_saida_sem_coleta === true;
  const sessaoConfirmada = useStaffScanSessionStore((s) => s.confirmada);
  const sessaoAbertaNoServidor =
    fluxoSessaoAtivo &&
    sessaoServidor.status === "ABERTA" &&
    sessaoServidor.id != null &&
    sessaoServidor.total > 0;
  const pendenciaConfirmacao =
    conferenciaHabilitada &&
    !sessaoConfirmada &&
    (fluxoSessaoAtivo ? sessaoAbertaNoServidor || totalValidas > 0 : totalValidas > 0);

  const ultimaLeituraLive = useMemo(
    () => (leiturasDoMotoboy.length ? leiturasDoMotoboy[leiturasDoMotoboy.length - 1] : undefined),
    [leiturasDoMotoboy]
  );

  /** Contadores exibidos: sessão ao vivo; se vazia, última sessão finalizada. */
  const sessaoAoVivo = totalValidas > 0 || totalErros > 0 || temRemocaoRecente;
  const exibirSucesso = sessaoAoVivo ? totalSucesso : sessaoFinalizadaSnap?.sucesso ?? 0;
  const exibirTroca = sessaoAoVivo ? totalAlterado : sessaoFinalizadaSnap?.troca ?? 0;
  const exibirNaoColetado = sessaoAoVivo
    ? totalNaoColetado
    : sessaoFinalizadaSnap?.naoColetado ?? 0;
  const exibirErros = sessaoAoVivo ? totalErros : sessaoFinalizadaSnap?.erros ?? 0;
  const ultimaLeitura = sessaoAoVivo
    ? ultimaLeituraLive
    : sessaoFinalizadaSnap?.ultima ?? undefined;
  const temSessaoVisivel =
    sessaoAoVivo ||
    (sessaoFinalizadaSnap != null &&
      (sessaoFinalizadaSnap.sucesso > 0 ||
        sessaoFinalizadaSnap.troca > 0 ||
        sessaoFinalizadaSnap.naoColetado > 0 ||
        !!sessaoFinalizadaSnap.ultima));

  const leituraJaFinalizada =
    conferenciaHabilitada && !pendenciaConfirmacao && sessaoFinalizadaSnap != null;

  const leiturasRemoviveis = useMemo(
    () =>
      leiturasDoMotoboy.filter(
        (l) =>
          Number(l.id_saida) > 0 && (l.status === "sucesso" || l.status === "alterado")
      ),
    [leiturasDoMotoboy]
  );

  const snapLeiturasRemoviveis = useMemo(
    () =>
      (sessaoFinalizadaSnap?.itens ?? []).filter(
        (l) =>
          Number(l.id_saida) > 0 &&
          (l.status === "sucesso" || l.status === "alterado")
      ),
    [sessaoFinalizadaSnap]
  );

  // União do dia: itens_dia ∪ snap ∪ locais (labels locais preferidos).
  const itensRemoviveisHoje = useMemo(() => {
    const itemsDia: ItemListaRemovivelHoje[] = itensDiaRemoviveis.map((item) => ({
      id_saida: item.id_saida,
      codigo: item.codigo || `#${item.id_saida}`,
      servico: item.servico ?? null,
      statusLabel: "Sucesso",
    }));
    const itemsSnap: ItemListaRemovivelHoje[] = snapLeiturasRemoviveis.map((l) => ({
      id_saida: Number(l.id_saida),
      codigo: textoCodigoLeitura(l),
      servico: l.servico,
      statusLabel: labelResumoStatus(l.status),
    }));
    const itemsLocais: ItemListaRemovivelHoje[] = leiturasRemoviveis.map((l) => ({
      id_saida: l.id_saida!,
      codigo: textoCodigoLeitura(l),
      servico: l.servico,
      statusLabel: labelResumoStatus(l.status),
    }));
    return unirItensRemoviveisHoje(itemsDia, itemsSnap, itemsLocais);
  }, [itensDiaRemoviveis, snapLeiturasRemoviveis, leiturasRemoviveis]);

  const totalLeiturasRemoviveis = itensRemoviveisHoje.length;

  const confirmadoAtual: ConfirmadoMotoboyResumo | null =
    motoboySessaoId != null ? confirmadoPorMotoboy[motoboySessaoId] ?? null : null;

  const aplicarResumoConfirmado = useCallback((motoboyKey: number, res: ConfirmarLeituraResult) => {
    // Após finalizar, o agregado do dia vem de getConferenciaDetalhe (sem sessao_id).
    // Aqui só marca um valor provisório; carregarConfirmadoMotoboy sobrescreve em seguida.
    setConfirmadoPorMotoboy((prev) => ({
      ...prev,
      [motoboyKey]: {
        qtdConfirmada: Number(res.total) || Number(res.qtd_no_momento) || 0,
        totalDia: Number(res.total) || 0,
        shopee: Number(res.sum_shopee) || 0,
        ml: Number(res.sum_mercado) || 0,
        avulso: Number(res.sum_avulso) || 0,
      },
    }));
  }, []);

  const aplicarTotaisDiaDaSessao = useCallback((sessao: {
    total_dia?: number;
    shopee_dia?: number;
    ml_dia?: number;
    avulso_dia?: number;
    itens_dia?: Array<{ id_saida?: number; codigo?: string | null; servico?: string | null }>;
  }) => {
    setTotaisDiaMotoboy({
      total: Number(sessao.total_dia) || 0,
      shopee: Number(sessao.shopee_dia) || 0,
      ml: Number(sessao.ml_dia) || 0,
      avulso: Number(sessao.avulso_dia) || 0,
      carregado: true,
    });
    const rawItens = Array.isArray(sessao.itens_dia) ? sessao.itens_dia : [];
    setItensDiaRemoviveis(
      rawItens
        .map((item) => ({
          id_saida: Number(item?.id_saida) || 0,
          codigo: String(item?.codigo || "").trim(),
          servico: item?.servico ?? null,
        }))
        .filter((item) => item.id_saida > 0)
    );
  }, []);

  const carregarConfirmadoMotoboy = useCallback(
    async (id: number) => {
      if (!conferenciaHabilitada) return;
      setCarregandoConfirmado(true);
      try {
        const det = await getConferenciaDetalhe(id, dataRefHojeLocal());
        setConfirmadoPorMotoboy((prev) => ({
          ...prev,
          [id]: {
            qtdConfirmada: Number(det.qtd_no_momento ?? det.total) || 0,
            totalDia: Number(det.total) || 0,
            shopee: Number(det.sum_shopee) || 0,
            ml: Number(det.sum_mercado) || 0,
            avulso: Number(det.sum_avulso) || 0,
          },
        }));
      } catch {
        // Sem conferência no dia → mantém cache anterior ou zera.
        setConfirmadoPorMotoboy((prev) => {
          if (prev[id]) return prev;
          return {
            ...prev,
            [id]: { qtdConfirmada: 0, totalDia: 0, shopee: 0, ml: 0, avulso: 0 },
          };
        });
      } finally {
        setCarregandoConfirmado(false);
      }
    },
    [conferenciaHabilitada]
  );

  useEffect(() => {
    if (motoboySessaoId == null || !conferenciaHabilitada) return;
    void carregarConfirmadoMotoboy(motoboySessaoId);
  }, [motoboySessaoId, conferenciaHabilitada, carregarConfirmadoMotoboy]);

  const fetchMotoboys = useCallback(async () => {
    setCarregandoMotoboys(true);
    try {
      const data = await listMotoboysOperacao();
      setMotoboys(data);
      if (trabalhaComBases(currentUser)) {
        try {
          const bases = await listBasesQueEntregam();
          setBasesQueEntregam(bases);
        } catch {
          setBasesQueEntregam([]);
          Alert.alert("Aviso", "Não foi possível carregar as bases que entregam.");
        }
      } else {
        setBasesQueEntregam([]);
      }
    } catch {
      Alert.alert("Erro", "Falha ao carregar destinos da leitura.");
    } finally {
      setCarregandoMotoboys(false);
    }
  }, [currentUser]);

  useEffect(() => {
    void fetchMotoboys();
  }, [fetchMotoboys]);

  const hydratedRef = useRef(false);
  const skipNextSyncRef = useRef(false);
  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    const s = useStaffScanSessionStore.getState();
    if (s.motoboyId != null) {
      skipNextSyncRef.current = true;
      setDestinoTipo("motoboy");
      setMotoboyId(s.motoboyId);
      setMotoboyNome(s.motoboyNome);
      if (s.leituras.length > 0) {
        setLeituras(s.leituras as LeituraSaidaItem[]);
      }
    }
  }, []);

  useEffect(() => {
    if (!hydratedRef.current) return;
    if (skipNextSyncRef.current) {
      // Evita sync com estado local ainda vazio logo após hidratar do store.
      skipNextSyncRef.current = false;
      return;
    }
    if (destinoTipo === "base") return;
    useStaffScanSessionStore.getState().syncSession({
      motoboyId,
      motoboyNome,
      leituras,
    });
  }, [destinoTipo, motoboyId, motoboyNome, leituras]);

  useEffect(() => {
    return () => {
      if (feedbackClearRef.current) {
        clearTimeout(feedbackClearRef.current);
        feedbackClearRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (leituras.length > 0 && sessaoFinalizadaSnap != null) {
      setSessaoFinalizadaSnap(null);
    }
  }, [leituras.length, sessaoFinalizadaSnap]);

  const ensurePermissionAndOpenCamera = useCallback(async () => {
    if (!permission) {
      const { granted } = await requestPermission();
      if (!granted) return;
      setModoLeitorFisico(false);
      setModoManual(false);
      setCameraAtiva(true);
      return;
    }
    if (!permission.granted) {
      const { granted } = await requestPermission();
      if (!granted) return;
    }
    setModoLeitorFisico(false);
    setModoManual(false);
    setCameraAtiva(true);
  }, [permission, requestPermission]);

  const fecharCamera = useCallback(() => {
    suppressAutoCameraRef.current = true;
    setModoManual(false);
    setCameraAtiva(false);
    setOpcoesCameraAbertas(false);
    if (fluxoSessaoAtivo && motoboySessaoId != null) {
      recuperarSessaoAposRemocaoRef.current(motoboySessaoId);
    }
  }, [fluxoSessaoAtivo, motoboySessaoId]);

  const abrirCameraExplicito = useCallback(() => {
    suppressAutoCameraRef.current = false;
    void ensurePermissionAndOpenCamera();
  }, [ensurePermissionAndOpenCamera]);

  const abrirLeituras = useCallback(() => {
    if (motoboyId == null || !motoboyNome) {
      Alert.alert("Destino", "Selecione um motoboy ou uma base que entrega.");
      return;
    }
    if (cameraAtiva) {
      cameraPausadaPorLeituras.current = true;
      setCameraAtiva(false);
    }
    const items = itensRemoviveisHoje;
    if (items.length === 0) {
      Alert.alert("Leituras", "Nenhuma leitura removível hoje.");
      return;
    }
    prepareLeiturasSessaoLista(
      {
        fluxo: "saida",
        titulo: "Leituras",
        subtitulo: `${motoboyNome || "Motoboy"} · hoje`,
        items,
        motoboyId: destinoEhBase ? undefined : motoboyId ?? undefined,
        repasseBaseId: destinoEhBase ? motoboyId ?? undefined : undefined,
      },
      {
        onRemovido: (event) => {
          const code = String(event.codigo || "").trim().toUpperCase();
          setLeituras((prev) =>
            prev.filter((l) => {
              if (l.id_saida === event.id_saida) return false;
              return String(l.codigo || "").trim().toUpperCase() !== code;
            })
          );
          setSessaoFinalizadaSnap((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              itens: prev.itens.filter((l) => {
                if (l.id_saida === event.id_saida) return false;
                return String(l.codigo || "").trim().toUpperCase() !== code;
              }),
            };
          });
          setItensDiaRemoviveis((prev) =>
            prev.filter((item) => {
              if (item.id_saida === event.id_saida) return false;
              return String(item.codigo || "").trim().toUpperCase() !== code;
            })
          );
          if (motoboySessaoId) recuperarSessaoAposRemocaoRef.current(motoboySessaoId);
        },
      }
    );
    navigation.navigate("LeiturasSaida");
  }, [
    cameraAtiva,
    itensRemoviveisHoje,
    destinoEhBase,
    motoboyId,
    motoboyNome,
    motoboySessaoId,
    navigation,
  ]);

  useFocusEffect(
    useCallback(() => {
      if (cameraPausadaPorLeituras.current) {
        cameraPausadaPorLeituras.current = false;
        setCameraAtiva(true);
      }
    }, [])
  );


  const abrirLeitorFisico = useCallback(() => {
    suppressAutoCameraRef.current = false;
    setModoLeitorFisico(true);
    setModoManual(false);
    setCameraAtiva(true);
  }, []);

  const aplicarSessaoServidor = useCallback((sessao: Awaited<ReturnType<typeof recuperarSessaoAbertaStaff>>) => {
    aplicarTotaisDiaDaSessao(sessao);
    if (!sessao.fluxo_confirmacao_ativo || sessao.sessao_id == null || sessao.sessao_status !== "ABERTA") {
      setSessaoServidor(SESSAO_SERVIDOR_VAZIA);
      useStaffScanSessionStore.getState().setSessaoId(null, null);
      return null;
    }
    const saidaIds = Array.isArray(sessao.saida_ids)
      ? sessao.saida_ids.map((id) => Number(id)).filter((id) => id > 0)
      : [];
    const proxima: SessaoServidorLeitura = {
      id: Number(sessao.sessao_id),
      versao: sessao.versao ?? null,
      total: Number(sessao.sessao_total ?? saidaIds.length ?? 0),
      status: sessao.sessao_status,
      saidaIds,
      carregando: false,
      erro: null,
    };
    setSessaoServidor(proxima);
    const store = useStaffScanSessionStore.getState();
    store.setSessaoId(proxima.id, proxima.versao);
    // Sessão aberta no servidor: Finalizar precisa voltar a ficar disponível.
    store.clearConfirmada();
    // Não associa id_saida por ordem (risco de remoção do pacote errado).
    // id_saida vem de /saidas/ler (unwrap corrigido) ou da lista fallback por saidaIds.
    return proxima;
  }, [aplicarTotaisDiaDaSessao]);

  const recuperarSessaoDoServidor = useCallback(
    async (idMotoboy: number) => {
      setSessaoServidor((atual) => ({ ...atual, carregando: true, erro: null }));
      try {
        const sessao = await recuperarSessaoAbertaStaff(idMotoboy);
        return aplicarSessaoServidor(sessao);
      } catch (err) {
        const code = codigoErroAxios(err);
        const mensagem =
          code === "ATUALIZACAO_OBRIGATORIA" || code === "CLIENTE_INCOMPATIVEL"
            ? "Atualize o aplicativo antes de continuar a leitura."
            : semRespostaDeRede(err)
              ? "Sem conexão para recuperar a leitura em aberto."
              : "Não foi possível recuperar a leitura em aberto.";
        setSessaoServidor((atual) => ({ ...atual, carregando: false, erro: mensagem }));
        return null;
      }
    },
    [aplicarSessaoServidor]
  );
  recuperarSessaoAposRemocaoRef.current = (id) => {
    void recuperarSessaoDoServidor(id);
  };

  const bloquearTrocaDestino = useCallback(() => {
      const store = useStaffScanSessionStore.getState();
      const sessaoAbertaDesteMotoboy =
        fluxoSessaoAtivo &&
        store.motoboyId === motoboySessaoId &&
        sessaoServidor.status === "ABERTA" &&
        sessaoServidor.total > 0;
      if (
        conferenciaHabilitada &&
        store.motoboyId != null &&
        (!store.podeTrocarMotoboy() || sessaoAbertaDesteMotoboy)
      ) {
        Alert.alert(
          "Finalize a leitura",
          "Há leituras nesta sessão. Finalize a leitura antes de trocar o destino."
        );
        return true;
      }
      return false;
    }, [
      conferenciaHabilitada,
      fluxoSessaoAtivo,
      motoboySessaoId,
      sessaoServidor.status,
      sessaoServidor.total,
    ]);

  const aplicarMotoboySelecionado = useCallback(
    (item: MotoboyItem) => {
      const store = useStaffScanSessionStore.getState();
      const mesmoMotoboy = destinoTipo === "motoboy" && motoboyId === item.id_motoboy;
      if (!mesmoMotoboy && bloquearTrocaDestino()) return;
      setDestinoTipo("motoboy");
      setMotoboyId(item.id_motoboy);
      setMotoboyNome(item.nome);
      if (store.motoboyId !== item.id_motoboy || destinoTipo === "base") {
        setLeituras([]);
        setSessaoFinalizadaSnap(null);
        setSessaoServidor(SESSAO_SERVIDOR_VAZIA);
        setTotaisDiaMotoboy(TOTAIS_DIA_VAZIO);
        setItensDiaRemoviveis([]);
      }
      setBuscaDestino("");
      setModalSelecaoMotoboyVisible(false);
      void recuperarSessaoDoServidor(item.id_motoboy);
      suppressAutoCameraRef.current = false;
    },
    [bloquearTrocaDestino, destinoTipo, motoboyId, recuperarSessaoDoServidor]
  );

  const aplicarBaseSelecionada = useCallback(
    (item: BaseQueEntregaItem) => {
      const mesmoDestino = destinoTipo === "base" && motoboyId === item.id_base;
      if (!mesmoDestino && bloquearTrocaDestino()) return;
      setDestinoTipo("base");
      setMotoboyId(item.id_base);
      setMotoboyNome(item.base);
      if (!mesmoDestino) {
        setLeituras([]);
        setSessaoFinalizadaSnap(null);
        setSessaoServidor(SESSAO_SERVIDOR_VAZIA);
        setTotaisDiaMotoboy(TOTAIS_DIA_VAZIO);
        setItensDiaRemoviveis([]);
      }
      setBuscaDestino("");
      setModalSelecaoMotoboyVisible(false);
      suppressAutoCameraRef.current = false;
    },
    [bloquearTrocaDestino, destinoTipo, motoboyId]
  );

  useFocusEffect(
    useCallback(() => {
      if (motoboySessaoId == null) return;
      void recuperarSessaoDoServidor(motoboySessaoId);
    }, [motoboySessaoId, recuperarSessaoDoServidor])
  );

  const handleConfirmarLeitura = useCallback(async () => {
    if (!motoboySessaoId || !motoboyNome) {
      pushFeedback("info", "A conferência de saída vale só para motoboy.");
      return;
    }
    if (!fluxoSessaoAtivo && totalValidas <= 0) {
      pushFeedback("info", "Nenhuma leitura válida para confirmar.");
      return;
    }
    if (!conferenciaHabilitada) {
      Alert.alert(
        "Conferência desabilitada",
        "A conferência de saída não está habilitada para esta base."
      );
      return;
    }
    setConfirmandoLeitura(true);
    try {
      // Flag on: bip abre sessão AGUARDANDO; Finalizar fecha a sessão e notifica atribuição.
      // GET 200 sem sessao_id (legado / sem bipes) → fallback conferência do dia (qtd).
      let sessaoId: number | null = null;
      let sessaoVersao: number | null = null;
      let usarCaminhoSessao = false;

      if (fluxoSessaoAtivo) {
        try {
          const sessao = await recuperarSessaoAbertaStaff(motoboySessaoId);
          const aplicada = aplicarSessaoServidor(sessao);
          if (aplicada?.id != null && aplicada.total > 0) {
            sessaoId = aplicada.id;
            sessaoVersao = aplicada.versao;
            usarCaminhoSessao = true;
          } else if (totalValidas <= 0) {
            pushFeedback("info", "Não há leitura em aberto para finalizar.");
            return;
          }
          // GET 200 sem sessão + bipes locais: conferência do dia (qtd).
        } catch (errSessao) {
          // Só caminho qtd quando o GET ok vem sem sessão. Erro de rede/HTTP: para.
          const code = codigoErroAxios(errSessao);
          if (code === "ATUALIZACAO_OBRIGATORIA" || code === "CLIENTE_INCOMPATIVEL") {
            pushFeedback("info", "Atualize o aplicativo antes de finalizar a leitura.");
            return;
          }
          if (semRespostaDeRede(errSessao)) {
            pushFeedback("erro", "Sem conexão para finalizar a leitura.");
            return;
          }
          pushFeedback("erro", "Não foi possível ler a sessão no servidor.");
          return;
        }
      }

      const res = await confirmarLeituraStaff({
        motoboyId: motoboySessaoId,
        dataRef: dataRefHojeLocal(),
        ...(usarCaminhoSessao
          ? { sessaoId: sessaoId ?? undefined, versao: sessaoVersao }
          : { qtd: totalValidas }),
      });
      useStaffScanSessionStore.getState().archivarAposConfirmar();
      setSessaoFinalizadaSnap({
        sucesso: totalSucesso,
        troca: totalAlterado,
        naoColetado: totalNaoColetado,
        erros: totalErros,
        ultima: ultimaLeituraLive
          ? { ...ultimaLeituraLive }
          : leiturasDoMotoboy.length
            ? { ...leiturasDoMotoboy[leiturasDoMotoboy.length - 1] }
            : null,
        itens: leiturasDoMotoboy.map((item) => ({ ...item })),
      });
      setLeituras([]);
      setSessaoServidor(SESSAO_SERVIDOR_VAZIA);
      useStaffScanSessionStore.getState().setSessaoId(null, null);
      aplicarResumoConfirmado(motoboySessaoId, res);
      void carregarConfirmadoMotoboy(motoboySessaoId);
      void recuperarSessaoDoServidor(motoboySessaoId);
      // Volta à tela principal de registrar saída (sem precisar Fechar o scan).
      fecharCamera();
      pushFeedback(
        "sucesso",
        `Leitura finalizada · ${res.qtd_no_momento ?? res.total} pacote(s)`
      );
      Alert.alert(
        "Leitura finalizada",
        `${res.motoboy_nome}\nConfirmado: ${res.qtd_no_momento ?? res.total}\nShopee: ${res.sum_shopee} · ML: ${res.sum_mercado} · Avulso: ${res.sum_avulso}`
      );
    } catch (err) {
      const code = codigoErroAxios(err);
      if (code === "SESSAO_VERSAO_CONFLITO") {
        if (motoboySessaoId) void recuperarSessaoDoServidor(motoboySessaoId);
        pushFeedback("info", "A leitura mudou. Atualizamos a sessão. Finalize outra vez.");
        return;
      }
      if (code === "ATUALIZACAO_OBRIGATORIA" || code === "CLIENTE_INCOMPATIVEL") {
        pushFeedback("info", "Atualize o aplicativo antes de finalizar a leitura.");
        return;
      }
      if (semRespostaDeRede(err)) {
        pushFeedback("erro", "Sem conexão para finalizar a leitura.");
        return;
      }
      pushFeedback("erro", formatApiError(err, "Erro ao finalizar leitura."));
    } finally {
      setConfirmandoLeitura(false);
    }
  }, [
    motoboySessaoId,
    motoboyNome,
    totalValidas,
    totalSucesso,
    totalAlterado,
    totalNaoColetado,
    totalErros,
    ultimaLeituraLive,
    leiturasDoMotoboy,
    conferenciaHabilitada,
    fluxoSessaoAtivo,
    aplicarSessaoServidor,
    recuperarSessaoDoServidor,
    pushFeedback,
    aplicarResumoConfirmado,
    carregarConfirmadoMotoboy,
    fecharCamera,
  ]);

  const handleVoltarComPendencia = useCallback(() => {
    if (!conferenciaHabilitada || !staffSessionTemPendenciaConfirmacao()) {
      navigation.goBack();
      return;
    }
    Alert.alert(
      "Sair da leitura?",
      "Há leituras ainda não confirmadas. O que deseja fazer?",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Sair sem confirmar",
          style: "destructive",
          onPress: () => navigation.goBack(),
        },
        {
          text: "Finalizar agora",
          onPress: () => {
            void handleConfirmarLeitura();
          },
        },
      ]
    );
  }, [navigation, handleConfirmarLeitura, conferenciaHabilitada]);

  const abrirConsultaSessao = useCallback(
    (status: StatusLeituraSaida) => {
      const live = totalValidas > 0 || totalErros > 0;
      const fonte = live ? leiturasDoMotoboy : sessaoFinalizadaSnap?.itens ?? [];
      const itensStatus = fonte.filter((item) => item.status === status);
      const codigos = uniqueCodigosLeitura(itensStatus);
      if (codigos.length === 0) return;
      const seen = new Set<string>();
      const itensSessao = itensStatus
        .map((item) => {
          const codigo = String(item.codigo || "").trim().toUpperCase();
          if (!codigo || seen.has(codigo)) return null;
          seen.add(codigo);
          return {
            codigo,
            servico: item.servico ?? null,
            motivo: item.motivo ?? null,
          };
        })
        .filter(Boolean);
      const tabNav = navigation.getParent() as
        | { navigate: (name: string, params?: Record<string, unknown>) => void }
        | undefined;
      tabNav?.navigate("Inicio", {
        screen: "ConsultaCodigos",
        params: {
          codigos,
          itensSessao,
          origemSessao: labelConsultaSessao(status),
        },
      });
    },
    [
      navigation,
      totalValidas,
      totalErros,
      leiturasDoMotoboy,
      sessaoFinalizadaSnap,
    ]
  );

  const codigosLidosSessaoMotoboy = useMemo(() => {
    const set = new Set<string>();
    if (!motoboyId) return set;
    leituras.forEach((l) => {
      if (!leituraDoDestinoAtual(l, destinoTipo, motoboyId) || l.status === "erro") return;
      const code = String(l.codigo || "").trim().toUpperCase();
      if (code) set.add(code);
    });
    return set;
  }, [leituras, motoboyId, destinoTipo]);

  const processarLeitura = useCallback(
    async (
      raw: string,
      origem: "camera" | "manual" | "leitor" | "selecao",
      opts?: { codigoExibicao?: string | null }
    ) => {
      if (!podeLerSaida) {
        pushFeedback("info", "Sem permissão para leitura de saídas.");
        return;
      }
      if (!motoboyId || !motoboyNome) {
        pushFeedback("info", "Selecione um motoboy ou uma base que entrega para iniciar as leituras.");
        return;
      }

      const rawStr = String(raw || "").trim();
      if (!rawStr || scanLocked.current) return;
      const codigoExibicaoOpt = String(opts?.codigoExibicao || "").trim() || null;

      const cls = classifyCodigoParaOperacao(rawStr);
      if (!cls.ok) {
        playSound("error");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        pushFeedback("erro", cls.motivo, rawStr.slice(0, 80));
        return;
      }
      const c = cls.codigo;
      if (!c) return;
      const codeKey = String(c).trim().toUpperCase();
      const qrCompletoMl = isMlQrCompleto(cls.qr_payload_raw);

      // Sempre debounce do texto bruto (evita loop com QR parado no frame).
      if (isRecentlyScanned(rawStr)) return;
      if (!qrCompletoMl && isRecentlyScanned(c)) {
        if (shouldNotifyDuplicate(`frame:${destinoTipo}:${motoboyId}:${codeKey}`)) {
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("duplicado", "Código já está em processamento.", codeKey);
        }
        return;
      }
      if (qrCompletoMl && qrUpgradeEnviado.has(codeKey)) return;

      if (!qrCompletoMl && codigosLidosSessaoMotoboy.has(codeKey)) {
        if (shouldNotifyDuplicate(`sess:${destinoTipo}:${motoboyId}:${codeKey}`)) {
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback(
            "duplicado",
            destinoTipo === "base"
              ? "Já registrado para esta base nesta sessão."
              : "Já registrado para este motoboy nesta sessão.",
            codeKey
          );
        }
        return;
      }

      markScanned(rawStr);
      markScanned(c);
      scanLocked.current = true;

      const jaLidoPorEsteMotoboy = leituras.some(
        (l) => leituraDoDestinoAtual(l, destinoTipo, motoboyId) && l.codigo === c && l.status !== "erro"
      );
      if (!qrCompletoMl && jaLidoPorEsteMotoboy) {
        scanLocked.current = false;
        playSound("warn");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        pushFeedback(
          "duplicado",
          destinoTipo === "base"
            ? "Já registrado para esta base nesta sessão."
            : "Já registrado para este motoboy nesta sessão.",
          c
        );
        return;
      }
      const soUpgradeQr = qrCompletoMl && jaLidoPorEsteMotoboy;

      if (origem === "manual") {
        setCodigoInput("");
      }

      setLoading(true);
      try {
        const res = await lerSaidaAdmin({
          ...payloadDestinoSaida(destinoTipo, motoboyId, motoboyNome),
          codigo: c,
          servico: cls.servico,
          qr_payload_raw: cls.qr_payload_raw,
          origem: origem === "leitor" ? "manual" : origem,
        });
        if (qrCompletoMl) qrUpgradeEnviado.add(codeKey);
        if (res.sessao_id != null) {
          const idSessao = Number(res.sessao_id);
          const versaoSessao = res.sessao_versao ?? null;
          const totalSessaoDepois = Number(res.sessao_total ?? 0);
          const totalSessaoAntes = Number(sessaoServidor.total) || 0;
          const tinhaSessaoSincronizada = Number(sessaoServidor.id) > 0;
          const acrescentou =
            tinhaSessaoSincronizada && totalSessaoDepois > totalSessaoAntes;
          setSessaoServidor((atual) => ({
            id: idSessao,
            versao: versaoSessao,
            total: totalSessaoDepois,
            status: res.sessao_status || "ABERTA",
            saidaIds: atual.saidaIds,
            carregando: false,
            erro: null,
          }));
          if (acrescentou) {
            const bucket = classifyServicoBucket(
              (res.servico != null && String(res.servico).trim() !== ""
                ? String(res.servico).trim()
                : inferServicoSaida(c)) || "Avulso"
            );
            setTotaisDiaMotoboy((prev) => {
              // Sem baseline do GET: não inventa carregado=true em cima de zeros.
              if (!prev.carregado) return prev;
              const next = {
                total: (Number(prev.total) || 0) + 1,
                shopee: Number(prev.shopee) || 0,
                ml: Number(prev.ml) || 0,
                avulso: Number(prev.avulso) || 0,
                carregado: true,
              };
              if (bucket === "Shopee") next.shopee += 1;
              else if (bucket === "ML") next.ml += 1;
              else next.avulso += 1;
              return next;
            });
          }
          if (!destinoEhBase && (!totaisDiaMotoboy.carregado || !tinhaSessaoSincronizada)) {
            void recuperarSessaoDoServidor(motoboyId);
          }
          const store = useStaffScanSessionStore.getState();
          store.setSessaoId(idSessao, versaoSessao);
          store.clearConfirmada();
        } else if (!soUpgradeQr && !res.qr_atualizado) {
          // Legado: só otimismo com baseline; senão recupera do servidor.
          // Upgrade de QR não soma de novo no total do dia.
          if (totaisDiaMotoboy.carregado) {
            const bucket = classifyServicoBucket(
              (res.servico != null && String(res.servico).trim() !== ""
                ? String(res.servico).trim()
                : inferServicoSaida(c)) || "Avulso"
            );
            setTotaisDiaMotoboy((prev) => {
              if (!prev.carregado) return prev;
              const next = {
                total: (Number(prev.total) || 0) + 1,
                shopee: Number(prev.shopee) || 0,
                ml: Number(prev.ml) || 0,
                avulso: Number(prev.avulso) || 0,
                carregado: true,
              };
              if (bucket === "Shopee") next.shopee += 1;
              else if (bucket === "ML") next.ml += 1;
              else next.avulso += 1;
              return next;
            });
          } else if (!destinoEhBase) {
            void recuperarSessaoDoServidor(motoboyId);
          }
        }

        const inferido = inferServicoSaida(c);
        const servicoEfetivo =
          (res.servico != null && String(res.servico).trim() !== "" ? String(res.servico).trim() : null) ||
          inferido ||
          null;

        const apiMb = res.motoboy_id;
        if (!destinoEhBase && apiMb != null && Number(apiMb) !== Number(motoboyId)) {
          setConflito({
            codigo: c,
            idSaida: res.id_saida ?? 0,
            entregadorAtual: res.entregador ?? "—",
            usuarioRegistro: res.username ?? "—",
            novoEntregador: motoboyNome,
            motoboyId,
            destinoTipo,
            servico: servicoEfetivo,
          });
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("info", "Já saiu com outro motoboy. Confirme a troca.", c);
          return;
        }

        const statusBackend = res?.status ?? "Saiu para entrega";
        const idSaidaNum = Number(res.id_saida);
        const item: LeituraSaidaItem = {
          codigo: c,
          codigoExibicao: codigoExibicaoOpt,
          servico: servicoEfetivo,
          entregador: motoboyNome,
          motoboyId,
          destinoTipo,
          status: statusBackend === "Não Coletado" ? "nao_coletado" : "sucesso",
          id_saida: idSaidaNum > 0 ? idSaidaNum : undefined,
        };

        if (!soUpgradeQr && !res.qr_atualizado) {
          setLeituras((prev) => [...prev, item]);
          // Mantém itens_dia alinhado ao total do dia no bip (evita lista stale no legado).
          if (
            idSaidaNum > 0 &&
            (item.status === "sucesso" || item.status === "alterado")
          ) {
            const codigoItem = textoCodigoLeitura(item);
            setItensDiaRemoviveis((prev) => {
              if (prev.some((i) => i.id_saida === idSaidaNum)) return prev;
              return [
                ...prev,
                {
                  id_saida: idSaidaNum,
                  codigo: codigoItem,
                  servico: item.servico ?? null,
                },
              ];
            });
          }
        }
        const codigoFeedback = codigoExibicaoOpt || c;
        if (item.status === "nao_coletado") {
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("nao_coletado", "Código não coletado", codigoFeedback);
        } else if (res.qr_atualizado) {
          playSound("success");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          pushFeedback("sucesso", "QR da etiqueta salvo", codigoFeedback);
        } else if (res.qr_alerta) {
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback(
            "info",
            res.qr_alerta_mensagem || "Bipe de novo o QR do Mercado Livre para a etiqueta",
            codigoFeedback
          );
        } else {
          playSound("success");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          pushFeedback("sucesso", "Registrado com sucesso", codigoFeedback);
        }
      } catch (err) {
        const ax = err as AxiosError<{
          code?: string;
          detail?: { code?: string; [key: string]: unknown } | string;
          id_saida?: number;
          data_operacional_anterior?: string;
          motoboy_nome?: string;
          status_atual?: string;
          data?: { id_saida?: number; entregador_atual?: string; username?: string };
          entregador_atual?: string;
          username?: string;
        }>;
        const status = ax.response?.status;
        const body = ax.response?.data;
        const detailObj =
          body && typeof body.detail === "object" && body.detail
            ? (body.detail as { code?: string })
            : null;
        const code = body?.code ?? detailObj?.code;

        if (status === 409 && code === "TROCA_ENTREGADOR") {
          const data = (body?.data as { id_saida?: number; entregador_atual?: string; username?: string }) ?? {};
          const idSaida = data.id_saida ?? body?.id_saida ?? 0;
          const entregadorAtual = data.entregador_atual ?? body?.entregador_atual ?? "Desconhecido";
          const usuarioRegistro = data.username ?? body?.username ?? "Desconhecido";
          setConflito({
            codigo: c,
            idSaida,
            entregadorAtual,
            usuarioRegistro,
            novoEntregador: motoboyNome,
            motoboyId,
            destinoTipo,
            servico: inferServicoSaida(c),
          });
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback(
            "info",
            destinoTipo === "base"
              ? "Já saiu com outro destino. Confirme a troca."
              : "Já saiu com outro motoboy. Confirme a troca.",
            c
          );
          return;
        }

        if (status === 409 && code === "LEITURA_DIA_ANTERIOR") {
          const idSaida = Number(body?.id_saida ?? 0);
          const dataAnterior = String(body?.data_operacional_anterior ?? "").trim();
          const motoboyNomeAnterior = String(body?.motoboy_nome ?? motoboyNome ?? "Motoboy");
          if (idSaida > 0 && dataAnterior) {
            setConflitoDiaAnterior({
              codigo: c,
              idSaida,
              dataAnterior,
              motoboyNome: motoboyNomeAnterior,
              novoEntregador: motoboyNome,
              motoboyId,
              destinoTipo,
            });
            playSound("warn");
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
            pushFeedback("info", "Pedido já lido em data anterior. Confirme saída hoje.", c);
            return;
          }
        }

        if (status === 409 && code === "DUPLICATE_SAIDA") {
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("duplicado", "Código já registrado.", c);
          return;
        }

        if (status === 422 && code === "ENTRADA_OBRIGATORIA") {
          const motivoEntrada = "Este pacote ainda não teve entrada na base.";
          setLeituras((prev) => [
            ...prev,
            {
              codigo: c,
              servico: cls.servico,
              motivo: motivoEntrada,
              entregador: motoboyNome,
              motoboyId,
              destinoTipo,
              status: "erro",
            },
          ]);
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("erro", motivoEntrada, c);
        } else if (status === 422 && code === "NAO_COLETADO") {
          if (bloquearSaidaSemColeta) {
            const motivoBloqueio = "Código não coletado. Saída sem coleta bloqueada.";
            setLeituras((prev) => [
              ...prev,
              {
                codigo: c,
                servico: cls.servico,
                motivo: motivoBloqueio,
                entregador: motoboyNome,
                motoboyId,
                destinoTipo,
                status: "erro",
              },
            ]);
            playSound("error");
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
            pushFeedback("erro", motivoBloqueio, c);
            return;
          }
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          Alert.alert(
            "Código não coletado",
            `O código ${c} ainda não foi coletado. Deseja registrar mesmo assim?`,
            [
              { text: "Cancelar", style: "cancel" },
              {
                text: "Registrar",
                onPress: () => {
                  void (async () => {
                    try {
                      setLoading(true);
                      const resNc = await lerSaidaAdmin({
                        ...payloadDestinoSaida(destinoTipo, motoboyId, motoboyNome),
                        codigo: c,
                        servico: cls.servico,
                        qr_payload_raw: cls.qr_payload_raw,
                        origem: origem === "leitor" ? "manual" : origem,
                        registrar_nao_coletado: true,
                      });
                      const inferidoNc = inferServicoSaida(c);
                      const servicoNc =
                        (resNc.servico != null && String(resNc.servico).trim() !== ""
                          ? String(resNc.servico).trim()
                          : null) ||
                        inferidoNc ||
                        null;
                      setLeituras((prev) => [
                        ...prev,
                        {
                          codigo: c,
                          servico: servicoNc,
                          entregador: motoboyNome,
                          motoboyId,
                          destinoTipo,
                          status: "nao_coletado",
                        },
                      ]);
                      playSound("warn");
                      pushFeedback("nao_coletado", "Registrado como não coletado", c);
                    } catch (e2) {
                      playSound("error");
                      pushFeedback("erro", formatApiError(e2, "Erro ao registrar"), c);
                    } finally {
                      setLoading(false);
                    }
                  })();
                },
              },
            ]
          );
        } else if (status === 422 && code === "STATUS_FINALIZADO") {
          const statusAtual = String(body?.status_atual ?? "FINALIZADO");
          const motivoFinalizado = `Pedido bloqueado: status ${statusAtual}.`;
          setLeituras((prev) => [
            ...prev,
            {
              codigo: c,
              servico: cls.servico,
              motivo: motivoFinalizado,
              entregador: motoboyNome,
              motoboyId,
              destinoTipo,
              status: "erro",
            },
          ]);
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("erro", motivoFinalizado, c);
        } else {
          const motivoErro = formatApiError(err, "Erro ao registrar");
          setLeituras((prev) => [
            ...prev,
            {
              codigo: c,
              servico: cls.servico,
              motivo: motivoErro,
              entregador: motoboyNome,
              motoboyId,
              destinoTipo,
              status: "erro",
            },
          ]);
          playSound("error");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
          pushFeedback("erro", motivoErro, c);
        }
      } finally {
        setLoading(false);
        setTimeout(() => {
          scanLocked.current = false;
        }, 400);
      }
    },
    [
      codigosLidosSessaoMotoboy,
      leituras,
      destinoEhBase,
      destinoTipo,
      motoboyId,
      motoboyNome,
      podeLerSaida,
      pushFeedback,
      bloquearSaidaSemColeta,
      recuperarSessaoDoServidor,
      sessaoServidor.id,
      sessaoServidor.total,
      totaisDiaMotoboy.carregado,
    ]
  );

  const handleRegistrarManual = useCallback(async () => {
    const c = codigoInput.trim();
    if (!c) {
      pushFeedback("info", "Digite um código para registrar.");
      return;
    }
    await processarLeitura(c, "manual");
  }, [codigoInput, processarLeitura]);

  const handleLancarAvulso = useCallback(
    async (payload: {
      identificacao: string | null;
      quantidade: number;
      fotoObjectKeys: string[];
      photoIds: string[];
      campos?: Record<string, string>;
      motivo_excepcional?: string;
    }) => {
      if (!motoboyId || !motoboyNome) {
        pushFeedback("info", "Selecione um motoboy ou uma base que entrega.");
        throw new Error("Selecione um motoboy ou uma base que entrega.");
      }
      setLoading(true);
      try {
        const res = await lancarAvulso({
          identificacao: payload.identificacao,
          quantidade: payload.quantidade,
          ...payloadDestinoSaida(destinoTipo, motoboyId, motoboyNome),
          ...(payload.campos ? { campos: payload.campos } : {}),
          ...(payload.motivo_excepcional
            ? { motivo_excepcional: payload.motivo_excepcional }
            : {}),
          ...(payload.fotoObjectKeys.length
            ? {
                foto_object_keys: payload.fotoObjectKeys,
                photo_ids: payload.photoIds,
                foto_object_key: payload.fotoObjectKeys[0],
                photo_id: payload.photoIds[0],
              }
            : {}),
        });
        const novos = (res.saidas ?? []).map((s, idx) => {
          const label =
            String(s.label || res.labels?.[idx] || "").trim() || null;
          return {
            codigo: String(s.codigo ?? ""),
            codigoExibicao: label,
            servico: String(s.servico ?? "Avulso"),
            entregador: motoboyNome,
            motoboyId,
            destinoTipo,
            status: "sucesso" as StatusLeituraSaida,
            id_saida: s.id_saida,
          };
        });
        if (novos.length > 0) {
          setLeituras((prev) => [...prev, ...novos]);
        }
        pushFeedback("sucesso", res.mensagem || "Avulsos lançados com sucesso.");
        setAvulsoModalVisible(false);
        setModoManual(false);
        if (fluxoSessaoAtivo && motoboySessaoId) {
          void recuperarSessaoDoServidor(motoboySessaoId);
        }
        if (!cameraAtiva) {
          abrirCameraExplicito();
        }
      } catch (err) {
        // Modal exibe mensagem amigável + Tentar novamente; evita feedback duplicado.
        throw err;
      } finally {
        setLoading(false);
      }
    },
    [
      destinoTipo,
      motoboyId,
      motoboyNome,
      motoboySessaoId,
      pushFeedback,
      abrirCameraExplicito,
      cameraAtiva,
      fluxoSessaoAtivo,
      recuperarSessaoDoServidor,
    ]
  );

  const handleSelecionarAvulso = useCallback(
    async (item: AvulsoPendenteItem) => {
      if (!motoboyId || !motoboyNome) {
        pushFeedback("info", "Selecione um motoboy ou uma base que entrega.");
        throw new Error("Selecione um motoboy ou uma base que entrega.");
      }
      const codigo = String(item.codigo || "").trim();
      if (!codigo) {
        throw new Error("Avulso sem código.");
      }
      const codigoExibicao =
        String(item.codigo_exibicao || item.label || "").trim() || null;
      setLoading(true);
      try {
        await processarLeitura(codigo, "selecao", { codigoExibicao });
        setAvulsoSelecionarVisible(false);
      } finally {
        setLoading(false);
      }
    },
    [destinoTipo, motoboyId, motoboyNome, pushFeedback, processarLeitura]
  );

  const handleBarcodeScanned = useCallback(
    (event: BarcodeScanningResult | { nativeEvent: BarcodeScanningResult }) => {
      if (loading) return;
      if (!motoboyId) return;
      const result = "nativeEvent" in event ? event.nativeEvent : event;
      const type = String(result?.type || "").toLowerCase();
      if (type && type !== "qr") return;
      const data = result?.data ?? "";
      if (data && !scanLocked.current) {
        void processarLeitura(data, "camera");
      }
    },
    [loading, motoboyId, processarLeitura]
  );

  const handleConfirmarTroca = useCallback(async () => {
    if (!conflito) return;
    const codigoRef = conflito.codigo;
    setConfirmandoTroca(true);
    try {
      await updateSaidaAdmin(
        conflito.idSaida,
        conflito.destinoTipo === "base"
          ? { repasse_base_id: conflito.motoboyId }
          : {
              status: "Saiu para entrega",
              motoboy_id: conflito.motoboyId,
              entregador: conflito.novoEntregador,
            }
      );
      const idTroca = Number(conflito.idSaida) || 0;
      setLeituras((prev) => [
        ...prev,
        {
          codigo: conflito.codigo,
          servico: conflito.servico ?? inferServicoSaida(conflito.codigo),
          entregador: conflito.novoEntregador,
          motoboyId: conflito.motoboyId,
          destinoTipo: conflito.destinoTipo || "motoboy",
          status: "alterado",
          id_saida: idTroca > 0 ? idTroca : undefined,
        },
      ]);
      if (idTroca > 0) {
        setItensDiaRemoviveis((prev) => {
          if (prev.some((i) => i.id_saida === idTroca)) return prev;
          return [
            ...prev,
            {
              id_saida: idTroca,
              codigo: conflito.codigo,
              servico: conflito.servico ?? null,
            },
          ];
        });
      }
      playSound("success");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setConflito(null);
      pushFeedback("alterado", "Entregador alterado", codigoRef);
    } catch (err) {
      const ax = err as AxiosError<{ code?: string; status_atual?: string; detail?: { code?: string; status_atual?: string } | string }>;
      const body = ax.response?.data;
      const detailObj =
        body && typeof body.detail === "object" && body.detail
          ? (body.detail as { code?: string; status_atual?: string })
          : null;
      const code = body?.code ?? detailObj?.code;
      if (ax.response?.status === 422 && code === "STATUS_FINALIZADO") {
        const statusAtual = String(body?.status_atual ?? detailObj?.status_atual ?? "FINALIZADO");
        playSound("warn");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        setConflito(null);
        pushFeedback("erro", `Pedido bloqueado: status ${statusAtual}.`, codigoRef);
      } else {
        playSound("error");
        Alert.alert("Erro", formatApiError(err, "Erro ao alterar entregador."));
      }
    } finally {
      setConfirmandoTroca(false);
      scanLocked.current = false;
    }
  }, [conflito, pushFeedback]);

  const handleCancelarTroca = useCallback(() => {
    setConflito(null);
    scanLocked.current = false;
  }, []);

  const formatDatePtBr = useCallback((iso: string) => {
    const p = String(iso || "").split("-");
    if (p.length !== 3) return iso;
    return `${p[2]}/${p[1]}/${p[0]}`;
  }, []);

  const handleConfirmarDiaAnterior = useCallback(async () => {
    if (!conflitoDiaAnterior) return;
    const codigoRef = conflitoDiaAnterior.codigo;
    setConfirmandoDiaAnterior(true);
    try {
      const res = await confirmarNovaSaidaMesmoEntregadorAdmin({
        id_saida: conflitoDiaAnterior.idSaida,
        ...payloadDestinoSaida(
          conflitoDiaAnterior.destinoTipo || "motoboy",
          conflitoDiaAnterior.motoboyId,
          conflitoDiaAnterior.novoEntregador
        ),
        origem: "mobile",
      });
      const idNova = Number(res.id_saida ?? conflitoDiaAnterior.idSaida) || 0;
      const servicoNova = (res.servico ?? null) as string | null;
      setLeituras((prev) => [
        ...prev,
        {
          codigo: conflitoDiaAnterior.codigo,
          servico: servicoNova,
          entregador: conflitoDiaAnterior.novoEntregador,
          motoboyId: conflitoDiaAnterior.motoboyId,
          destinoTipo: conflitoDiaAnterior.destinoTipo || "motoboy",
          status: "sucesso",
          id_saida: idNova > 0 ? idNova : undefined,
        },
      ]);
      if (idNova > 0) {
        setItensDiaRemoviveis((prev) => {
          if (prev.some((i) => i.id_saida === idNova)) return prev;
          return [
            ...prev,
            {
              id_saida: idNova,
              codigo: conflitoDiaAnterior.codigo,
              servico: servicoNova,
            },
          ];
        });
      }
      playSound("success");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setConflitoDiaAnterior(null);
      pushFeedback("sucesso", "Nova saída confirmada para hoje", codigoRef);
    } catch (err) {
      playSound("error");
      Alert.alert("Erro", formatApiError(err, "Erro ao confirmar nova saída."));
    } finally {
      setConfirmandoDiaAnterior(false);
      scanLocked.current = false;
    }
  }, [conflitoDiaAnterior, pushFeedback]);

  const handleCancelarDiaAnterior = useCallback(() => {
    setConflitoDiaAnterior(null);
    scanLocked.current = false;
  }, []);

  const renderFeedbackStrip = (variant: "main" | "camera") => {
    if (!feedbackVisual) return null;
    const c =
      variant === "camera"
        ? coresFeedback(feedbackVisual.tipo)
        : coresFeedbackMain(feedbackVisual.tipo, colors);
    return (
      <View
        style={[
          variant === "camera" ? styles.cameraFeedbackAbs : styles.feedbackStrip,
          { backgroundColor: c.bg, borderColor: c.border },
        ]}
      >
        <Text style={[styles.feedbackTitulo, { color: c.fg }]}>{feedbackVisual.mensagem}</Text>
        {feedbackVisual.codigo ? (
          <Text style={[styles.feedbackCodigo, { color: c.fg }]}>{feedbackVisual.codigo}</Text>
        ) : null}
      </View>
    );
  };

  const ultimaLeituraCores = (status: StatusLeituraSaida) => {
    switch (status) {
      case "sucesso":
        return { border: "rgba(25,135,84,0.45)", fg: "#198754" };
      case "alterado":
        return { border: "rgba(13,110,253,0.45)", fg: "#0d6efd" };
      case "nao_coletado":
        return { border: "rgba(255,193,7,0.55)", fg: "#856404" };
      case "removido":
        return { border: "rgba(25,135,84,0.45)", fg: "#198754" };
      case "erro":
        return { border: "rgba(220,53,69,0.45)", fg: "#dc3545" };
      default:
        return { border: colors.inputBorder, fg: colors.textSecondary };
    }
  };

  const motoboySelecionadoOk = Boolean(motoboyId && motoboyNome);

  return (
    <>
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ScreenHeaderBar
          title="Leitura de saídas"
          onBack={handleVoltarComPendencia}
          paddingTop={Math.max(12, insets.top)}
        />
      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.content, { paddingBottom: 48 + insets.bottom }]}
      >
        {!hideStaffBadges ? (
          <View style={styles.badgeRow}>
            {username ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>Usuário: {username}</Text>
              </View>
            ) : null}
            <View style={styles.badge}>
              <Text style={styles.badgeText}>Leitura: {podeLerSaida ? "Ativa" : "Desativada"}</Text>
            </View>
          </View>
        ) : null}

        {feedbackVisual && !cameraAtiva ? renderFeedbackStrip("main") : null}

        <View style={styles.motoboyBlock}>
          {motoboySelecionadoOk ? (
            <View style={styles.motoboyBadge}>
              <Text style={styles.motoboyBadgeText}>
                {destinoEhBase ? "Base selecionada" : "Motoboy selecionado"}
              </Text>
            </View>
          ) : null}
          {!motoboySelecionadoOk ? (
            <Text style={styles.motoboyLabel}>Destino</Text>
          ) : null}
          {motoboySelecionadoOk ? (
            <Text style={styles.motoboyNome} numberOfLines={2}>
              {motoboyNome}
            </Text>
          ) : (
            <Text style={styles.bloqueioText}>
              {basesQueEntregam.length
                ? "Selecione um motoboy ou uma base que entrega para iniciar as leituras."
                : "Selecione um motoboy para iniciar as leituras."}
            </Text>
          )}
          <TouchableOpacity
            style={[styles.motoboyCta, pendenciaConfirmacao && { opacity: 0.55 }]}
            onPress={() => {
              if (pendenciaConfirmacao) {
                Alert.alert(
                  "Finalize a leitura",
                  "Há leituras nesta sessão. Finalize a leitura antes de trocar o destino."
                );
                return;
              }
              setBuscaDestino("");
              setGruposDestinoExpandidos({ motoboys: true, bases: true });
              setModalSelecaoMotoboyVisible(true);
            }}
            accessibilityLabel={motoboySelecionadoOk ? "Trocar destino" : "Selecionar destino"}
            accessibilityRole="button"
          >
            <Text style={styles.motoboyCtaText}>
              {motoboySelecionadoOk ? "Trocar destino" : "Selecionar destino"}
            </Text>
            <Ionicons name="chevron-forward" size={20} color={colors.primary} />
          </TouchableOpacity>
          <View style={{ flexDirection: "row", marginTop: 10, justifyContent: "flex-end" }}>
            <TouchableOpacity onPress={() => void fetchMotoboys()} disabled={carregandoMotoboys}>
              {carregandoMotoboys ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Text style={{ fontSize: 13, color: colors.primary, fontWeight: "600" }}>Atualizar lista</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>

        {motoboySelecionadoOk && podeLerSaida && !cameraAtiva ? (
          <View style={styles.scanChoiceRow}>
            <TouchableOpacity
              style={styles.scanChoice}
              onPress={abrirCameraExplicito}
              activeOpacity={0.88}
              accessibilityLabel="Usar câmera para registrar saídas"
            >
              <Ionicons name="camera-outline" size={23} color={colors.primaryContrast} />
              <Text style={styles.cameraCtaText}>Câmera</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.scanChoice, styles.scanChoiceOutline]}
              onPress={abrirLeitorFisico}
              activeOpacity={0.88}
              accessibilityLabel="Usar leitor físico para registrar saídas"
            >
              <Ionicons name="barcode-outline" size={23} color={colors.primary} />
              <Text style={styles.scanChoiceOutlineText}>Leitor físico</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <View style={styles.resumoCard}>
          <Text style={styles.sessaoTitulo}>Total do dia</Text>
          <Text style={styles.totalGigante}>
            {motoboySelecionadoOk
              ? destinoEhBase
                ? totalValidas
                : totaisDiaMotoboy.carregado
                  ? totaisDiaMotoboy.total
                  : confirmadoAtual?.totalDia ?? confirmadoAtual?.qtdConfirmada ?? 0
              : 0}
          </Text>
          <Text style={styles.totalLegenda}>
            {destinoEhBase
              ? "Total desta base hoje + o que acabou de ser lido"
              : "Total do motoboy hoje + o que acabou de ser lido"}
          </Text>
          {motoboySelecionadoOk &&
          totaisDiaMotoboy.carregado &&
          totaisDiaMotoboy.shopee + totaisDiaMotoboy.ml + totaisDiaMotoboy.avulso > 0 ? (
            <View style={styles.servicoBadgesRow}>
              {(
                [
                  ["Shopee", totaisDiaMotoboy.shopee],
                  ["ML", totaisDiaMotoboy.ml],
                  ["Avulso", totaisDiaMotoboy.avulso],
                ] as const
              ).map(([nome, qtd]) => {
                const cv = coresBadgeServicoLabel(nome);
                return (
                  <ServicoCanalBadge
                    key={nome}
                    servico={nome === "ML" ? "Mercado Livre" : nome}
                    quantidade={qtd}
                    bg={cv.bg}
                    fg={cv.fg}
                  />
                );
              })}
            </View>
          ) : null}
          {conferenciaHabilitada && motoboySelecionadoOk ? (
            <Text style={[styles.totalLegenda, { marginTop: 8 }]}>
              {carregandoConfirmado && !confirmadoAtual
                ? "Carregando conferência…"
                : `Confirmado na conferência: ${confirmadoAtual?.qtdConfirmada ?? 0}`}
            </Text>
          ) : null}

          <Text style={[styles.sessaoTitulo, { marginTop: 18 }]}>Nesta sessão</Text>
          <View style={styles.contadoresRow}>
            <Pressable
              style={[
                styles.contadorItem,
                motoboySelecionadoOk && exibirSucesso > 0 ? styles.contadorItemClicavel : null,
              ]}
              onPress={() => {
                if (motoboySelecionadoOk && exibirSucesso > 0) abrirConsultaSessao("sucesso");
              }}
              disabled={!motoboySelecionadoOk || exibirSucesso <= 0}
              accessibilityRole="button"
              accessibilityLabel={`Confirmados desta leitura: ${exibirSucesso}`}
            >
              <Ionicons name="checkmark-circle" size={18} color="#198754" />
              <Text style={styles.contadorItemText}>
                Sucesso: {motoboySelecionadoOk ? exibirSucesso : 0}
              </Text>
              {motoboySelecionadoOk && exibirSucesso > 0 ? (
                <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
              ) : null}
            </Pressable>
            <Pressable
              style={[
                styles.contadorItem,
                motoboySelecionadoOk && exibirTroca > 0 ? styles.contadorItemClicavel : null,
              ]}
              onPress={() => {
                if (motoboySelecionadoOk && exibirTroca > 0) abrirConsultaSessao("alterado");
              }}
              disabled={!motoboySelecionadoOk || exibirTroca <= 0}
              accessibilityRole="button"
              accessibilityLabel={`Trocas desta leitura: ${exibirTroca}`}
            >
              <Ionicons name="swap-horizontal" size={18} color="#0d6efd" />
              <Text style={styles.contadorItemText}>
                Troca: {motoboySelecionadoOk ? exibirTroca : 0}
              </Text>
              {motoboySelecionadoOk && exibirTroca > 0 ? (
                <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
              ) : null}
            </Pressable>
            {exibirNaoColetado > 0 ? (
              <Pressable
                style={[styles.contadorItem, styles.contadorItemClicavel]}
                onPress={() => abrirConsultaSessao("nao_coletado")}
                accessibilityRole="button"
                accessibilityLabel={`Não coletados desta leitura: ${exibirNaoColetado}`}
              >
                <Ionicons name="alert-circle" size={18} color="#856404" />
                <Text style={styles.contadorItemText}>Não coletado: {exibirNaoColetado}</Text>
                <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
              </Pressable>
            ) : null}
            {exibirErros > 0 ? (
              <Pressable
                style={[styles.contadorItem, styles.contadorItemClicavel]}
                onPress={() => abrirConsultaSessao("erro")}
                accessibilityRole="button"
                accessibilityLabel={`Erros desta leitura: ${exibirErros}`}
              >
                <Ionicons name="close-circle" size={18} color="#dc3545" />
                <Text style={styles.contadorItemText}>Erro: {exibirErros}</Text>
                <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
              </Pressable>
            ) : null}
          </View>
          {motoboySelecionadoOk && totalValidas > 0 ? (
            <View style={styles.servicoBadgesRow}>
              {(
                [
                  ["Shopee", contagensServico.Shopee],
                  ["ML", contagensServico.ML],
                  ["Avulso", contagensServico.Avulso],
                ] as const
              ).map(([nome, qtd]) => {
                const cv = coresBadgeServicoLabel(nome);
                return (
                  <ServicoCanalBadge
                    key={nome}
                    servico={nome === "ML" ? "Mercado Livre" : nome}
                    quantidade={qtd}
                    bg={cv.bg}
                    fg={cv.fg}
                  />
                );
              })}
            </View>
          ) : null}
          {destinoEhBase && motoboySelecionadoOk ? (
            <Text style={styles.vazioText}>
              Esta leitura vai para a base. A sessão em aberto vale só para motoboy.
            </Text>
          ) : null}
          {motoboySelecionadoOk && fluxoSessaoAtivo ? (
            <Text style={styles.vazioText}>
              {sessaoServidor.carregando
                ? "Buscando a leitura em aberto…"
                : sessaoServidor.erro
                  ? sessaoServidor.erro
                  : sessaoAbertaNoServidor
                    ? `Leitura em aberto no servidor: ${sessaoServidor.total} pacote(s).`
                    : "Não há leitura em aberto para este motoboy."}
            </Text>
          ) : null}
          {motoboySelecionadoOk ? (
            <TouchableOpacity
              style={[styles.btnLeiturasRemoverCard, loading && { opacity: 0.7 }]}
              onPress={abrirLeituras}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel={`Leituras ${totalLeiturasRemoviveis}, remover`}
            >
              <Text style={styles.btnLeiturasRemoverCardText}>
                Leituras ({totalLeiturasRemoviveis}) / Remover
              </Text>
              <Ionicons name="list-outline" size={20} color="#0F766E" />
            </TouchableOpacity>
          ) : null}
          <View
            style={[
              styles.ultimaCard,
              ultimaLeitura
                ? { borderColor: ultimaLeituraCores(ultimaLeitura.status).border }
                : null,
            ]}
          >
            <Text style={styles.ultimaTitulo}>Última leitura</Text>
            {motoboySelecionadoOk && ultimaLeitura ? (
              <>
                <Text style={styles.ultimaCodigo}>{textoCodigoLeitura(ultimaLeitura)}</Text>
                <Text
                  style={[
                    styles.ultimaStatus,
                    { color: ultimaLeituraCores(ultimaLeitura.status).fg, fontWeight: "600" },
                  ]}
                >
                  {labelResumoStatus(ultimaLeitura.status)}
                </Text>
              </>
            ) : (
              <Text style={styles.vazioText}>
                {motoboySelecionadoOk
                  ? temSessaoVisivel
                    ? "—"
                    : "Aguardando primeira leitura nesta sessão"
                  : "Selecione um destino para iniciar"}
              </Text>
            )}
          </View>
        </View>

        {loading && !cameraAtiva ? (
          <View style={styles.loadingOverlay}>
            <ActivityIndicator color="#fff" size="large" />
            <Text style={styles.loadingText}>Enviando…</Text>
          </View>
        ) : null}
      </ScrollView>
      </View>

      <Modal visible={cameraAtiva} animationType="slide" onRequestClose={fecharCamera}>
        {modoManual && podeDigitarManual ? (
          <View style={styles.modoManualWrap}>
            <Pressable
              onPress={() => setModoManual(false)}
              accessibilityLabel="Voltar para o modo de leitura"
              disabled={loading}
            >
              <Text style={[styles.linkManualText, { fontWeight: "600" }]}>
                ← Voltar para {modoLeitorFisico ? "o leitor físico" : "a câmera"}
              </Text>
            </Pressable>
            <Text style={styles.modoManualTitle}>Digitar código</Text>
            <Text style={styles.modoManualSubtitle}>
              {motoboyNome ? `${motoboyNome} · Lidos: ${totalValidas}` : "Quando a câmera não for possível"}
            </Text>
            {feedbackVisual ? renderFeedbackStrip("main") : null}
            <TextInput
              style={styles.input}
              placeholder="Código da saída"
              placeholderTextColor={colors.placeholder}
              value={codigoInput}
              onChangeText={setCodigoInput}
              autoCapitalize="characters"
              autoCorrect={false}
              editable={!loading && motoboySelecionadoOk && podeLerSaida}
              autoFocus
              onSubmitEditing={() => void handleRegistrarManual()}
            />
            <TouchableOpacity
              style={[styles.btnPrimary, loading && styles.btnDisabled]}
              onPress={() => void handleRegistrarManual()}
              disabled={loading || !motoboySelecionadoOk || !podeLerSaida}
            >
              {loading ? (
                <ActivityIndicator color={colors.primaryContrast} size="small" />
              ) : (
                <Text style={styles.btnTextPrimary}>Confirmar</Text>
              )}
            </TouchableOpacity>
            {renderAvulsoAcoes({
              selectStyle: [styles.btnAvulsoFooter, { marginTop: 12 }, loading && styles.btnDisabled],
              launchStyle: [styles.linkManual, { marginTop: 8 }],
              selectTextStyle: styles.btnAvulsoFooterText,
              launchTextStyle: styles.linkManualText,
            })}
            <TouchableOpacity
              style={styles.linkManual}
              onPress={() => setModoManual(false)}
              disabled={loading}
            >
              <Text style={styles.linkManualText}>
                ← Usar {modoLeitorFisico ? "leitor físico" : "câmera"}
              </Text>
            </TouchableOpacity>
          </View>
        ) : modoLeitorFisico ? (
          <PhysicalScannerInput
            active={cameraAtiva && modoLeitorFisico && !modoManual && !holdScannerCamera}
            disabled={loading || confirmandoLeitura || !!conflito || !!conflitoDiaAnterior}
            title="Leitor físico de saídas"
            subtitle={`${motoboyNome || "Destino não selecionado"} · Lidos: ${totalValidas}`}
            onClose={fecharCamera}
            onScan={(codigo) => processarLeitura(codigo, "leitor")}
          >
            {feedbackVisual ? renderFeedbackStrip("main") : null}
            <TouchableOpacity
              style={[styles.btnAvulsoGhost, { marginTop: 12 }, loading && styles.btnDisabled]}
              onPress={abrirLeituras}
              disabled={loading}
            >
              <Text style={styles.btnAvulsoGhostText}>
                Leituras ({totalLeiturasRemoviveis})
              </Text>
            </TouchableOpacity>
            {renderAvulsoAcoes({
              selectStyle: [styles.btnAvulsoFooter, loading && styles.btnDisabled],
              launchStyle: styles.linkManual,
              selectTextStyle: styles.btnAvulsoFooterText,
              launchTextStyle: styles.linkManualText,
            })}
            {podeDigitarManual ? (
              <TouchableOpacity
                style={styles.linkManual}
                onPress={() => setModoManual(true)}
                disabled={loading}
              >
                <Text style={styles.linkManualText}>Digitar código manualmente</Text>
              </TouchableOpacity>
            ) : null}
          </PhysicalScannerInput>
        ) : (
          <View style={styles.cameraModalOverlay}>
            <View style={styles.cameraHeader}>
              <View style={styles.cameraHeaderRow}>
                <Pressable onPress={fecharCamera} accessibilityLabel="Fechar câmera">
                  <Text style={styles.cameraBackText}>← Fechar</Text>
                </Pressable>
                <View style={styles.cameraMeta}>
                  <Text style={styles.cameraMetaLine} numberOfLines={1}>
                    {motoboyNome || "—"}
                  </Text>
                  <Text style={styles.cameraMetaMuted}>
                    Lidos: {totalValidas} · Sucesso: {totalSucesso} · Troca: {totalAlterado}
                  </Text>
                </View>
              </View>
            </View>

            {feedbackVisual ? renderFeedbackStrip("camera") : null}

            {!permission ? (
              <View style={[styles.cameraModalOverlay, { justifyContent: "center", alignItems: "center" }]}>
                <Text style={[styles.permissionText, { color: "#fff" }]}>Carregando permissões…</Text>
              </View>
            ) : !permission.granted ? (
              <View
                style={[
                  styles.cameraModalOverlay,
                  { justifyContent: "center", alignItems: "center", padding: 24 },
                ]}
              >
                <Text style={[styles.permissionText, { color: "#fff" }]}>
                  Permita o uso da câmera para escanear.
                </Text>
                <TouchableOpacity style={styles.btnPrimary} onPress={() => void requestPermission()}>
                  <Text style={styles.btnTextPrimary}>Permitir câmera</Text>
                </TouchableOpacity>
                {renderAvulsoAcoes({
                  selectStyle: [styles.btnAvulsoFooter, { marginTop: 12, alignSelf: "stretch" }, loading && styles.btnDisabled],
                  launchStyle: styles.linkManualWhite,
                  selectTextStyle: styles.btnAvulsoFooterText,
                  launchTextStyle: styles.linkManualTextWhite,
                })}
                {podeDigitarManual ? (
                  <TouchableOpacity
                    style={styles.linkManualWhite}
                    onPress={() => setModoManual(true)}
                    disabled={loading}
                  >
                    <Text style={styles.linkManualTextWhite}>Digitar código manualmente</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            ) : holdScannerCamera ? (
              <View style={[StyleSheet.absoluteFill, { backgroundColor: "#000" }]} />
            ) : (
              <>
                <CameraView
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  barcodeScannerSettings={{
                    barcodeTypes: BARCODE_TYPES,
                  }}
                  onBarcodeScanned={loading || !motoboyId ? undefined : handleBarcodeScanned}
                />
                <View
                  style={{
                    ...StyleSheet.absoluteFillObject,
                    justifyContent: "center",
                    alignItems: "center",
                    paddingBottom: opcoesCameraAbertas ? 200 : 120,
                  }}
                  pointerEvents="none"
                >
                  <ScanFrameOverlay wrapStyle={{}} />
                </View>
                {loading ? (
                  <View style={styles.cameraSending} pointerEvents="none">
                    <ActivityIndicator color="#fff" size="small" />
                  </View>
                ) : null}
                <View style={styles.cameraFooter}>
                  <View style={styles.cameraContadorRow} pointerEvents="none">
                    <View style={[styles.cameraContadorBadge, styles.badgeShopeeCam]}>
                      <Text style={styles.cameraContadorNum}>{contagensServico.Shopee}</Text>
                      <Text style={styles.cameraContadorLabel}>Shopee</Text>
                    </View>
                    <View style={[styles.cameraContadorBadge, styles.badgeMlCam]}>
                      <Text style={[styles.cameraContadorNum, styles.badgeMlCamText]}>
                        {contagensServico.ML}
                      </Text>
                      <Text style={[styles.cameraContadorLabel, styles.badgeMlCamText]}>ML</Text>
                    </View>
                    <View style={[styles.cameraContadorBadge, styles.badgeAvulsoCam]}>
                      <Text style={styles.cameraContadorNum}>{contagensServico.Avulso}</Text>
                      <Text style={styles.cameraContadorLabel}>Avulso</Text>
                    </View>
                  </View>
                  <View style={styles.cameraFooterBox} pointerEvents="none">
                    <Text style={styles.cameraFooterLabel}>Última leitura</Text>
                    {ultimaLeitura ? (
                      <Text style={styles.cameraFooterCodigo} numberOfLines={1}>
                        {textoCodigoLeitura(ultimaLeitura)}
                        <Text style={styles.cameraFooterStatus}>
                          {" · "}
                          {labelResumoStatus(ultimaLeitura.status)}
                        </Text>
                      </Text>
                    ) : (
                      <Text style={styles.cameraFooterStatus}>Aguardando primeiro código…</Text>
                    )}
                  </View>
                  {conferenciaHabilitada ? (
                    <TouchableOpacity
                      style={[
                        styles.btnConfirmarLeitura,
                        (confirmandoLeitura || leituraJaFinalizada || !pendenciaConfirmacao) &&
                          styles.btnDisabled,
                      ]}
                      onPress={() => void handleConfirmarLeitura()}
                      disabled={confirmandoLeitura || leituraJaFinalizada || !pendenciaConfirmacao}
                      accessibilityLabel={
                        leituraJaFinalizada ? "Leitura finalizada" : "Finalizar leitura"
                      }
                      accessibilityRole="button"
                    >
                      {confirmandoLeitura ? (
                        <ActivityIndicator color={colors.primaryContrast} />
                      ) : (
                        <Text style={styles.btnConfirmarLeituraText}>
                          {leituraJaFinalizada ? "Leitura finalizada" : "Finalizar leitura"}
                        </Text>
                      )}
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity
                    style={[styles.btnAvulsoGhost, loading && styles.btnDisabled]}
                    onPress={abrirLeituras}
                    disabled={loading}
                    accessibilityLabel={`Leituras ${totalLeiturasRemoviveis}`}
                    accessibilityRole="button"
                  >
                    <Text style={styles.btnAvulsoGhostText}>
                      Leituras ({totalLeiturasRemoviveis})
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.cameraMaisOpcoesToggle}
                    onPress={() => setOpcoesCameraAbertas((v) => !v)}
                    accessibilityLabel={
                      opcoesCameraAbertas ? "Ocultar mais opções" : "Mostrar mais opções"
                    }
                    accessibilityRole="button"
                  >
                    <Text style={styles.cameraMaisOpcoesText}>
                      {opcoesCameraAbertas ? "Menos opções" : "Mais opções"}
                    </Text>
                    <Ionicons
                      name={opcoesCameraAbertas ? "chevron-up" : "chevron-down"}
                      size={16}
                      color="rgba(255,255,255,0.88)"
                    />
                  </TouchableOpacity>
                  {opcoesCameraAbertas ? (
                    <>
                      {renderAvulsoAcoes({
                        selectStyle: [styles.btnAvulsoGhost, loading && styles.btnDisabled],
                        launchStyle: styles.linkManualWhite,
                        selectTextStyle: styles.btnAvulsoGhostText,
                        launchTextStyle: styles.linkManualTextWhite,
                      })}
                      {podeDigitarManual ? (
                        <TouchableOpacity
                          style={styles.linkManualWhite}
                          onPress={() => setModoManual(true)}
                          disabled={loading}
                          accessibilityLabel="Digitar código manualmente"
                        >
                          <Text style={styles.linkManualTextWhite}>Digitar código manualmente</Text>
                        </TouchableOpacity>
                      ) : null}
                    </>
                  ) : null}
                </View>
              </>
            )}
          </View>
        )}
      </Modal>

      <Modal
        visible={modalSelecaoMotoboyVisible}
        transparent
        animationType="slide"
        onRequestClose={fecharSeletorDestino}
      >
        <KeyboardAvoidingView
          style={styles.pickerOverlay}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
        <Pressable style={styles.pickerOverlay} onPress={fecharSeletorDestino}>
          <Pressable style={styles.pickerSheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.pickerTitle}>
              {basesQueEntregam.length ? "Escolher destino" : "Escolher motoboy"}
            </Text>
            <TextInput
              style={styles.pickerSearch}
              placeholder="Buscar destino"
              placeholderTextColor={colors.placeholder}
              value={buscaDestino}
              onChangeText={setBuscaDestino}
              autoCorrect={false}
              autoCapitalize="none"
              accessibilityLabel="Buscar destino"
            />
            <ScrollView keyboardShouldPersistTaps="handled">
              {nenhumDestinoEncontrado ? (
                <Text style={[styles.vazioText, { paddingVertical: 16 }]}>Nenhum destino encontrado.</Text>
              ) : null}
              {!buscandoDestino && motoboys.length === 0 ? (
                <Text style={[styles.vazioText, { paddingVertical: 16 }]}>Nenhum motoboy disponível.</Text>
              ) : null}
              {motoboysFiltrados.length ? (
                <View>
                  <TouchableOpacity
                    style={styles.pickerGroupToggle}
                    onPress={() =>
                      setGruposDestinoExpandidos((prev) => ({ ...prev, motoboys: !prev.motoboys }))
                    }
                    accessibilityRole="button"
                    accessibilityState={{ expanded: motoboysGrupoAberto }}
                    accessibilityLabel={`Motoboys, ${motoboysFiltrados.length}`}
                    disabled={buscandoDestino}
                  >
                    <View style={styles.pickerGroupHeading}>
                      <View style={styles.pickerGroupBadge}>
                        <Text style={styles.pickerGroupBadgeText}>Motoboys</Text>
                      </View>
                      <Text style={styles.pickerGroupCount}>{motoboysFiltrados.length}</Text>
                    </View>
                    <Ionicons
                      name={motoboysGrupoAberto ? "chevron-up" : "chevron-down"}
                      size={20}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                  {motoboysGrupoAberto
                    ? motoboysFiltrados.map((m) => {
                        const ativo = destinoTipo === "motoboy" && motoboyId === m.id_motoboy;
                        return (
                          <TouchableOpacity
                            key={`m:${m.id_motoboy}`}
                            style={[styles.pickerItem, ativo && styles.pickerItemActive]}
                            onPress={() => aplicarMotoboySelecionado(m)}
                            accessibilityState={{ selected: ativo }}
                          >
                            <Text style={styles.pickerItemText}>{m.nome}</Text>
                            {ativo ? <Text style={styles.pickerItemSub}>Selecionado</Text> : null}
                          </TouchableOpacity>
                        );
                      })
                    : null}
                </View>
              ) : null}
              {basesFiltradas.length ? (
                <View>
                  <TouchableOpacity
                    style={styles.pickerGroupToggle}
                    onPress={() =>
                      setGruposDestinoExpandidos((prev) => ({ ...prev, bases: !prev.bases }))
                    }
                    accessibilityRole="button"
                    accessibilityState={{ expanded: basesGrupoAberto }}
                    accessibilityLabel={`Bases que entregam, ${basesFiltradas.length}`}
                    disabled={buscandoDestino}
                  >
                    <View style={styles.pickerGroupHeading}>
                      <View style={styles.pickerGroupBadge}>
                        <Text style={styles.pickerGroupBadgeText}>Bases que entregam</Text>
                      </View>
                      <Text style={styles.pickerGroupCount}>{basesFiltradas.length}</Text>
                    </View>
                    <Ionicons
                      name={basesGrupoAberto ? "chevron-up" : "chevron-down"}
                      size={20}
                      color={colors.textSecondary}
                    />
                  </TouchableOpacity>
                  {basesGrupoAberto
                    ? basesFiltradas.map((b) => {
                        const ativo = destinoTipo === "base" && motoboyId === b.id_base;
                        return (
                          <TouchableOpacity
                            key={`b:${b.id_base}`}
                            style={[styles.pickerItem, ativo && styles.pickerItemActive]}
                            onPress={() => aplicarBaseSelecionada(b)}
                            accessibilityState={{ selected: ativo }}
                          >
                            <Text style={styles.pickerItemText}>{b.base}</Text>
                            {ativo ? <Text style={styles.pickerItemSub}>Selecionado</Text> : null}
                          </TouchableOpacity>
                        );
                      })
                    : null}
                </View>
              ) : null}
            </ScrollView>
            <TouchableOpacity style={styles.pickerClose} onPress={fecharSeletorDestino}>
              <Text style={styles.pickerCloseText}>Cancelar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      <AvulsoLancamentoModal
        visible={avulsoModalVisible}
        loading={loading}
        exigeFoto={avulsoExigeFoto}
        permitirFotos={avulsoPermitirFotos}
        source="saidas"
        contextoCampos="SAIDA_AVULSO"
        modoExcepcional={exigeSelecaoAvulso}
        onClose={() => setAvulsoModalVisible(false)}
        onConfirm={handleLancarAvulso}
      />

      <AvulsoSelecionarModal
        visible={avulsoSelecionarVisible}
        loading={loading}
        onClose={() => setAvulsoSelecionarVisible(false)}
        onSelect={handleSelecionarAvulso}
      />

      <Modal visible={!!conflito} transparent animationType="fade" onRequestClose={handleCancelarTroca}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Trocar entregador?</Text>
            <View style={styles.modalCodigoBox}>
              <Text style={styles.modalCodigoLabel}>Código</Text>
              <Text style={styles.modalCodigoValor}>{conflito?.codigo ?? "—"}</Text>
            </View>
            <View style={styles.modalRow}>
              <Text style={styles.modalRowLabel}>Entregador atual</Text>
              <Text style={styles.modalRowValue}>{conflito?.entregadorAtual ?? "—"}</Text>
            </View>
            <View style={styles.modalRow}>
              <Text style={styles.modalRowLabel}>Novo entregador</Text>
              <Text style={styles.modalRowValue}>{conflito?.novoEntregador ?? "—"}</Text>
            </View>
            <View style={styles.modalRow}>
              <Text style={styles.modalRowLabel}>Registrado por</Text>
              <Text style={styles.modalRowValue}>{conflito?.usuarioRegistro ?? "—"}</Text>
            </View>
            <Text style={styles.modalHint}>
              A saída já está em rota com outro destino. Confirme para vincular ao destino selecionado.
            </Text>
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalBtnCancel}
                onPress={handleCancelarTroca}
                disabled={confirmandoTroca}
              >
                <Text style={styles.modalBtnCancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalBtnPrimary}
                onPress={() => void handleConfirmarTroca()}
                disabled={confirmandoTroca}
              >
                {confirmandoTroca ? (
                  <ActivityIndicator size="small" color={colors.primaryContrast} />
                ) : (
                  <Text style={styles.modalBtnPrimaryText}>Trocar entregador</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={!!conflitoDiaAnterior}
        transparent
        animationType="fade"
        onRequestClose={handleCancelarDiaAnterior}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Pedido já lido em data anterior</Text>
            <Text style={styles.modalMessage}>
              Este pedido já foi lido em {formatDatePtBr(conflitoDiaAnterior?.dataAnterior ?? "")} para{" "}
              {conflitoDiaAnterior?.destinoTipo === "base" ? "a base" : "o motoboy"}{" "}
              {conflitoDiaAnterior?.motoboyNome ?? "o destino"}.
              {"\n\n"}
              Deseja confirmar que ele está saindo novamente para entrega hoje?
            </Text>
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtnCancel} onPress={handleCancelarDiaAnterior} disabled={confirmandoDiaAnterior}>
                <Text style={styles.modalBtnCancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtnPrimary} onPress={handleConfirmarDiaAnterior} disabled={confirmandoDiaAnterior}>
                {confirmandoDiaAnterior ? (
                  <ActivityIndicator color={colors.primaryContrast} />
                ) : (
                  <Text style={styles.modalBtnPrimaryText}>Confirmar saída hoje</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}
