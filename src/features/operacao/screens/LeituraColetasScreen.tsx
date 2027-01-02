import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  Platform,
  KeyboardAvoidingView,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useNavigation, useRoute } from "@react-navigation/native";
import type { RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { CameraView, useCameraPermissions } from "expo-camera";
import type { BarcodeScanningResult } from "expo-camera";
import { useThemeColors } from "../../../theme/colors";
import { formatApiError, parseApiDetailObject } from "../../../utils/formatApiError";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import { useAuthStore } from "../../../store/authStore";
import { usePhotoCaptureStore } from "../../../store/photoCaptureStore";
import {
  ownerEntityArticle,
  ownerEntityLabel,
  ownerEntityLabelLower,
  trabalhaComSellers,
} from "../../../utils/ownerLabels";
import {
  effectiveAvulsoExigeFoto,
  effectiveAvulsoPermitirFotos,
  effectivePodeDigitarCodigoManual,
  effectivePodeCriarAvulsoColeta,
  effectivePodeLerColeta,
  isAdminOperadorRole,
  isStaffOperacaoRole,
  permiteLeituraColeta,
  permiteManualColeta,
} from "../../../utils/role";
import { playSound } from "../../../utils/sound";
import {
  consultarResumoBaseColeta,
  consultarSituacaoColetas,
  iniciarColetaOperacional,
  liberarParticipacaoColeta,
  lancarAvulsoColeta,
  obterConfigColetaOperacional,
  transferirBaseColeta,
  type ColetaOperacionalConfig,
  type ServicoColeta,
  type SituacaoBaseColeta,
  type TotaisColetaBase,
} from "../coletasApi";
import { listarBasesAtivas, type BaseItem } from "../basesApi";
import { schemaCamposAvulso, type AvulsoCampoSchema } from "../saidasApi";
import { isOnline } from "../../../services/outbox/networkStatus";
import {
  baseTemFinalizarColetaAberto,
  baseTemVolumeColetaPendente,
  enqueueColetaAvulso,
  enqueueColetaFinalizar,
  enqueueColetaLeitura,
  enqueueColetaQuantidades,
  unbumpTotais,
} from "../../../services/outbox/coletaOutboxService";
import {
  emptyBaseLocalState,
  snapshotDoDiaAtual,
  useColetaDaySnapshotStore,
  type ColetaDaySnapshot,
} from "../../../store/coletaDaySnapshotStore";
import { useOutboxStore } from "../../../store/outboxStore";
import {
  useColetaTransferPendingStore,
  type ColetaTransferPending,
} from "../../../store/coletaTransferPendingStore";
import ColetaSituacaoBadge from "../components/ColetaSituacaoBadge";
import ServicoCanalBadge from "../components/ServicoCanalBadge";
import { basesParaSeletorColeta, hojeOperacaoLocal, ontemOperacaoLocal, labelGrupoSeletorColeta, situacaoColetaBadgeColors } from "../utils/coletaSituacaoUi";
import { deveReabrirParticipacaoNaBase, statusAposFinalizarLocal } from "../utils/coletaReabertura";
import type { ColetaStatusFiltro } from "../utils/coletaSituacaoUi";
import {
  clientePermiteLancamentoColeta,
  MSG_FORA_AGENDA_COLETA,
} from "../utils/pendentesPeriodoColeta";
import type { ColetasFluxoParamList } from "../../../navigation/staffStackTypes";
import * as Haptics from "expo-haptics";
import { ScanFrameOverlay } from "../components/ScanFrameOverlay";
import { listarCategoriasG, type CategoriaG } from "../pacoteGApi";
import AvulsoLancamentoModal from "../components/AvulsoLancamentoModal";
import ColetaImportModal from "../components/ColetaImportModal";
import PhysicalScannerInput from "../components/PhysicalScannerInput";
import { classifyCodigoParaOperacao, type ClassifyCodigoOperacaoResult } from "../parseCodigoQr";
import {
  getNavigationOptions,
  openNavigationByAddress,
  type NavigationApp,
} from "../../entregas/utils/externalNavigation";
import DateTimePicker, { type DateTimePickerEvent } from "@react-native-community/datetimepicker";

type StatusLeitura = "pendente" | "enviado" | "duplicado" | "erro" | "removido";

interface UltimaLeituraLocal {
  codigo: string;
  servico: ServicoColeta;
  status: StatusLeitura;
}

const TOTAIS_VAZIOS: TotaisColetaBase = { total: 0, shopee: 0, mercado_livre: 0, avulso: 0 };

type FeedbackTipo = "sucesso" | "duplicado" | "erro" | "info" | "aviso";

interface FeedbackVisual {
  tipo: FeedbackTipo;
  mensagem: string;
  codigo?: string;
}

const BARCODE_TYPES: import("expo-camera").BarcodeType[] = [
  "qr",
];

const SCAN_DEBOUNCE_MS = 1500;
const recentCodes = new Map<string, number>();
const FEEDBACK_MS = 1100;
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

interface ClassifyResult {
  ok: boolean;
  servico?: ServicoColeta;
  codigo?: string;
  qr_payload_raw?: string;
  motivo?: string;
}

function classifyCodigo(rawInput: string): ClassifyResult {
  const r: ClassifyCodigoOperacaoResult = classifyCodigoParaOperacao(rawInput);
  if (!r.ok) {
    return { ok: false, motivo: r.motivo };
  }
  const serv = r.servico as ServicoColeta;
  if (serv !== "Shopee" && serv !== "Mercado Livre" && serv !== "Avulso") {
    return { ok: true, servico: "Avulso", codigo: r.codigo, qr_payload_raw: r.qr_payload_raw };
  }
  return { ok: true, servico: serv, codigo: r.codigo, qr_payload_raw: r.qr_payload_raw };
}

export default function LeituraColetasScreen() {
  const navigation = useNavigation<NativeStackNavigationProp<ColetasFluxoParamList>>();
  const route = useRoute<RouteProp<ColetasFluxoParamList, "LeituraColetas"> | RouteProp<{ Coletas: undefined }, "Coletas">>();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const currentUser = useAuthStore((s) => s.currentUser);
  /** JWT usa `uid`; `id` só como fallback legado. */
  const currentUserId = useMemo(() => {
    const raw = currentUser?.uid ?? currentUser?.id;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw;
    if (typeof raw === "string" && raw.trim() && Number.isFinite(Number(raw))) {
      return Number(raw);
    }
    return null;
  }, [currentUser?.id, currentUser?.uid]);
  const photoCaptureActive = usePhotoCaptureStore((s) => s.hardwareBusy);
  const pendingSelectRef = useRef<{ baseId?: number; baseNome?: string } | null>(null);
  /** Evita /situacao atrasada regredir base importada de Coletada → Pendente. */
  const stickyImportStatusRef = useRef<{
    baseId?: number;
    baseNome?: string;
    dataOperacao: string;
    status: SituacaoBaseColeta["status"];
    id_execucao?: number | null;
    total?: number;
    shopee?: number;
    mercado_livre?: number;
    avulso?: number;
  } | null>(null);
  const [permission, requestPermission] = useCameraPermissions();
  const [bases, setBases] = useState<BaseItem[]>([]);
  const [base, setBase] = useState("");
  const routeParamsIniciais =
    "params" in route
      ? (route.params as { baseId?: number; baseNome?: string; dataOperacao?: string } | undefined)
      : undefined;
  const dataOpParam = (routeParamsIniciais?.dataOperacao || "").slice(0, 10);
  const [dataOperacao, setDataOperacao] = useState(() => {
    const hoje = hojeOperacaoLocal();
    if (dataOpParam && dataOpParam < hoje) return dataOpParam;
    return hoje;
  });
  const dataOperacaoRef = useRef(dataOperacao);
  dataOperacaoRef.current = dataOperacao;
  /** Dia operacional da lista `bases` em memória — evita bip offline em outro dataOperacao. */
  const basesDataOperacaoRef = useRef(dataOperacao);
  const isRetroativo = dataOperacao < hojeOperacaoLocal();
  const [manualAcrescentar, setManualAcrescentar] = useState(false);
  const [modalRetroativoVisible, setModalRetroativoVisible] = useState(false);
  const [retroativoDataDraft, setRetroativoDataDraft] = useState(() => {
    const [y, m, d] = ontemOperacaoLocal().split("-").map(Number);
    return new Date(y, m - 1, d);
  });
  const [showRetroativoDatePicker, setShowRetroativoDatePicker] = useState(Platform.OS === "ios");
  const [retroativoBaseId, setRetroativoBaseId] = useState<number | null>(null);
  const [situacaoPorBaseId, setSituacaoPorBaseId] = useState<Record<number, SituacaoBaseColeta>>({});
  const [situacaoPorNome, setSituacaoPorNome] = useState<Record<string, SituacaoBaseColeta>>({});
  const [carregandoBases, setCarregandoBases] = useState(false);
  const [modalBaseVisible, setModalBaseVisible] = useState(false);
  const [modalNavegarVisible, setModalNavegarVisible] = useState(false);
  const [gruposExpandidos, setGruposExpandidos] = useState<Record<ColetaStatusFiltro, boolean>>({
    pendente: true,
    em_coleta: true,
    sem_volume: true,
    coletado: false,
  });
  const [codigoInput, setCodigoInput] = useState("");
  const [totaisColeta, setTotaisColeta] = useState<TotaisColetaBase>(TOTAIS_VAZIOS);
  /** Contador só desta sessão de leitura (câmera / leitor físico). */
  const [totaisSessao, setTotaisSessao] = useState<TotaisColetaBase>(TOTAIS_VAZIOS);
  const [ultimaLeitura, setUltimaLeitura] = useState<UltimaLeituraLocal | null>(null);
  const [codigosSessao, setCodigosSessao] = useState<Set<string>>(() => new Set());
  const [loading, setLoading] = useState(false);
  const [resumoLoading, setResumoLoading] = useState(false);
  const [cameraAtiva, setCameraAtiva] = useState(false);
  const [modoLeitorFisico, setModoLeitorFisico] = useState(false);
  const [modoManual, setModoManual] = useState(false);
  const [opcoesCameraAbertas, setOpcoesCameraAbertas] = useState(false);
  const [avulsoModalVisible, setAvulsoModalVisible] = useState(false);
  const [importModalVisible, setImportModalVisible] = useState(false);
  /** PRD-020.1: true = foto fica local e entra na outbox. */
  const [avulsoDeferUpload, setAvulsoDeferUpload] = useState(false);
  const holdScannerCamera = avulsoModalVisible || photoCaptureActive;
  const [configColeta, setConfigColeta] = useState<ColetaOperacionalConfig | null>(null);
  const [quantidadesVisible, setQuantidadesVisible] = useState(false);
  const [categoriasG, setCategoriasG] = useState<CategoriaG[]>([]);
  const [gQtd, setGQtd] = useState<Record<string, string>>({});
  const [gAberto, setGAberto] = useState(false);
  const [quantidadeShopee, setQuantidadeShopee] = useState("0");
  const [quantidadeFlex, setQuantidadeFlex] = useState("0");
  const [quantidadeAvulso, setQuantidadeAvulso] = useState("0");
  const [semVolume, setSemVolume] = useState(false);
  const [feedbackVisual, setFeedbackVisual] = useState<FeedbackVisual | null>(null);
  const scanLocked = useRef(false);
  const feedbackClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cameraPausadaPorLeituras = useRef(false);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { padding: 24, paddingBottom: 48 },
        feedbackStrip: {
          borderRadius: 12,
          borderWidth: 1,
          paddingVertical: 10,
          paddingHorizontal: 12,
          marginBottom: 14,
        },
        feedbackTitulo: { fontSize: 14, fontWeight: "700" },
        feedbackCodigo: { fontSize: 13, fontWeight: "600", marginTop: 4 },
        cameraFeedbackAbs: {
          position: "absolute",
          top: insets.top + 92,
          left: 16,
          right: 16,
          zIndex: 12,
          borderRadius: 12,
          borderWidth: 1,
          paddingVertical: 10,
          paddingHorizontal: 12,
        },
        description: { fontSize: 15, color: colors.textSecondary, marginBottom: 16 },
        badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 },
        badge: {
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 999,
          backgroundColor: colors.backgroundCard,
        },
        badgeText: { fontSize: 13, color: colors.textSecondary },
        baseBlock: {
          borderRadius: 14,
          padding: 16,
          backgroundColor: colors.backgroundCard,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          marginBottom: 16,
        },
        baseBadge: {
          alignSelf: "flex-start",
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: "rgba(20, 184, 166, 0.14)",
          marginBottom: 10,
        },
        baseBadgeText: {
          fontSize: 11,
          fontWeight: "700",
          color: "#0F766E",
          textTransform: "uppercase",
        },
        baseLabel: { fontSize: 12, color: colors.textSecondary, marginBottom: 6, fontWeight: "600" },
        baseNome: { fontSize: 22, fontWeight: "800", color: colors.text, marginBottom: 12 },
        baseCta: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: 12,
          backgroundColor: "rgba(20, 184, 166, 0.12)",
          borderWidth: 1,
          borderColor: "#14B8A6",
        },
        baseCtaText: { fontSize: 15, fontWeight: "600", color: "#0F766E", flex: 1 },
        baseHint: {
          fontSize: 14,
          color: colors.textSecondary,
          marginBottom: 12,
          lineHeight: 20,
        },
        enderecoTexto: {
          fontSize: 14,
          color: colors.textSecondary,
          lineHeight: 20,
          marginBottom: 10,
        },
        atualizarLink: {
          fontSize: 13,
          color: colors.primary,
          fontWeight: "600",
        },
        infoCard: {
          marginTop: 8,
          padding: 16,
          borderRadius: 12,
          backgroundColor: colors.backgroundCard,
        },
        infoTitle: { fontSize: 15, fontWeight: "600", color: colors.text, marginBottom: 4 },
        infoText: { fontSize: 14, color: colors.textSecondary },
        label: { fontSize: 14, color: colors.textSecondary, marginBottom: 6 },
        input: {
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 10,
          paddingHorizontal: 14,
          paddingVertical: 10,
          fontSize: 16,
          color: colors.text,
          marginBottom: 12,
        },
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
          paddingBottom: Math.max(18, insets.bottom + 12),
          maxHeight: "88%",
        },
        pickerTitle: { fontSize: 17, fontWeight: "700", color: colors.text, marginBottom: 12 },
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
        },
        pickerGroupBadgeText: {
          fontSize: 12,
          fontWeight: "800",
        },
        pickerGroupCount: {
          fontSize: 13,
          fontWeight: "700",
          color: colors.textSecondary,
          minWidth: 22,
          textAlign: "center",
        },
        navegarBtn: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.background,
          marginBottom: 4,
        },
        navegarBtnText: {
          fontSize: 15,
          fontWeight: "700",
          color: colors.primary,
        },
        navSheetOption: {
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingVertical: 14,
          paddingHorizontal: 14,
          borderRadius: 12,
          marginBottom: 8,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.inputBackground,
        },
        navSheetOptionText: {
          fontSize: 16,
          fontWeight: "600",
          color: colors.text,
          flex: 1,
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
          borderColor: "#14B8A6",
          backgroundColor: "rgba(20, 184, 166, 0.12)",
        },
        pickerItemTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 },
        pickerItemText: { fontSize: 16, color: colors.text, fontWeight: "600", flex: 1 },
        pickerItemSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
        situacaoRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 },
        pickerClose: {
          alignSelf: "stretch",
          alignItems: "center",
          paddingVertical: 14,
          marginTop: 4,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.border,
        },
        pickerCloseText: { fontSize: 15, color: colors.primary, fontWeight: "700" },
        quantityScrollContent: { paddingBottom: 8, gap: 4 },
        keyboardAvoid: { flex: 1, justifyContent: "flex-end" },
        row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 12 },
        btnPrimary: {
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderRadius: 10,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
        },
        btnSecondary: {
          paddingHorizontal: 16,
          paddingVertical: 12,
          borderRadius: 10,
          backgroundColor: colors.backgroundCard,
          alignItems: "center",
          justifyContent: "center",
        },
        btnOutline: {
          paddingVertical: 14,
          paddingHorizontal: 16,
          borderRadius: 10,
          borderWidth: 1.5,
          borderColor: colors.primary,
          backgroundColor: "transparent",
          alignItems: "center",
          justifyContent: "center",
        },
        btnTextPrimary: { color: colors.primaryContrast, fontSize: 15, fontWeight: "600" },
        btnTextSecondary: { color: colors.text, fontSize: 15, fontWeight: "500" },
        btnTextOutline: { color: colors.primary, fontSize: 15, fontWeight: "600" },
        cameraCta: {
          paddingVertical: 16,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 16,
        },
        cameraCtaText: { color: colors.primaryContrast, fontSize: 16, fontWeight: "700", textAlign: "center" },
        cameraCtaTextCompact: { fontSize: 12, lineHeight: 14 },
        registrarPacotesBlock: { marginBottom: 14, gap: 10 },
        sectionTitleHome: {
          color: colors.textSecondary,
          fontSize: 12,
          fontWeight: "800",
          letterSpacing: 0.6,
          textTransform: "uppercase",
          marginBottom: 4,
        },
        scanChoicePrimary: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 10,
          backgroundColor: colors.primary,
          borderRadius: 14,
          paddingVertical: 16,
          paddingHorizontal: 16,
        },
        scanChoiceRowSecondary: { flexDirection: "row", gap: 10 },
        scanChoiceHalf: { flex: 1, minHeight: 56 },
        outrasAcoesCard: {
          backgroundColor: colors.backgroundCard,
          borderRadius: 16,
          padding: 14,
          marginBottom: 14,
          borderWidth: 1,
          borderColor: colors.border,
          gap: 4,
        },
        outrasAcoesRow: {
          flexDirection: "row",
          alignItems: "center",
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        },
        outrasAcoesTitle: { color: colors.text, fontSize: 15, fontWeight: "700" },
        outrasAcoesSub: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
        sairColetaBtn: {
          flexDirection: "row",
          alignItems: "center",
          backgroundColor: colors.backgroundCard,
          borderRadius: 16,
          paddingVertical: 14,
          paddingHorizontal: 14,
          marginBottom: 14,
          borderWidth: 1,
          borderColor: colors.border,
          gap: 10,
        },
        sairColetaTitle: { color: colors.text, fontSize: 15, fontWeight: "700" },
        sairColetaSub: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
        scanChoiceRow: { flexDirection: "row", alignItems: "stretch", gap: 10, marginBottom: 16 },
        scanChoiceRowCompact: { gap: 6 },
        scanChoice: {
          flex: 1,
          minHeight: 82,
          paddingVertical: 14,
          paddingHorizontal: 10,
          borderRadius: 12,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        scanChoiceCompact: {
          minHeight: 72,
          paddingVertical: 10,
          paddingHorizontal: 4,
          gap: 4,
        },
        scanChoiceOutline: {
          backgroundColor: colors.backgroundCard,
          borderWidth: 1.5,
          borderColor: colors.primary,
        },
        scanChoiceOutlineText: { color: colors.primary, fontSize: 14, fontWeight: "700", textAlign: "center" },
        scanChoiceOutlineTextCompact: { fontSize: 11, lineHeight: 13 },
        quantityRow: { flexDirection: "row", gap: 8, marginTop: 14 },
        quantityField: { flex: 1 },
        quantityLabel: { color: colors.textSecondary, fontSize: 12, fontWeight: "700", marginBottom: 5 },
        quantityInput: {
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.inputBackground,
          color: colors.text,
          borderRadius: 10,
          padding: 11,
          textAlign: "center",
          fontSize: 17,
        },
        gToggle: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingVertical: 10,
        },
        gToggleText: { fontSize: 15, fontWeight: "700", color: colors.text },
        gLinha: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
        gNome: { width: 56, fontSize: 14, fontWeight: "700", color: colors.text },
        gInput: { flex: 1, padding: 8, fontSize: 15 },
        gColuna: { flex: 1, textAlign: "center", fontSize: 12, color: colors.textSecondary },
        quantitySwitch: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: 16,
        },
        filterHeader: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 8,
        },
        filterHeaderTitle: { fontSize: 15, fontWeight: "600", color: colors.text },
        resumoCard: {
          borderRadius: 14,
          padding: 16,
          backgroundColor: colors.backgroundCard,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          marginTop: 4,
          marginBottom: 8,
        },
        sessaoTitulo: {
          fontSize: 12,
          fontWeight: "700",
          color: colors.textSecondary,
          textTransform: "uppercase",
          letterSpacing: 0.4,
          marginBottom: 8,
        },
        totalGigante: {
          fontSize: 40,
          fontWeight: "800",
          color: colors.text,
          lineHeight: 44,
        },
        totalLegenda: {
          fontSize: 13,
          color: colors.textSecondary,
          marginTop: 4,
          marginBottom: 14,
        },
        resumoRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          marginBottom: 12,
        },
        resumoBadge: {
          flex: 1,
          marginHorizontal: 4,
          paddingVertical: 10,
          borderRadius: 10,
          alignItems: "center",
          backgroundColor: colors.background,
        },
        resumoShopee: {
          borderWidth: 1,
          borderColor: "rgba(238,77,45,0.45)",
        },
        resumoMl: {
          borderWidth: 1,
          borderColor: "rgba(218,165,32,0.55)",
        },
        resumoAvulso: {
          borderWidth: 1,
          borderColor: "rgba(99,102,241,0.45)",
        },
        resumoNum: { fontSize: 18, fontWeight: "700", color: colors.text },
        resumoLabel: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
        ultimaLeituraBox: {
          borderRadius: 10,
          paddingVertical: 10,
          paddingHorizontal: 12,
          backgroundColor: colors.background,
          borderWidth: 1,
          borderColor: colors.inputBorder,
        },
        ultimaLeituraLabel: {
          fontSize: 11,
          fontWeight: "700",
          color: colors.textSecondary,
          textTransform: "uppercase",
          marginBottom: 4,
        },
        ultimaLeituraTexto: { fontSize: 14, color: colors.text, fontWeight: "600" },
        ultimaLeituraSub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
        listaContainer: {
          marginTop: 12,
          borderRadius: 12,
          backgroundColor: colors.backgroundCard,
          maxHeight: 260,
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
        listaHeaderText: { fontSize: 13, fontWeight: "600", color: colors.textSecondary },
        listaItem: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        },
        listaCodigo: { fontSize: 14, fontWeight: "600", color: colors.text },
        listaServicoBadge: {
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 999,
        },
        listaServicoText: { fontSize: 11, fontWeight: "600", color: "#fff" },
        servShopee: { backgroundColor: "rgba(238,77,45,0.9)" },
        servMl: { backgroundColor: "rgba(255,193,7,0.9)" },
        servAvulso: { backgroundColor: "rgba(99,102,241,0.9)" },
        statusBadge: {
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 999,
          marginLeft: 6,
        },
        statusText: { fontSize: 11, fontWeight: "600" },
        statusPendente: { backgroundColor: "rgba(108,117,125,0.15)" },
        statusEnviado: { backgroundColor: "rgba(25,135,84,0.15)" },
        statusDuplicado: { backgroundColor: "rgba(255,193,7,0.15)" },
        statusErro: { backgroundColor: "rgba(220,53,69,0.15)" },
        statusPendenteText: { color: colors.textSecondary },
        statusEnviadoText: { color: "#198754" },
        statusDuplicadoText: { color: "#856404" },
        statusErroText: { color: "#dc3545" },
        btnRemover: {
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: "rgba(220,53,69,0.08)",
        },
        btnRemoverText: { fontSize: 12, color: "#dc3545", fontWeight: "600" },
        cameraModalOverlay: {
          flex: 1,
          backgroundColor: "#000",
        },
        cameraHeader: {
          position: "absolute",
          top: insets.top + 12,
          left: 16,
          right: 16,
          zIndex: 10,
        },
        cameraHeaderRow: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        },
        cameraBackText: { fontSize: 16, color: "#fff", fontWeight: "600" },
        cameraMeta: { flex: 1, alignItems: "flex-end" },
        cameraMetaLine: {
          fontSize: 13,
          color: "rgba(255,255,255,0.92)",
          fontWeight: "600",
          textAlign: "right",
        },
        cameraMetaMuted: {
          fontSize: 12,
          color: "rgba(255,255,255,0.75)",
          marginTop: 2,
          textAlign: "right",
        },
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
        cameraFooterStatus: { fontSize: 12, color: "rgba(255,255,255,0.88)" },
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
        btnRemoverLeitura: {
          backgroundColor: "#dc3545",
          paddingVertical: 13,
          borderRadius: 12,
          alignItems: "center",
        },
        btnAvulsoGhost: {
          backgroundColor: "transparent",
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.45)",
          paddingVertical: 11,
          borderRadius: 12,
          alignItems: "center",
        },
        btnAvulsoGhostText: { color: "#fff", fontSize: 14, fontWeight: "600" },
        btnFinalizarColeta: {
          marginTop: 14,
          paddingVertical: 14,
          paddingHorizontal: 16,
          borderRadius: 12,
          backgroundColor: "#198754",
          alignItems: "center",
          justifyContent: "center",
        },
        btnFinalizarColetaText: {
          color: "#fff",
          fontSize: 16,
          fontWeight: "800",
        },
        btnFinalizarCamera: {
          backgroundColor: "#198754",
          paddingVertical: 13,
          borderRadius: 12,
          alignItems: "center",
        },
        btnFinalizarCameraText: {
          color: "#fff",
          fontSize: 15,
          fontWeight: "800",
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
        linkManualWhite: { paddingVertical: 8, alignItems: "center" },
        linkManualTextWhite: { fontSize: 14, color: "rgba(255,255,255,0.92)" },
        permissionText: {
          fontSize: 16,
          color: colors.text,
          textAlign: "center",
          marginBottom: 16,
        },
        loadingOverlay: {
          ...StyleSheet.absoluteFillObject,
          backgroundColor: "rgba(0,0,0,0.4)",
          justifyContent: "center",
          alignItems: "center",
          zIndex: 20,
        },
        loadingText: { color: "#fff", marginTop: 8, fontSize: 15 },
        modoManualWrap: {
          flex: 1,
          backgroundColor: colors.background,
          paddingTop: Math.max(20, insets.top),
          paddingHorizontal: 20,
          justifyContent: "center",
        },
        modoManualTitle: { color: colors.text, fontSize: 22, fontWeight: "800", marginBottom: 6 },
        modoManualSubtitle: { color: colors.textSecondary, fontSize: 14, marginBottom: 18 },
        scannerAction: {
          borderWidth: 1,
          borderColor: "rgba(255,255,255,0.75)",
          borderRadius: 12,
          paddingVertical: 12,
          paddingHorizontal: 14,
          alignItems: "center",
          backgroundColor: "rgba(0,0,0,0.35)",
          marginTop: 8,
        },
        scannerActionText: { color: "#fff", fontSize: 15, fontWeight: "700" },
      }),
    [colors, insets.bottom, insets.top]
  );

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

  const baseSelecionadaOk = base.trim().length > 0;
  const ownerTipoBase = trabalhaComSellers(currentUser);
  const entidadeLabel = ownerEntityLabel(currentUser);
  const entidadeLabelLower = ownerEntityLabelLower(currentUser);
  const entidadeArticle = ownerEntityArticle(currentUser);
  const baseSelecionada = useMemo(
    () => bases.find((b) => b.base === base) ?? null,
    [bases, base]
  );
  const basesParaPicker = useMemo(
    () => basesParaSeletorColeta(bases, situacaoPorBaseId, situacaoPorNome, base, dataOperacao),
    [bases, situacaoPorBaseId, situacaoPorNome, base, dataOperacao]
  );
  const basesPendentesPicker = useMemo(
    () => basesParaPicker.filter((item) => item.statusSeletor === "pendente"),
    [basesParaPicker]
  );
  const basesEmColetaPicker = useMemo(
    () => basesParaPicker.filter((item) => item.statusSeletor === "em_coleta"),
    [basesParaPicker]
  );
  const basesSemVolumePicker = useMemo(
    () => basesParaPicker.filter((item) => item.statusSeletor === "sem_volume"),
    [basesParaPicker]
  );
  const basesColetadasPicker = useMemo(
    () => basesParaPicker.filter((item) => item.statusSeletor === "coletado"),
    [basesParaPicker]
  );
  const enderecoSelecionado = (baseSelecionada?.endereco_completo || "").trim();
  const navOptions = useMemo(() => getNavigationOptions(), []);
  const situacaoSelecionada = useMemo(() => {
    if (baseSelecionada?.id_base && situacaoPorBaseId[baseSelecionada.id_base]) {
      return situacaoPorBaseId[baseSelecionada.id_base];
    }
    const nome = base.trim();
    return nome ? situacaoPorNome[nome] ?? null : null;
  }, [base, baseSelecionada, situacaoPorBaseId, situacaoPorNome]);

  const situacaoSelecionadaRef = React.useRef(situacaoSelecionada);
  situacaoSelecionadaRef.current = situacaoSelecionada;
  const baseSelecionadaRef = React.useRef(baseSelecionada);
  baseSelecionadaRef.current = baseSelecionada;
  const basesRef = React.useRef(bases);
  basesRef.current = bases;
  /** Espelho de totaisLocais para calcular delta em rollback/descarte do outbox. */
  const lastTotaisLocaisRef = useRef<TotaisColetaBase | null>(null);
  /** 409 de base já coletada com situação local atrasada: a pergunta de acréscimo ainda precisa aparecer. */
  const coletaFechadaNoServidorRef = useRef<number | null>(null);

  const avisarFinalizarPendente = useCallback(async (baseId: number) => {
    await useOutboxStore.getState().refresh();
    if (!baseTemFinalizarColetaAberto(baseId)) return false;
    Alert.alert(
      "Aguarde o envio",
      "A finalização desta base ainda está sendo enviada. Espere concluir para coletar de novo."
    );
    return true;
  }, []);

  const podeVoltarPendente = useMemo(() => {
    if (!situacaoSelecionada?.participando || currentUserId == null || !situacaoSelecionada.id_execucao) {
      return false;
    }
    const meu = situacaoSelecionada.participantes.find(
      (p) => p.user_id === currentUserId && p.status === "em_coleta"
    );
    if (!meu) return false;
    return (meu.total ?? 0) <= 0 && !Boolean(meu.sem_volume);
  }, [currentUserId, situacaoSelecionada]);

  /** Fecha câmera/modos sem limpar base, totais nem última leitura. */
  const fecharModosLeitura = useCallback(() => {
    setCameraAtiva(false);
    setModoManual(false);
    setModoLeitorFisico(false);
    setOpcoesCameraAbertas(false);
  }, []);

  const limparSelecaoLocal = useCallback(() => {
    // Zera o ref na hora para o cleanup do blur não reenviar DELETE.
    situacaoSelecionadaRef.current = null;
    lastTotaisLocaisRef.current = null;
    setBase("");
    setTotaisColeta(TOTAIS_VAZIOS);
    setTotaisSessao(TOTAIS_VAZIOS);
    setUltimaLeitura(null);
    setCodigosSessao(new Set());
    fecharModosLeitura();
  }, [fecharModosLeitura]);

  const aplicarSituacaoItens = useCallback(
    (itens: SituacaoBaseColeta[], estadoPorBaseId?: ColetaDaySnapshot["estadoPorBaseId"]) => {
      const porId: Record<number, SituacaoBaseColeta> = {};
      const porNome: Record<string, SituacaoBaseColeta> = {};
      (itens || []).forEach((item) => {
        const local = estadoPorBaseId?.[item.base_id];
        let merged = item;
        // Só pinta Coletada por finalizadaLocal depois que o finalizar saiu da outbox
        // (evita badge verde com item ainda pendente/failed na Fila).
        const finalizarAberto = useOutboxStore.getState().openActions.some(
          (a) =>
            a.kind === "coleta_finalizar" &&
            a.baseId === item.base_id &&
            a.state !== "done"
        );
        if (local?.finalizadaLocal && !finalizarAberto) {
          merged = {
            ...item,
            status: statusAposFinalizarLocal({
              statusAtual: item.status,
              participantes: item.participantes,
              currentUserId,
              modoFinalizar: local.modoFinalizar,
            }),
            participando: false,
            id_execucao: local.idExecucao ?? item.id_execucao,
          };
        } else if (local?.idExecucao && !item.id_execucao) {
          merged = { ...item, id_execucao: local.idExecucao };
        }
        const sticky = stickyImportStatusRef.current;
        const stickyDia = String(dataOperacaoRef.current || "").slice(0, 10);
        const matchSticky =
          sticky &&
          sticky.dataOperacao === stickyDia &&
          ((sticky.baseId && sticky.baseId === merged.base_id) ||
            (sticky.baseNome && sticky.baseNome === merged.base));
        if (matchSticky && sticky) {
          const serverOk =
            merged.status === sticky.status ||
            merged.status === "coletado" ||
            merged.status === "sem_volume";
          if (serverOk) {
            stickyImportStatusRef.current = null;
          } else if (merged.status !== sticky.status) {
            merged = {
              ...merged,
              status: sticky.status,
              id_execucao: sticky.id_execucao ?? merged.id_execucao,
              total: Math.max(Number(merged.total) || 0, Number(sticky.total) || 0),
              shopee: Math.max(Number(merged.shopee) || 0, Number(sticky.shopee) || 0),
              mercado_livre: Math.max(
                Number(merged.mercado_livre) || 0,
                Number(sticky.mercado_livre) || 0
              ),
              avulso: Math.max(Number(merged.avulso) || 0, Number(sticky.avulso) || 0),
              participando: false,
            };
          }
        }
        if (merged.base_id) porId[merged.base_id] = merged;
        if (merged.base) porNome[merged.base] = merged;
      });
      setSituacaoPorBaseId(porId);
      setSituacaoPorNome(porNome);
    },
    [currentUserId]
  );

  const aplicarSnapshotOffline = useCallback(
    (snap: ColetaDaySnapshot) => {
      const lista = snap.bases || [];
      setBases(lista);
      if (lista.length > 0) {
        basesDataOperacaoRef.current = (snap.dataOperacao || "").slice(0, 10);
      }
      if (snap.config) setConfigColeta(snap.config);
      aplicarSituacaoItens(snap.situacaoItens || [], snap.estadoPorBaseId);
    },
    [aplicarSituacaoItens]
  );

  /** Schema buscado online antes do snapshot existir (bases/situação em paralelo). */
  const pendingCamposAvulsoRef = useRef<Record<string, AvulsoCampoSchema[]> | null>(null);

  /** Persiste com o que já está no store + overrides; não depende de state React (evita loop no foco). */
  const persistirSnapshotDia = useCallback(
    async (opts?: {
      basesLista?: BaseItem[];
      situacaoItens?: SituacaoBaseColeta[];
      config?: ColetaOperacionalConfig | null;
      camposAvulsoPorContexto?: Record<string, AvulsoCampoSchema[]>;
    }) => {
      const dataOp = dataOperacaoRef.current;
      const prevRaw = useColetaDaySnapshotStore.getState().snapshot;
      const prev = snapshotDoDiaAtual(
        prevRaw,
        dataOp,
        useAuthStore.getState().currentUser?.sub_base
      );
      const basesLista = opts?.basesLista ?? prev?.bases ?? [];
      const situacaoItens = opts?.situacaoItens ?? prev?.situacaoItens ?? [];
      const config = opts?.config !== undefined ? opts.config : prev?.config ?? null;
      if (!basesLista.length && !situacaoItens.length) return;
      const pendingCampos = pendingCamposAvulsoRef.current;
      const camposAvulsoPorContexto =
        opts?.camposAvulsoPorContexto !== undefined
          ? opts.camposAvulsoPorContexto
          : pendingCampos
            ? { ...(prev?.camposAvulsoPorContexto || {}), ...pendingCampos }
            : undefined;
      if (pendingCampos) pendingCamposAvulsoRef.current = null;
      await useColetaDaySnapshotStore.getState().saveSnapshot({
        dataOperacao: dataOp,
        subBase:
          useAuthStore.getState().currentUser?.sub_base || prev?.subBase || "",
        config,
        bases: basesLista,
        situacaoItens,
        estadoPorBaseId: prev?.estadoPorBaseId || {},
        ...(camposAvulsoPorContexto !== undefined
          ? { camposAvulsoPorContexto }
          : {}),
      });
    },
    []
  );

  /** Participação vazia do usuário atual elegível a DELETE (mesmos gates de podeVoltarPendente). */
  const getParticipacaoVaziaLiberavel = useCallback(
    (situacao?: SituacaoBaseColeta | null): SituacaoBaseColeta | null => {
      const alvo = situacao ?? situacaoSelecionadaRef.current;
      if (!alvo?.id_execucao || !alvo.participando || currentUserId == null) return null;
      const meu = alvo.participantes.find(
        (p) => p.user_id === currentUserId && p.status === "em_coleta"
      );
      if (!meu) return null;
      if ((meu.total ?? 0) > 0 || Boolean(meu.sem_volume)) return null;
      return alvo;
    },
    [currentUserId]
  );

  const liberarParticipacaoVaziaAtual = useCallback(
    async (situacao?: SituacaoBaseColeta | null) => {
      const alvo = getParticipacaoVaziaLiberavel(situacao);
      if (!alvo?.id_execucao) return;
      try {
        await liberarParticipacaoColeta(alvo.id_execucao);
        situacaoSelecionadaRef.current = null;
      } catch {
        // Melhor esforço: troca de base / sair da tela não deve travar o fluxo.
      }
    },
    [getParticipacaoVaziaLiberavel]
  );

  const nomesEmColeta = useCallback((situacao?: SituacaoBaseColeta | null) => {
    if (!situacao || situacao.status !== "em_coleta") return "";
    return situacao.participantes
      .filter((p) => p.status === "em_coleta")
      .map((p) => p.username)
      .filter(Boolean)
      .join(", ");
  }, []);

  const aplicarSelecaoPendente = useCallback((lista: BaseItem[]) => {
    const pending = pendingSelectRef.current;
    if (!pending) return null;
    const found = lista.find(
      (item) =>
        (pending.baseId != null && item.id_base === pending.baseId) ||
        (pending.baseNome && item.base === pending.baseNome)
    );
    if (found) pendingSelectRef.current = null;
    return found?.base ?? null;
  }, []);

  const carregarConfig = useCallback(async () => {
    try {
      const payload = await obterConfigColetaOperacional();
      setConfigColeta(payload);
      let schemaColeta: AvulsoCampoSchema[] | null = null;
      try {
        schemaColeta = await schemaCamposAvulso("COLETA_AVULSO");
      } catch {
        /* mantém cache anterior se o schema falhar */
      }
      const snap = snapshotDoDiaAtual(
        useColetaDaySnapshotStore.getState().snapshot,
        dataOperacao,
        currentUser?.sub_base
      );
      if (snap) {
        await useColetaDaySnapshotStore.getState().saveSnapshot({
          ...snap,
          config: payload,
          estadoPorBaseId: snap.estadoPorBaseId,
          camposAvulsoPorContexto: schemaColeta
            ? {
                ...(snap.camposAvulsoPorContexto || {}),
                COLETA_AVULSO: schemaColeta,
              }
            : snap.camposAvulsoPorContexto,
        });
      } else if (schemaColeta) {
        pendingCamposAvulsoRef.current = {
          ...(pendingCamposAvulsoRef.current || {}),
          COLETA_AVULSO: schemaColeta,
        };
      }
    } catch {
      const snap = snapshotDoDiaAtual(
        useColetaDaySnapshotStore.getState().snapshot,
        dataOperacao,
        currentUser?.sub_base
      );
      if (snap?.config) setConfigColeta(snap.config);
      else setConfigColeta(null);
    }
  }, [currentUser?.sub_base, dataOperacao]);

  const carregarSituacao = useCallback(async () => {
    try {
      const payload = await consultarSituacaoColetas(dataOperacao);
      const estado = useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId;
      aplicarSituacaoItens(payload.itens || [], estado);
      await persistirSnapshotDia({ situacaoItens: payload.itens || [] });
    } catch {
      const snap = snapshotDoDiaAtual(
        useColetaDaySnapshotStore.getState().snapshot,
        dataOperacao,
        currentUser?.sub_base
      );
      if (snap && snap.bases.length > 0) {
        aplicarSnapshotOffline(snap);
        return;
      }
      if (snap) {
        // Situação/config do snap sem apagar lista já carregada nesta sessão.
        if (snap.config) setConfigColeta(snap.config);
        aplicarSituacaoItens(snap.situacaoItens || [], snap.estadoPorBaseId);
        return;
      }
      setSituacaoPorBaseId({});
      setSituacaoPorNome({});
    }
  }, [
    aplicarSituacaoItens,
    aplicarSnapshotOffline,
    currentUser?.sub_base,
    dataOperacao,
    persistirSnapshotDia,
  ]);

  const aplicarTotais = useCallback((totais?: TotaisColetaBase | null) => {
    if (!totais) return;
    setTotaisColeta({
      total: Number(totais.total) || 0,
      shopee: Number(totais.shopee) || 0,
      mercado_livre: Number(totais.mercado_livre) || 0,
      avulso: Number(totais.avulso) || 0,
    });
  }, []);

  const maxTotaisColeta = useCallback(
    (...fontes: Array<Partial<TotaisColetaBase> | null | undefined>): TotaisColetaBase => {
      const shopee = Math.max(0, ...fontes.map((f) => Number(f?.shopee) || 0));
      const mercado_livre = Math.max(0, ...fontes.map((f) => Number(f?.mercado_livre) || 0));
      const avulso = Math.max(0, ...fontes.map((f) => Number(f?.avulso) || 0));
      return {
        shopee,
        mercado_livre,
        avulso,
        total: shopee + mercado_livre + avulso,
      };
    },
    []
  );

  const incrementarServicoTotais = useCallback((prev: TotaisColetaBase, servico: ServicoColeta) => {
    const next = {
      total: (Number(prev.total) || 0) + 1,
      shopee: Number(prev.shopee) || 0,
      mercado_livre: Number(prev.mercado_livre) || 0,
      avulso: Number(prev.avulso) || 0,
    };
    if (servico === "Shopee") next.shopee += 1;
    else if (servico === "Mercado Livre") next.mercado_livre += 1;
    else next.avulso += 1;
    return next;
  }, []);

  const carregarResumoBase = useCallback(
    async (baseId: number, opts?: { seedDia?: TotaisColetaBase | null }) => {
      setResumoLoading(true);
      try {
        const local =
          useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId]
            ?.totaisLocais;
        const situacao =
          situacaoPorBaseId[baseId] ||
          Object.values(situacaoPorNome).find((s) => s.base_id === baseId);
        const baselineSituacao =
          situacao != null
            ? {
                total: Number(situacao.total) || 0,
                shopee: Number(situacao.shopee) || 0,
                mercado_livre: Number(situacao.mercado_livre) || 0,
                avulso: Number(situacao.avulso) || 0,
              }
            : null;
        // seedDia evita misturar totais da base anterior no mesmo tick do setState.
        const baseUi = opts?.seedDia;
        // Offline: nunca substituir o total do dia pelos totais só da sessão/outbox.
        if (!(await isOnline())) {
          if (baseSelecionadaRef.current?.id_base !== baseId) return;
          setTotaisColeta((atual) =>
            maxTotaisColeta(baseUi ?? atual, local, baselineSituacao)
          );
          return;
        }
        const resumo = await consultarResumoBaseColeta(baseId, dataOperacao);
        if (baseSelecionadaRef.current?.id_base !== baseId) return;
        // Online: servidor + outbox local. Sem `atual` — evita travar o card após remoção.
        setTotaisColeta(
          maxTotaisColeta(baseUi, local, baselineSituacao, {
            total: Number(resumo.total) || 0,
            shopee: Number(resumo.shopee) || 0,
            mercado_livre: Number(resumo.mercado_livre) || 0,
            avulso: Number(resumo.avulso) || 0,
          })
        );
      } catch {
        // Mantém totais atuais; situação completa ainda pode preencher badge
      } finally {
        setResumoLoading(false);
      }
    },
    [dataOperacao, maxTotaisColeta, situacaoPorBaseId, situacaoPorNome]
  );

  React.useEffect(() => {
    if (!baseSelecionada?.id_base) return;
    void carregarResumoBase(baseSelecionada.id_base);
  }, [baseSelecionada?.id_base, carregarResumoBase, dataOperacao]);

  const transferAlertBusyRef = useRef(false);
  const transferPendingItems = useColetaTransferPendingStore((s) => s.items);
  const transferTotaisEpoch = useColetaTransferPendingStore((s) => s.totaisEpoch);
  const transferLastTotaisBaseId = useColetaTransferPendingStore((s) => s.lastTotaisBaseId);
  const leituraDescartadaEpoch = useColetaTransferPendingStore((s) => s.leituraDescartadaEpoch);
  const finalizarRevertidoEpoch = useColetaTransferPendingStore((s) => s.finalizarRevertidoEpoch);
  const baseIdSelecionada = baseSelecionada?.id_base;
  /** Fingerprint dos finalizar abertos — muda quando algum sai/entra na outbox. */
  const outboxFinalizarFingerprint = useOutboxStore((s) =>
    s.openActions
      .filter((a) => a.kind === "coleta_finalizar" && a.state !== "done" && a.baseId != null)
      .map((a) => `${a.baseId}:${a.actionId}:${a.state}`)
      .sort()
      .join("|")
  );

  const pintarColetadaSeFinalizarOk = useCallback((baseId: number) => {
    const localSnap =
      useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId];
    const finalizarAberto = useOutboxStore.getState().openActions.some(
      (a) =>
        a.kind === "coleta_finalizar" &&
        a.baseId === baseId &&
        a.state !== "done"
    );
    if (!localSnap?.finalizadaLocal || finalizarAberto) return;
    const nextIdExec = localSnap.idExecucao;
    setSituacaoPorBaseId((prev) => {
      const atual = prev[baseId];
      if (!atual) return prev;
      const nextStatus = statusAposFinalizarLocal({
        statusAtual: atual.status,
        participantes: atual.participantes,
        currentUserId,
        modoFinalizar: localSnap.modoFinalizar,
      });
      if (atual.status === nextStatus && !atual.participando) return prev;
      return {
        ...prev,
        [baseId]: {
          ...atual,
          status: nextStatus,
          participando: false,
          id_execucao: nextIdExec ?? atual.id_execucao,
        },
      };
    });
    setSituacaoPorNome((prev) => {
      const entry = Object.entries(prev).find(([, s]) => s.base_id === baseId);
      if (!entry) return prev;
      const [nome, atual] = entry;
      const nextStatus = statusAposFinalizarLocal({
        statusAtual: atual.status,
        participantes: atual.participantes,
        currentUserId,
        modoFinalizar: localSnap.modoFinalizar,
      });
      if (atual.status === nextStatus && !atual.participando) return prev;
      return {
        ...prev,
        [nome]: {
          ...atual,
          status: nextStatus,
          participando: false,
          id_execucao: nextIdExec ?? atual.id_execucao,
        },
      };
    });
  }, [currentUserId]);

  const reverterFinalizarLocalNaUi = useCallback((baseId: number) => {
    setSituacaoPorBaseId((prev) => {
      const atual = prev[baseId];
      if (!atual) return prev;
      if (atual.participando && atual.status === "em_coleta") return prev;
      return {
        ...prev,
        [baseId]: {
          ...atual,
          status: "em_coleta",
          participando: true,
        },
      };
    });
    setSituacaoPorNome((prev) => {
      const entry = Object.entries(prev).find(([, s]) => s.base_id === baseId);
      if (!entry) return prev;
      const [nome, atual] = entry;
      if (atual.participando && atual.status === "em_coleta") return prev;
      return {
        ...prev,
        [nome]: {
          ...atual,
          status: "em_coleta",
          participando: true,
        },
      };
    });
  }, []);

  React.useEffect(() => {
    void useColetaTransferPendingStore.getState().hydrate();
  }, []);

  React.useEffect(() => {
    const bumpedBaseId = transferLastTotaisBaseId;
    if (!bumpedBaseId) return;
    const selectedId = baseSelecionada?.id_base;
    // Totais/feedback só na base aberta; badge Coletada aplica na base do bump.
    if (selectedId === bumpedBaseId) {
      const local =
        useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[bumpedBaseId]
          ?.totaisLocais;
      if (local) {
        const normalizado: TotaisColetaBase = {
          shopee: Number(local.shopee) || 0,
          mercado_livre: Number(local.mercado_livre) || 0,
          avulso: Number(local.avulso) || 0,
          total:
            (Number(local.shopee) || 0) +
            (Number(local.mercado_livre) || 0) +
            (Number(local.avulso) || 0),
        };
        const prev = lastTotaisLocaisRef.current;
        lastTotaisLocaisRef.current = normalizado;
        const totalSnap = Number(normalizado.total) || 0;
        if (prev) {
          const dShopee = normalizado.shopee - (Number(prev.shopee) || 0);
          const dMl = normalizado.mercado_livre - (Number(prev.mercado_livre) || 0);
          const dAvulso = normalizado.avulso - (Number(prev.avulso) || 0);
          if (dShopee || dMl || dAvulso) {
            const aplicarDelta = (atual: TotaisColetaBase): TotaisColetaBase => {
              const shopee = Math.max(0, (Number(atual.shopee) || 0) + dShopee);
              const mercado_livre = Math.max(0, (Number(atual.mercado_livre) || 0) + dMl);
              const avulso = Math.max(0, (Number(atual.avulso) || 0) + dAvulso);
              return { shopee, mercado_livre, avulso, total: shopee + mercado_livre + avulso };
            };
            // Rollback/descarte com espelho: sessão + resumo acompanham o delta do snapshot.
            setTotaisSessao(aplicarDelta);
            setTotaisColeta(aplicarDelta);
          }
        } else {
          // Sem espelho (descarte com tela reaberta na mesma base):
          // sessão = snapshot local; dia = situação/servidor ∪ locais (sem preservar fantasma em `atual`).
          setTotaisSessao(totalSnap <= 0 ? TOTAIS_VAZIOS : normalizado);
          const situacao =
            situacaoPorBaseId[bumpedBaseId] ||
            Object.values(situacaoPorNome).find((s) => s.base_id === bumpedBaseId);
          const baselineSituacao =
            situacao != null
              ? {
                  total: Number(situacao.total) || 0,
                  shopee: Number(situacao.shopee) || 0,
                  mercado_livre: Number(situacao.mercado_livre) || 0,
                  avulso: Number(situacao.avulso) || 0,
                }
              : null;
          setTotaisColeta(maxTotaisColeta(baselineSituacao, normalizado));
        }
      }
      const feedback = useColetaTransferPendingStore.getState().consumeFeedback();
      if (feedback && feedback.baseId === bumpedBaseId) {
        pushFeedback(
          feedback.tipo === "ja_coletado" ? "duplicado" : "info",
          feedback.mensagem,
          feedback.codigo
        );
      }
    }
    pintarColetadaSeFinalizarOk(bumpedBaseId);
  }, [
    baseSelecionada?.id_base,
    maxTotaisColeta,
    pintarColetadaSeFinalizarOk,
    pushFeedback,
    situacaoPorBaseId,
    situacaoPorNome,
    transferLastTotaisBaseId,
    transferTotaisEpoch,
  ]);

  // Quando qualquer finalizar sai/entra na outbox, tenta pintar bases com finalizadaLocal.
  React.useEffect(() => {
    const estado = useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId;
    if (!estado) return;
    void (async () => {
      if (await isOnline()) {
        await carregarSituacao();
      }
      for (const [idStr, local] of Object.entries(estado)) {
        if (!local?.finalizadaLocal) continue;
        const baseId = Number(idStr);
        if (!baseId) continue;
        pintarColetadaSeFinalizarOk(baseId);
      }
    })();
  }, [carregarSituacao, outboxFinalizarFingerprint, pintarColetadaSeFinalizarOk]);

  React.useEffect(() => {
    const discardedList = useColetaTransferPendingStore.getState().consumeLeiturasDescartadas();
    if (!discardedList.length) return;
    const baseId = baseSelecionada?.id_base;
    if (!baseId) return;
    const daBase = discardedList.filter((d) => d.baseId === baseId);
    if (!daBase.length) return;
    const codigos = new Set(daBase.map((d) => d.codigo));
    setCodigosSessao((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const codigo of codigos) {
        if (next.delete(codigo)) changed = true;
      }
      if (!changed) return prev;
      if (next.size === 0) {
        // Só zera contador da sessão; o dia (totaisColeta) vem do resumo/situação ∪ locais.
        setTotaisSessao(TOTAIS_VAZIOS);
      }
      return next;
    });
    setUltimaLeitura((atual) =>
      atual && codigos.has(atual.codigo) ? null : atual
    );
  }, [baseSelecionada?.id_base, leituraDescartadaEpoch]);

  React.useEffect(() => {
    const reverted = useColetaTransferPendingStore.getState().consumeFinalizarRevertido();
    if (!reverted) return;
    const targetBaseId = reverted.baseId;
    // Aplica na base do evento (não descarta se o usuário estiver em outra).
    reverterFinalizarLocalNaUi(targetBaseId);
    void carregarSituacao();
    if (baseIdSelecionada === targetBaseId) {
      setManualAcrescentar(false);
      void carregarResumoBase(targetBaseId);
      if (reverted.mensagem) {
        pushFeedback("erro", reverted.mensagem);
      }
    }
  }, [
    baseIdSelecionada,
    carregarResumoBase,
    carregarSituacao,
    finalizarRevertidoEpoch,
    pushFeedback,
    reverterFinalizarLocalNaUi,
  ]);

  const resolverPendenciaTransferencia = useCallback(
    async (pendencia: ColetaTransferPending, decidir: "transferir" | "nao") => {
      if (decidir === "nao") {
        await useColetaTransferPendingStore.getState().remove(pendencia.actionId);
        setCodigosSessao((prev) => {
          const next = new Set(prev);
          next.delete(pendencia.codigo.trim().toUpperCase());
          return next;
        });
        pushFeedback("info", "Transferência cancelada. Pacote permanece na base de origem.");
        return;
      }
      if (!(await isOnline())) {
        Alert.alert("Sem conexão", "Conecte-se para transferir.");
        return;
      }
      try {
        setLoading(true);
        const result = await transferirBaseColeta({
          idsSaida: [pendencia.id_saida],
          baseDestino: pendencia.baseDestino,
        });
        await useColetaTransferPendingStore.getState().remove(pendencia.actionId);
        const totaisDest = result.totais_destino as TotaisColetaBase;
        await useColetaDaySnapshotStore.getState().patchEstadoBase(pendencia.baseDestinoId, {
          finalizadaLocal: false,
        });
        if (baseSelecionada?.id_base === pendencia.baseDestinoId) {
          if (totaisDest && typeof totaisDest === "object") {
            aplicarTotais({
              shopee: Number(totaisDest.shopee) || 0,
              mercado_livre: Number(totaisDest.mercado_livre) || 0,
              avulso: Number(totaisDest.avulso) || 0,
              total:
                (Number(totaisDest.total) || 0) ||
                (Number(totaisDest.shopee) || 0) +
                  (Number(totaisDest.mercado_livre) || 0) +
                  (Number(totaisDest.avulso) || 0),
            });
          } else {
            void carregarResumoBase(pendencia.baseDestinoId);
          }
          setTotaisSessao((prev) =>
            incrementarServicoTotais(prev, (pendencia.servico as ServicoColeta) || "Avulso")
          );
        }
        playSound("success");
        pushFeedback(
          "sucesso",
          `Transferido de ${pendencia.baseOrigem} para ${pendencia.baseDestino}.`,
          pendencia.codigo
        );
      } catch (error) {
        playSound("error");
        Alert.alert(
          "Não foi possível transferir",
          formatApiError(error, "Tente novamente quando estiver online.")
        );
      } finally {
        setLoading(false);
      }
    },
    [
      aplicarTotais,
      baseSelecionada?.id_base,
      carregarResumoBase,
      incrementarServicoTotais,
      pushFeedback,
    ]
  );

  const oferecerPendenciasTransferenciaRef = useRef<() => void>(() => {});
  const oferecerPendenciasTransferencia = useCallback(() => {
    if (transferAlertBusyRef.current) return;
    // Qualquer pendência (não só da base aberta) — sync pode ocorrer com outra base selecionada.
    const pendencias = useColetaTransferPendingStore.getState().items;
    const pendencia = pendencias[0];
    if (!pendencia) return;
    transferAlertBusyRef.current = true;
    Alert.alert(
      "Transferir coleta",
      `Já coletado para ${pendencia.baseOrigem}. Deseja transferir para ${pendencia.baseDestino}?`,
      [
        {
          text: "Não transferir",
          style: "cancel",
          onPress: () => {
            transferAlertBusyRef.current = false;
            void resolverPendenciaTransferencia(pendencia, "nao").finally(() => {
              setTimeout(() => oferecerPendenciasTransferenciaRef.current(), 300);
            });
          },
        },
        {
          text: "Transferir",
          onPress: () => {
            transferAlertBusyRef.current = false;
            void resolverPendenciaTransferencia(pendencia, "transferir").finally(() => {
              setTimeout(() => oferecerPendenciasTransferenciaRef.current(), 300);
            });
          },
        },
      ],
      { cancelable: false }
    );
  }, [resolverPendenciaTransferencia]);
  oferecerPendenciasTransferenciaRef.current = oferecerPendenciasTransferencia;

  React.useEffect(() => {
    oferecerPendenciasTransferencia();
  }, [oferecerPendenciasTransferencia, transferPendingItems]);

  // Totais vindos da lista de leituras após remoção.
  React.useEffect(() => {
    const params =
      "params" in route
        ? (route.params as
            | {
                totaisRefresh?: {
                  total: number;
                  shopee: number;
                  mercado_livre: number;
                  avulso: number;
                  servicoRemovido?: string;
                  codigoRemovido?: string;
                };
              }
            | undefined)
        : undefined;
    const totais = params?.totaisRefresh;
    if (!totais) return;
    aplicarTotais(totais);
    const baseId = baseSelecionadaRef.current?.id_base;
    const servicoRemovido = String(totais.servicoRemovido || "").trim();
    const codigoRemovido = String(totais.codigoRemovido || "")
      .trim()
      .toUpperCase();
    if (servicoRemovido) {
      setTotaisSessao((prev) => unbumpTotais(prev, servicoRemovido));
    }
    if (codigoRemovido) {
      setCodigosSessao((prev) => {
        if (!prev.has(codigoRemovido)) return prev;
        const next = new Set(prev);
        next.delete(codigoRemovido);
        return next;
      });
    }
    if (baseId != null) {
      // Cap totaisLocais ao dia (evita Math.max reinflar) sem transformar sessão em dia.
      const local =
        useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId]
          ?.totaisLocais;
      const nextLocal = servicoRemovido
        ? unbumpTotais(local || TOTAIS_VAZIOS, servicoRemovido)
        : {
            shopee: Math.min(Number(local?.shopee) || 0, Number(totais.shopee) || 0),
            mercado_livre: Math.min(
              Number(local?.mercado_livre) || 0,
              Number(totais.mercado_livre) || 0
            ),
            avulso: Math.min(Number(local?.avulso) || 0, Number(totais.avulso) || 0),
            total: 0,
          };
      if (!servicoRemovido) {
        nextLocal.total =
          nextLocal.shopee + nextLocal.mercado_livre + nextLocal.avulso;
      }
      void useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
        totaisLocais: nextLocal,
      });
      lastTotaisLocaisRef.current = nextLocal;
    }
    navigation.setParams({ totaisRefresh: undefined } as never);
  }, [aplicarTotais, navigation, route]);

  const carregarBases = useCallback(async () => {
    setCarregandoBases(true);
    try {
      const lista = await listarBasesAtivas();
      setBases(lista);
      basesDataOperacaoRef.current = dataOperacaoRef.current;
      // Libera a folha assim que a lista chega; snapshot não bloqueia o seletor.
      setCarregandoBases(false);
      void persistirSnapshotDia({ basesLista: lista });
      const selecionadaNome = aplicarSelecaoPendente(lista);
      if (selecionadaNome) {
        const item = lista.find((b) => b.base === selecionadaNome);
        if (item) {
          setBase(item.base);
          void carregarResumoBase(item.id_base);
          const metodo: "codigo" | "coleta_manual" =
            (configColeta?.permite_leitura ?? permiteLeituraColeta(currentUser)) ? "codigo" : "coleta_manual";
          if (await isOnline()) {
            try {
              await iniciarColetaOperacional(item.id_base, {
                metodo,
                ajudar: isRetroativo,
                ...(isRetroativo ? { data_operacao: dataOperacao } : {}),
              });
            } catch {
              // Já coletada / outro usuário: só atualiza situação.
            }
          }
          void carregarSituacao();
          return;
        }
      }
      setBase((atual) => {
        if (atual && lista.some((b) => b.base === atual)) return atual;
        return "";
      });
    } catch (e) {
      const snap = snapshotDoDiaAtual(
        useColetaDaySnapshotStore.getState().snapshot,
        dataOperacao,
        currentUser?.sub_base
      );
      if (snap && snap.bases.length > 0) {
        aplicarSnapshotOffline(snap);
        return;
      }
      // Lista já carregada neste dataOperacao: não alertar nem limpar a UI.
      const mesmaDataSessao =
        basesRef.current.length > 0 &&
        (basesDataOperacaoRef.current || "").slice(0, 10) === dataOperacao.slice(0, 10);
      if (mesmaDataSessao) {
        return;
      }
      Alert.alert(
        "Sem conexão",
        formatApiError(
          e,
          `Carregue ${ownerTipoBase ? "os " + entidadeLabelLower + "s" : "as bases"} com internet neste aparelho para usar offline.`
        )
      );
    } finally {
      setCarregandoBases(false);
    }
  }, [
    aplicarSelecaoPendente,
    aplicarSnapshotOffline,
    carregarResumoBase,
    carregarSituacao,
    configColeta?.permite_leitura,
    currentUser,
    dataOperacao,
    isRetroativo,
    ownerTipoBase,
    persistirSnapshotDia,
  ]);

  React.useEffect(() => {
    if (base.trim()) return;
    if (pendingSelectRef.current) return;
    if (carregandoBases) return;
    if (basesParaPicker.length !== 1) return;
    setBase(basesParaPicker[0].base);
  }, [base, basesParaPicker, carregandoBases]);

  const capturarParametroRota = useCallback(() => {
    const params =
      "params" in route
        ? (route.params as { baseId?: number; baseNome?: string; dataOperacao?: string } | undefined)
        : undefined;
    if (params?.baseId || params?.baseNome) {
      pendingSelectRef.current = { baseId: params.baseId, baseNome: params.baseNome };
    }
    const dataParam = (params?.dataOperacao || "").slice(0, 10);
    if (dataParam && dataParam < hojeOperacaoLocal() && isAdminOperadorRole(currentUser?.role)) {
      setDataOperacao(dataParam);
    }
  }, [currentUser?.role, route]);

  const aplicarSnapshotOfflineRef = useRef(aplicarSnapshotOffline);
  aplicarSnapshotOfflineRef.current = aplicarSnapshotOffline;
  const capturarParametroRotaRef = useRef(capturarParametroRota);
  capturarParametroRotaRef.current = capturarParametroRota;
  const carregarBasesRef = useRef(carregarBases);
  carregarBasesRef.current = carregarBases;
  const carregarConfigRef = useRef(carregarConfig);
  carregarConfigRef.current = carregarConfig;
  const carregarSituacaoRef = useRef(carregarSituacao);
  carregarSituacaoRef.current = carregarSituacao;
  const carregarResumoBaseRef = useRef(carregarResumoBase);
  carregarResumoBaseRef.current = carregarResumoBase;
  const liberarParticipacaoVaziaAtualRef = useRef(liberarParticipacaoVaziaAtual);
  liberarParticipacaoVaziaAtualRef.current = liberarParticipacaoVaziaAtual;
  const ownerTipoBaseRef = useRef(ownerTipoBase);
  ownerTipoBaseRef.current = ownerTipoBase;
  const persistirSnapshotDiaRef = useRef(persistirSnapshotDia);
  persistirSnapshotDiaRef.current = persistirSnapshotDia;

  useFocusEffect(
    useCallback(() => {
      capturarParametroRotaRef.current();
      const dataOp = dataOperacaoRef.current;
      const subBase = useAuthStore.getState().currentUser?.sub_base;
      void (async () => {
        await useColetaDaySnapshotStore.getState().hydrate();
        const online = await isOnline();
        if (!online) {
          const snap = snapshotDoDiaAtual(
            useColetaDaySnapshotStore.getState().snapshot,
            dataOp,
            subBase
          );
          const temBasesSessao =
            basesRef.current.length > 0 &&
            (basesDataOperacaoRef.current || "").slice(0, 10) === dataOp.slice(0, 10);
          // Snap do dia com bases: aplica. Snap vazio + lista em memória: preserva UI e re-persiste.
          if (snap && snap.bases.length > 0) {
            aplicarSnapshotOfflineRef.current(snap);
            setCarregandoBases(false);
            return;
          }
          if (temBasesSessao) {
            setCarregandoBases(false);
            void persistirSnapshotDiaRef.current({ basesLista: basesRef.current });
            return;
          }
          // Sem lista útil (frio / só situação persistida): alerta — não aplicar snap com bases:[].
          Alert.alert(
            "Sem conexão",
            `Carregue a lista de ${ownerTipoBaseRef.current ? entidadeLabelLower + "s" : "bases"} com internet neste aparelho para bipar offline.`
          );
          return;
        }
        void carregarBasesRef.current();
        void carregarSituacaoRef.current();
        void carregarConfigRef.current();
      })();
      if (cameraPausadaPorLeituras.current) {
        cameraPausadaPorLeituras.current = false;
        setCameraAtiva(true);
      }
      const baseIdFocus = baseSelecionadaRef.current?.id_base;
      if (baseIdFocus) {
        void carregarResumoBaseRef.current(baseIdFocus);
      }
      return () => {
        // Só ao sair da tela: se não houve lançamento, base volta a Pendente.
        void liberarParticipacaoVaziaAtualRef.current();
      };
    }, [dataOperacao])
  );

  const selecionarBase = useCallback(
    async (item: BaseItem, opts?: { ajudar?: boolean; acrescentarConfirmado?: boolean }) => {
      const baseAnteriorId = baseSelecionada?.id_base;
      const situacaoAnterior = situacaoSelecionadaRef.current;
      const situacaoAtual = situacaoPorBaseId[item.id_base] || situacaoPorNome[item.base];
      const localEstado =
        useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[item.id_base];

      if (!clientePermiteLancamentoColeta(item, dataOperacao, situacaoAtual)) {
        Alert.alert("Fora da agenda", MSG_FORA_AGENDA_COLETA);
        return;
      }
      if (await avisarFinalizarPendente(item.id_base)) return;

      const statusFinalizado =
        situacaoAtual?.status === "coletado" || situacaoAtual?.status === "sem_volume";
      const reabrirParticipacao = deveReabrirParticipacaoNaBase({
        status: situacaoAtual?.status,
        participando: situacaoAtual?.participando,
      });
      const precisaAcrescentar =
        !reabrirParticipacao &&
        (Boolean(localEstado?.finalizadaLocal) ||
          (Boolean(statusFinalizado) && dataOperacao >= hojeOperacaoLocal()));

      if (precisaAcrescentar && !opts?.acrescentarConfirmado) {
        Alert.alert(
          `${entidadeLabel} já finalizada`,
          "Deseja acrescentar pacotes?",
          [
            { text: "Não", style: "cancel" },
            {
              text: "Sim, acrescentar",
              onPress: () => {
                void selecionarBase(item, { ...opts, acrescentarConfirmado: true });
              },
            },
          ]
        );
        return;
      }

      const diaFromSituacao =
        situacaoAtual != null
          ? {
              total: Number(situacaoAtual.total) || 0,
              shopee: Number(situacaoAtual.shopee) || 0,
              mercado_livre: Number(situacaoAtual.mercado_livre) || 0,
              avulso: Number(situacaoAtual.avulso) || 0,
            }
          : null;
      const totaisLocais = localEstado?.totaisLocais;

      if (opts?.acrescentarConfirmado) {
        await useColetaDaySnapshotStore.getState().patchEstadoBase(item.id_base, {
          ...(localEstado || emptyBaseLocalState()),
          finalizadaLocal: false,
          totaisLocais: TOTAIS_VAZIOS,
          pendentesLeitura: 0,
        });
        setManualAcrescentar(true);
        setUltimaLeitura(null);
        setCodigosSessao(new Set());
        // Câmera zera; o card do dia usa situação/resumo (não totaisLocais da sessão).
        setTotaisSessao(TOTAIS_VAZIOS);
        lastTotaisLocaisRef.current = TOTAIS_VAZIOS;
        const seedDia = maxTotaisColeta(diaFromSituacao);
        setTotaisColeta(seedDia);
        setBase(item.base);
        setModalBaseVisible(false);
        void carregarResumoBase(item.id_base, { seedDia });
      } else {
        setManualAcrescentar(false);
        setUltimaLeitura(null);
        setCodigosSessao(new Set());
        // "Nesta leitura" recomeça ao selecionar; totaisLocais só alimenta o dia/outbox.
        setTotaisSessao(TOTAIS_VAZIOS);
        lastTotaisLocaisRef.current =
          totaisLocais && totaisLocais.total > 0 ? { ...totaisLocais } : TOTAIS_VAZIOS;
        // Dia = max(situação, outbox); nunca só a sessão.
        const seedDia = maxTotaisColeta(diaFromSituacao, totaisLocais);
        setTotaisColeta(seedDia);
        setBase(item.base);
        setModalBaseVisible(false);
        void carregarResumoBase(item.id_base, { seedDia });
      }

      // Acréscimo em base já coletada/finalizada: não chama iniciar (API 409).
      if (opts?.acrescentarConfirmado || (statusFinalizado && dataOperacao >= hojeOperacaoLocal())) {
        if (baseAnteriorId && baseAnteriorId !== item.id_base) {
          void liberarParticipacaoVaziaAtual(situacaoAnterior);
        }
        void carregarSituacao();
        return;
      }
      if (situacaoAtual?.participando) {
        void carregarSituacao();
        return;
      }

      const metodo: "codigo" | "coleta_manual" =
        (configColeta?.permite_leitura ?? permiteLeituraColeta(currentUser)) ? "codigo" : "coleta_manual";

      // Troca de base sem lançamento: libera a anterior (backend também cobre no iniciar).
      if (baseAnteriorId && baseAnteriorId !== item.id_base && (await isOnline())) {
        await liberarParticipacaoVaziaAtual(situacaoAnterior);
      }

      // PRD-020: offline — só seleção local; iniciar lazy no sync.
      if (!(await isOnline())) {
        await useColetaDaySnapshotStore.getState().patchEstadoBase(item.id_base, {
          ...(localEstado || emptyBaseLocalState()),
          finalizadaLocal: false,
        });
        return;
      }

      try {
        const exec = await iniciarColetaOperacional(item.id_base, {
          metodo,
          ajudar: Boolean(opts?.ajudar) || isRetroativo,
          ...(isRetroativo ? { data_operacao: dataOperacao } : {}),
        });
        const idExec = Number(exec?.id_execucao) || 0;
        if (idExec > 0) {
          await useColetaDaySnapshotStore.getState().patchEstadoBase(item.id_base, {
            idExecucao: idExec,
            finalizadaLocal: false,
          });
        }
        await carregarSituacao();
      } catch (error: unknown) {
        const axiosError = error as {
          response?: { status?: number; data?: { detail?: unknown } };
        };
        const status = axiosError?.response?.status;
        const detail = axiosError?.response?.data?.detail;
        const parsed = parseApiDetailObject(detail);
        const detailObj = parsed
          ? {
              mensagem: typeof parsed.mensagem === "string" ? parsed.mensagem : undefined,
              pode_ajudar: Boolean(parsed.pode_ajudar),
              participantes: Array.isArray(parsed.participantes)
                ? parsed.participantes.filter((p): p is string => typeof p === "string")
                : [],
            }
          : null;

        if (status === 409 && detailObj?.pode_ajudar && !isRetroativo) {
          const nomes = detailObj.participantes.join(", ") || "outro usuário";
          Alert.alert(
            "Base em coleta",
            detailObj.mensagem || `Esta base já está em coleta por ${nomes}. Deseja ajudar?`,
            [
              {
                text: "Não",
                style: "cancel",
                onPress: () => {
                  limparSelecaoLocal();
                  void carregarSituacao();
                  setModalBaseVisible(true);
                },
              },
              {
                text: "Ajudar",
                onPress: () => {
                  void selecionarBase(item, { ajudar: true });
                },
              },
            ]
          );
          return;
        }

        const msg =
          detailObj?.mensagem ||
          (typeof detail === "string" && !parsed ? detail : null) ||
          formatApiError(error, "Não foi possível iniciar a coleta.");
        // Base já coletada: mantém seleção local e só atualiza situação.
        if (status === 409 && /já foi coletad/i.test(msg)) {
          void carregarSituacao();
          return;
        }
        limparSelecaoLocal();
        Alert.alert(status === 422 ? "Fora da agenda" : "Atenção", msg);
        void carregarSituacao();
      }
    },
    [
      baseSelecionada?.id_base,
      carregarResumoBase,
      carregarSituacao,
      configColeta?.permite_leitura,
      currentUser,
      dataOperacao,
      avisarFinalizarPendente,
      entidadeLabel,
      isRetroativo,
      liberarParticipacaoVaziaAtual,
      limparSelecaoLocal,
      maxTotaisColeta,
      situacaoPorBaseId,
      situacaoPorNome,
    ]
  );

  const handleNavEndereco = useCallback(
    async (app: NavigationApp) => {
      if (!enderecoSelecionado) {
        Alert.alert("Atenção", "Endereço indisponível para este cadastro.");
        return;
      }
      setModalNavegarVisible(false);
      await openNavigationByAddress(app, enderecoSelecionado);
    },
    [enderecoSelecionado]
  );

  const toggleGrupoPicker = useCallback((status: ColetaStatusFiltro) => {
    setGruposExpandidos((prev) => ({ ...prev, [status]: !prev[status] }));
  }, []);

  const gruposPicker = useMemo(
    () =>
      (
        [
          { status: "pendente" as const, items: basesPendentesPicker },
          { status: "em_coleta" as const, items: basesEmColetaPicker },
          { status: "sem_volume" as const, items: basesSemVolumePicker },
          { status: "coletado" as const, items: basesColetadasPicker },
        ] as const
      ).filter((g) => g.items.length > 0),
    [basesPendentesPicker, basesEmColetaPicker, basesSemVolumePicker, basesColetadasPicker]
  );

  const feedbackColors = useCallback((tipo: FeedbackTipo) => {
    if (tipo === "sucesso") return { bg: "rgba(25,135,84,0.16)", border: "rgba(25,135,84,0.4)", fg: "#198754" };
    if (tipo === "duplicado" || tipo === "aviso") {
      return { bg: "rgba(255,193,7,0.18)", border: "rgba(200,150,0,0.4)", fg: "#856404" };
    }
    if (tipo === "erro") return { bg: "rgba(220,53,69,0.16)", border: "rgba(220,53,69,0.4)", fg: "#dc3545" };
    return { bg: "rgba(13,110,253,0.16)", border: "rgba(13,110,253,0.36)", fg: "#0d6efd" };
  }, []);

  const renderFeedbackStrip = useCallback(
    (variant: "main" | "camera") => {
      if (!feedbackVisual) return null;
      const c = feedbackColors(feedbackVisual.tipo);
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
    },
    [feedbackColors, feedbackVisual, styles.cameraFeedbackAbs, styles.feedbackCodigo, styles.feedbackStrip, styles.feedbackTitulo]
  );

  const podeLerColeta = effectivePodeLerColeta(currentUser);
  const ignorarColeta = Boolean(currentUser?.ignorar_coleta);
  const mostrarLeitura = (configColeta?.permite_leitura ?? permiteLeituraColeta(currentUser)) && podeLerColeta;
  const mostrarManual = configColeta?.permite_manual ?? permiteManualColeta(currentUser);
  const podeManual = effectivePodeDigitarCodigoManual(currentUser);
  const podeLancarAvulso = effectivePodeCriarAvulsoColeta(currentUser);
  const podeMarcarSemVolume = isAdminOperadorRole(currentUser?.role);
  const podeDefinirTamanho = isAdminOperadorRole(currentUser?.role);
  const subBase = currentUser?.sub_base ?? "";
  const hideStaffBadges = isStaffOperacaoRole(currentUser?.role);

  const resumo = totaisColeta;
  const resumoSessao = totaisSessao;
  const codigosLidosSessao = codigosSessao;
  const coletaJaFinalizada =
    situacaoSelecionada?.status === "coletado" || situacaoSelecionada?.status === "sem_volume";
  const emAcrescento = manualAcrescentar || (isRetroativo && totaisColeta.total > 0);
  const coletaFinalizadaSemAcrescimo = coletaJaFinalizada && !emAcrescento;

  const pedirAcrescentarSeNecessario = useCallback((): Promise<boolean> => {
    const fechadaNoServidor =
      baseSelecionada?.id_base != null &&
      coletaFechadaNoServidorRef.current === baseSelecionada.id_base;
    if ((!coletaJaFinalizada && !fechadaNoServidor) || manualAcrescentar) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      Alert.alert(
        `${entidadeLabel} já finalizada`,
        "Deseja acrescentar pacotes?",
        [
          { text: "Não", style: "cancel", onPress: () => resolve(false) },
          {
            text: "Sim, acrescentar",
            onPress: () => {
              void (async () => {
                const baseId = baseSelecionada?.id_base;
                if (baseId != null) {
                  const localEstado =
                    useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId];
                  await useColetaDaySnapshotStore.getState().patchEstadoBase(baseId, {
                    ...(localEstado || emptyBaseLocalState()),
                    finalizadaLocal: false,
                  });
                }
                coletaFechadaNoServidorRef.current = null;
                setManualAcrescentar(true);
                resolve(true);
              })();
            },
          },
        ]
      );
    });
  }, [baseSelecionada?.id_base, coletaJaFinalizada, entidadeLabel, manualAcrescentar]);

  const garantirColetaIniciada = useCallback(async () => {
    if (!baseSelecionada) return false;
    if (
      !clientePermiteLancamentoColeta(baseSelecionada, dataOperacao, situacaoSelecionada)
    ) {
      Alert.alert("Fora da agenda", MSG_FORA_AGENDA_COLETA);
      return false;
    }
    if (await avisarFinalizarPendente(baseSelecionada.id_base)) return false;
    if (situacaoSelecionada?.participando) {
      if (!isRetroativo) return true;
    }
    if (
      !isRetroativo &&
      (situacaoSelecionada?.status === "coletado" ||
        situacaoSelecionada?.status === "sem_volume")
    ) {
      return true;
    }
    // Base ainda Em coleta e participação própria encerrada: reabre no iniciar.
    const metodo: "codigo" | "coleta_manual" =
      (configColeta?.permite_leitura ?? permiteLeituraColeta(currentUser)) ? "codigo" : "coleta_manual";
    const iniciar = async (ajudar: boolean) => {
      const exec = await iniciarColetaOperacional(baseSelecionada.id_base, {
        metodo,
        ajudar: ajudar || isRetroativo,
        ...(isRetroativo ? { data_operacao: dataOperacao } : {}),
      });
      const idExec = Number(exec?.id_execucao) || 0;
      await useColetaDaySnapshotStore.getState().patchEstadoBase(baseSelecionada.id_base, {
        ...(idExec > 0 ? { idExecucao: idExec } : {}),
        finalizadaLocal: false,
      });
      coletaFechadaNoServidorRef.current = null;
      await carregarSituacao();
    };
    try {
      await iniciar(false);
    } catch (error) {
      const axiosError = error as {
        response?: { status?: number; data?: { detail?: unknown } };
      };
      if (axiosError?.response?.status === 422) {
        Alert.alert("Fora da agenda", formatApiError(error, MSG_FORA_AGENDA_COLETA));
        void carregarSituacao();
        return false;
      }
      if (axiosError?.response?.status === 409) {
        const detail = axiosError.response?.data?.detail;
        const parsed = parseApiDetailObject(detail);
        const msg = formatApiError(error, "Não foi possível iniciar a coleta.");
        if (parsed && Boolean(parsed.pode_ajudar) && !isRetroativo) {
          const nomes = Array.isArray(parsed.participantes)
            ? parsed.participantes.filter((p): p is string => typeof p === "string").join(", ")
            : "";
          return await new Promise<boolean>((resolve) => {
            Alert.alert(
              "Base em coleta",
              (typeof parsed.mensagem === "string" && parsed.mensagem) ||
                `Esta base já está em coleta por ${nomes || "outro usuário"}. Deseja ajudar?`,
              [
                {
                  text: "Não",
                  style: "cancel",
                  onPress: () => {
                    void carregarSituacao();
                    resolve(false);
                  },
                },
                {
                  text: "Ajudar",
                  onPress: () => {
                    void (async () => {
                      try {
                        await iniciar(true);
                        resolve(true);
                      } catch (erroAjudar) {
                        Alert.alert(
                          "Atenção",
                          formatApiError(erroAjudar, "Não foi possível iniciar a coleta.")
                        );
                        void carregarSituacao();
                        resolve(false);
                      }
                    })();
                  },
                },
              ]
            );
          });
        }
        if (/já foi coletad/i.test(msg)) {
          coletaFechadaNoServidorRef.current = baseSelecionada.id_base;
          await carregarSituacao();
          return true;
        }
        Alert.alert("Atenção", msg);
        void carregarSituacao();
        return false;
      }
      void carregarSituacao();
    }
    return true;
  }, [
    avisarFinalizarPendente,
    baseSelecionada,
    carregarSituacao,
    configColeta?.permite_leitura,
    currentUser,
    dataOperacao,
    isRetroativo,
    situacaoSelecionada,
  ]);

  const ensurePermissionAndOpenCamera = useCallback(async () => {
    if (!base.trim()) {
      Alert.alert(
        `${entidadeLabel} obrigatóri${ownerTipoBase ? "o" : "a"}`,
        `Selecione ${entidadeArticle} ${entidadeLabelLower} antes de iniciar as leituras.`
      );
      return;
    }
    const ok = await garantirColetaIniciada();
    if (!ok) return;
    const podeAcrescentar = await pedirAcrescentarSeNecessario();
    if (!podeAcrescentar) return;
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
  }, [
    base,
    entidadeLabel,
    entidadeLabelLower,
    entidadeArticle,
    garantirColetaIniciada,
    ownerTipoBase,
    pedirAcrescentarSeNecessario,
    permission,
    requestPermission,
  ]);

  const openPhysicalScanner = useCallback(async () => {
    if (!base.trim()) {
      Alert.alert(
        `${entidadeLabel} obrigatóri${ownerTipoBase ? "o" : "a"}`,
        `Selecione ${entidadeArticle} ${entidadeLabelLower} antes de iniciar as leituras.`
      );
      return;
    }
    if (!podeLerColeta || ignorarColeta) return;
    const ok = await garantirColetaIniciada();
    if (!ok) return;
    const podeAcrescentar = await pedirAcrescentarSeNecessario();
    if (!podeAcrescentar) return;
    setModoLeitorFisico(true);
    setModoManual(false);
    setCameraAtiva(true);
  }, [
    base,
    entidadeLabel,
    entidadeLabelLower,
    entidadeArticle,
    garantirColetaIniciada,
    ignorarColeta,
    ownerTipoBase,
    pedirAcrescentarSeNecessario,
    podeLerColeta,
  ]);

  const abrirQuantidades = useCallback(async () => {
    if (!baseSelecionada) {
      Alert.alert(
        `${entidadeLabel} obrigatóri${ownerTipoBase ? "o" : "a"}`,
        `Selecione ${entidadeArticle} ${entidadeLabelLower} antes de informar as quantidades.`
      );
      return;
    }
    const ok = await garantirColetaIniciada();
    if (!ok) return;
    const podeAcrescentar = await pedirAcrescentarSeNecessario();
    if (!podeAcrescentar) return;
    if (!manualAcrescentar) {
      const meu = situacaoSelecionada?.participantes?.find((p) => p.user_id === currentUserId);
      const volumeProprio = (Number(meu?.total) || 0) > 0;
      setManualAcrescentar(volumeProprio || (isRetroativo && totaisColeta.total > 0));
    }
    setGQtd({});
    setGAberto(false);
    setQuantidadesVisible(true);
    if (podeDefinirTamanho) {
      listarCategoriasG()
        .then(setCategoriasG)
        .catch(() => setCategoriasG([]));
    }
  }, [
    baseSelecionada,
    entidadeArticle,
    entidadeLabel,
    entidadeLabelLower,
    currentUserId,
    garantirColetaIniciada,
    isRetroativo,
    manualAcrescentar,
    ownerTipoBase,
    pedirAcrescentarSeNecessario,
    podeDefinirTamanho,
    situacaoSelecionada?.participantes,
    totaisColeta.total,
  ]);

  const baseJaTemVolumeConhecido = useCallback(() => {
    const localEstado =
      baseSelecionada?.id_base != null
        ? useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseSelecionada.id_base]
        : undefined;
    const totalSituacao = Number(situacaoSelecionada?.total) || 0;
    const totalResumo = Number(totaisColeta.total) || 0;
    const totalLocal = Number(localEstado?.totaisLocais?.total) || 0;
    const pendentes = Number(localEstado?.pendentesLeitura) || 0;
    const totalParticipantes = (situacaoSelecionada?.participantes || []).reduce(
      (acc, p) => acc + (Number(p.total) || 0),
      0
    );
    return (
      totalSituacao > 0 ||
      totalResumo > 0 ||
      totalLocal > 0 ||
      pendentes > 0 ||
      totalParticipantes > 0
    );
  }, [baseSelecionada?.id_base, situacaoSelecionada, totaisColeta.total]);

  const salvarQuantidades = useCallback(async () => {
    if (!baseSelecionada) return;
    if (await avisarFinalizarPendente(baseSelecionada.id_base)) return;
    const numero = (value: string) => {
      const n = Number.parseInt(String(value || "0").replace(/\D/g, ""), 10);
      return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const acrescentar = manualAcrescentar || (isRetroativo && totaisColeta.total > 0);
    if (acrescentar && semVolume) {
      Alert.alert("Atenção", "No acréscimo, informe a quantidade a somar (não use Sem volume).");
      return;
    }
    if (semVolume && baseJaTemVolumeConhecido()) {
      Alert.alert(
        "Não é possível marcar",
        "Esta base já possui pacotes coletados neste dia. Não é possível marcar sem volume."
      );
      return;
    }
    const valores = semVolume
      ? { shopee: 0, mercado_livre: 0, avulso: 0 }
      : { shopee: numero(quantidadeShopee), mercado_livre: numero(quantidadeFlex), avulso: numero(quantidadeAvulso) };
    if (!semVolume && valores.shopee + valores.mercado_livre + valores.avulso === 0) {
      Alert.alert(
        acrescentar ? "Informe o acréscimo" : "Informe as quantidades",
        acrescentar
          ? "Preencha ao menos uma quantidade a somar."
          : "Preencha ao menos uma quantidade."
      );
      return;
    }
    const gCategorias = semVolume
      ? []
      : categoriasG
          .map((c) => ({
            categoria_g_id: c.id,
            shopee: numero(gQtd[`${c.id}:shopee`] ?? ""),
            ml: numero(gQtd[`${c.id}:ml`] ?? ""),
            avulso: numero(gQtd[`${c.id}:avulso`] ?? ""),
          }))
          .filter((g) => g.shopee + g.ml + g.avulso > 0);
    const somaG = (k: "shopee" | "ml" | "avulso") => gCategorias.reduce((s, g) => s + g[k], 0);
    const excedido = (
      [
        ["Shopee", somaG("shopee"), valores.shopee],
        ["Flex", somaG("ml"), valores.mercado_livre],
        ["Avulso", somaG("avulso"), valores.avulso],
      ] as const
    ).find(([, g, total]) => g > total);
    if (excedido) {
      const [rotulo, g, total] = excedido;
      Alert.alert(
        "Pacotes grandes",
        `${rotulo}: ${g} ${g === 1 ? "pacote grande" : "pacotes grandes"}, mas só ${total} no total.`
      );
      return;
    }
    setLoading(true);
    try {
      await enqueueColetaQuantidades({
        baseId: baseSelecionada.id_base,
        baseNome: baseSelecionada.base || base.trim(),
        dataOperacao,
        quantidades: {
          ...valores,
          sem_volume: semVolume,
          ...(acrescentar ? { acrescentar: true } : {}),
          ...(gCategorias.length ? { g_categorias: gCategorias } : {}),
        },
      });
      setQuantidadesVisible(false);
      setQuantidadeShopee("0");
      setQuantidadeFlex("0");
      setQuantidadeAvulso("0");
      setSemVolume(false);
      // Em acréscimo, mantém o flag para o botão Finalizar não voltar a "Coleta finalizada".
      if (!acrescentar) {
        setManualAcrescentar(false);
      }
      playSound("success");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const offlineHint = (await isOnline())
        ? ""
        : " Será enviado ao sincronizar.";
      pushFeedback(
        "sucesso",
        (acrescentar ? "Quantidades acrescentadas." : "Quantidades registradas.") + offlineHint
      );
      void carregarSituacao();
      if (baseSelecionada?.id_base) {
        void carregarResumoBase(baseSelecionada.id_base);
      }
    } catch (error) {
      const axiosError = error as { response?: { status?: number } };
      Alert.alert(
        axiosError?.response?.status === 422 ? "Fora da agenda" : "Não foi possível salvar",
        formatApiError(error, axiosError?.response?.status === 422 ? MSG_FORA_AGENDA_COLETA : "Tente novamente.")
      );
    } finally {
      setLoading(false);
    }
  }, [
    base,
    baseJaTemVolumeConhecido,
    baseSelecionada,
    carregarResumoBase,
    carregarSituacao,
    categoriasG,
    dataOperacao,
    gQtd,
    isRetroativo,
    manualAcrescentar,
    quantidadeAvulso,
    quantidadeFlex,
    quantidadeShopee,
    avisarFinalizarPendente,
    pushFeedback,
    semVolume,
    totaisColeta.total,
  ]);

  const handleMarcarSemVolume = useCallback(() => {
    if (!baseSelecionada) {
      Alert.alert("Selecione a base", `Selecione ${entidadeArticle} ${entidadeLabelLower} antes.`);
      return;
    }
    if (!podeMarcarSemVolume) {
      Alert.alert("Sem permissão", "Somente root, admin ou operador pode marcar sem volume.");
      return;
    }
    if (baseJaTemVolumeConhecido()) {
      Alert.alert(
        "Não é possível marcar",
        "Esta base já possui pacotes coletados neste dia. Não é possível marcar sem volume."
      );
      return;
    }
    Alert.alert(
      "Marcar sem volume",
      `Confirma que não houve coleta nesta ${entidadeLabelLower} hoje?`,
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Confirmar",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setLoading(true);
              try {
                if (baseJaTemVolumeConhecido()) {
                  Alert.alert(
                    "Não é possível marcar",
                    "Esta base já possui pacotes coletados neste dia. Não é possível marcar sem volume."
                  );
                  return;
                }
                await enqueueColetaFinalizar({
                  baseId: baseSelecionada.id_base,
                  baseNome: baseSelecionada.base,
                  dataOperacao,
                  idExecucao: situacaoSelecionada?.id_execucao ?? null,
                  modo: "sem_volume",
                });
                playSound("success");
                void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                pushFeedback("sucesso", "Sem volume registrado. Será enviado ao sincronizar.");
                limparSelecaoLocal();
                setSituacaoPorBaseId((prev) => {
                  const atual = prev[baseSelecionada.id_base];
                  if (!atual) return prev;
                  return {
                    ...prev,
                    [baseSelecionada.id_base]: {
                      ...atual,
                      status: statusAposFinalizarLocal({
                        statusAtual: atual.status,
                        participantes: atual.participantes,
                        currentUserId,
                        modoFinalizar: "sem_volume",
                      }),
                      participando: false,
                    },
                  };
                });
              } catch (error) {
                Alert.alert(
                  "Não foi possível marcar",
                  formatApiError(error, "Tente novamente.")
                );
              } finally {
                setLoading(false);
              }
            })();
          },
        },
      ]
    );
  }, [
    baseJaTemVolumeConhecido,
    baseSelecionada,
    currentUserId,
    dataOperacao,
    entidadeArticle,
    entidadeLabelLower,
    limparSelecaoLocal,
    podeMarcarSemVolume,
    pushFeedback,
    situacaoSelecionada?.id_execucao,
  ]);

  const handleFinalizarColeta = useCallback(async () => {
    const baseId = baseSelecionada?.id_base;
    const baseNome = baseSelecionada?.base || base.trim();
    if (!baseId || !baseNome) {
      Alert.alert("Finalize depois", `Selecione ${entidadeArticle} ${entidadeLabelLower} antes de finalizar.`);
      return;
    }
    const localEstado =
      useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId];
    const idExecucao =
      situacaoSelecionada?.id_execucao || localEstado?.idExecucao || undefined;
    const totalLocal = totaisColeta.total ?? 0;
    if (totalLocal <= 0 && situacaoSelecionada?.status !== "sem_volume") {
      const meu = situacaoSelecionada?.participantes?.find((p) => p.user_id === currentUserId);
      if (!meu || ((meu.total ?? 0) <= 0 && !meu.sem_volume)) {
        if ((localEstado?.totaisLocais?.total ?? 0) <= 0) {
          Alert.alert(
            "Finalize depois",
            "Registre ao menos um pacote ou marque sem volume antes de finalizar."
          );
          return;
        }
      }
    }
    const tinhaFalhaSync = baseTemVolumeColetaPendente(baseId);
    setLoading(true);
    try {
      await enqueueColetaFinalizar({
        baseId,
        baseNome,
        dataOperacao,
        idExecucao: idExecucao ?? null,
        modo: "coletado",
      });
      playSound("success");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (tinhaFalhaSync) {
        pushFeedback(
          "aviso",
          "Coleta finalizada localmente. Ainda há pacotes com erro de envio — toque em Tentar de novo na Fila."
        );
      } else {
        pushFeedback("sucesso", "Coleta finalizada. Será enviada ao sincronizar.");
      }
      // Não pinta "Coletada" no enqueue — badge só após sync OK (finalizar fora da outbox).
      // Mantém base + resumo; troca de base continua manual. Volume/finalizar seguem na outbox.
      fecharModosLeitura();
    } catch (error) {
      Alert.alert("Não foi possível finalizar", formatApiError(error, "Tente novamente."));
    } finally {
      setLoading(false);
    }
  }, [
    base,
    baseSelecionada?.base,
    baseSelecionada?.id_base,
    currentUserId,
    dataOperacao,
    entidadeArticle,
    entidadeLabelLower,
    fecharModosLeitura,
    pushFeedback,
    situacaoSelecionada,
    totaisColeta.total,
  ]);

  const handleSairDaColeta = useCallback(() => {
    const idExecucao = situacaoSelecionada?.id_execucao;
    if (!idExecucao || !podeVoltarPendente) return;
    Alert.alert(
      "Sair da coleta?",
      "Sem pacotes — a base será liberada para você escolher outra.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Sair da coleta",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setLoading(true);
              try {
                await liberarParticipacaoColeta(idExecucao);
                limparSelecaoLocal();
                pushFeedback("sucesso", "Você saiu da coleta. Pode escolher outra base.");
                void carregarSituacao();
              } catch (error) {
                Alert.alert(
                  "Não foi possível sair",
                  formatApiError(error, "Se já houver volume, finalize a coleta.")
                );
                void carregarSituacao();
              } finally {
                setLoading(false);
              }
            })();
          },
        },
      ]
    );
  }, [
    carregarSituacao,
    limparSelecaoLocal,
    podeVoltarPendente,
    pushFeedback,
    situacaoSelecionada?.id_execucao,
  ]);

  const handleVoltarComPendencia = useCallback(() => {
    const fechar = () => {
      setCameraAtiva(false);
    };
    const emColetaComVolume =
      situacaoSelecionada?.status === "em_coleta" &&
      ((totaisColeta.total ?? 0) > 0 ||
        Boolean(
          situacaoSelecionada?.participantes?.some(
            (p) => p.user_id === currentUserId && ((p.total ?? 0) > 0 || p.sem_volume)
          )
        ));
    if (!emColetaComVolume) {
      fechar();
      return;
    }
    Alert.alert("Sair sem finalizar?", "Há leituras nesta base ainda não finalizadas.", [
      { text: "Continuar lendo", style: "cancel" },
      {
        text: "Sair sem finalizar",
        style: "destructive",
        onPress: fechar,
      },
      {
        text: "Finalizar agora",
        onPress: () => void handleFinalizarColeta(),
      },
    ]);
  }, [currentUserId, handleFinalizarColeta, situacaoSelecionada, totaisColeta.total]);

  const handleHeaderBack = useCallback(() => {
    if (cameraAtiva) {
      handleVoltarComPendencia();
      return;
    }
    const emColetaComVolume =
      situacaoSelecionada?.status === "em_coleta" &&
      ((totaisColeta.total ?? 0) > 0 ||
        Boolean(
          situacaoSelecionada?.participantes?.some(
            (p) => p.user_id === currentUserId && ((p.total ?? 0) > 0 || p.sem_volume)
          )
        ));
    if (emColetaComVolume) {
      Alert.alert("Sair sem finalizar?", "Há leituras nesta base ainda não finalizadas.", [
        { text: "Continuar", style: "cancel" },
        { text: "Sair sem finalizar", style: "destructive", onPress: () => navigation.goBack() },
        { text: "Finalizar agora", onPress: () => void handleFinalizarColeta() },
      ]);
      return;
    }

    const alvo = getParticipacaoVaziaLiberavel();
    if (!alvo?.id_execucao) {
      navigation.goBack();
      return;
    }

    void (async () => {
      setLoading(true);
      try {
        await liberarParticipacaoColeta(alvo.id_execucao!);
        limparSelecaoLocal();
        navigation.goBack();
      } catch (error) {
        Alert.alert(
          "Não foi possível sair",
          formatApiError(error, "Tente novamente ou use Sair da coleta.")
        );
      } finally {
        setLoading(false);
      }
    })();
  }, [
    cameraAtiva,
    currentUserId,
    getParticipacaoVaziaLiberavel,
    handleFinalizarColeta,
    handleVoltarComPendencia,
    limparSelecaoLocal,
    navigation,
    situacaoSelecionada,
    totaisColeta.total,
  ]);

  const processarLeitura = useCallback(
    async (raw: string, origem: "camera" | "manual" | "leitor") => {
      const baseTrimmed = base.trim();
      if (!podeLerColeta) {
        pushFeedback("info", "Sem permissão para leitura de coletas.");
        Alert.alert("Sem permissão", "Seu usuário não possui permissão para leitura de coletas.");
        return;
      }
      if (ignorarColeta) {
        pushFeedback("info", "Fluxo de coletas desativado para este owner.");
        Alert.alert(
          "Coletas desativadas",
          "Este owner está configurado para não utilizar o fluxo de coletas."
        );
        return;
      }
      if (!baseTrimmed) {
        pushFeedback("info", `Selecione ${entidadeArticle} ${entidadeLabelLower} antes de iniciar.`);
        Alert.alert(
          `${entidadeLabel} obrigatóri${ownerTipoBase ? "o" : "a"}`,
          `Selecione ${entidadeArticle} ${entidadeLabelLower} para registrar as coletas.`
        );
        return;
      }

      const baseIdPendente = baseSelecionada?.id_base;
      if (baseIdPendente && (await avisarFinalizarPendente(baseIdPendente))) return;

      const podeAcrescentar = await pedirAcrescentarSeNecessario();
      if (!podeAcrescentar) return;

      const c = String(raw || "").trim();
      if (!c || scanLocked.current) return;
      const codeKey = c.toUpperCase();
      if (codigosLidosSessao.has(codeKey)) {
        if (shouldNotifyDuplicate(`sess:${codeKey}`)) {
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("duplicado", "Código já lido nesta sessão.", codeKey);
        }
        return;
      }
      if (isRecentlyScanned(c)) {
        if (shouldNotifyDuplicate(`frame:${codeKey}`)) {
          playSound("warn");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          pushFeedback("duplicado", "Código já está em processamento.", codeKey);
        }
        return;
      }
      markScanned(c);
      scanLocked.current = true;

      const classified = classifyCodigo(c);
      if (!classified.ok || !classified.codigo || !classified.servico) {
        scanLocked.current = false;
        playSound("warn");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        pushFeedback("erro", classified.motivo || "Código não reconhecido", c.slice(0, 80));
        Alert.alert(
          "Código não reconhecido",
          classified.motivo || "Este padrão de código não está configurado para coleta."
        );
        return;
      }

      const codigoNorm = classified.codigo;
      const servico = classified.servico;

      if (codigosLidosSessao.has(codigoNorm.toUpperCase())) {
        scanLocked.current = false;
        playSound("warn");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        pushFeedback("duplicado", "Código já lido nesta sessão.", codigoNorm);
        return;
      }

      const baseId = baseSelecionada?.id_base;
      if (!baseId) {
        scanLocked.current = false;
        Alert.alert(
          `${entidadeLabel} obrigatóri${ownerTipoBase ? "o" : "a"}`,
          `Selecione ${entidadeArticle} ${entidadeLabelLower} para registrar as coletas.`
        );
        return;
      }

      const snapDia = snapshotDoDiaAtual(
        useColetaDaySnapshotStore.getState().snapshot,
        dataOperacao,
        currentUser?.sub_base
      );
      const temBasesSessao =
        basesRef.current.length > 0 &&
        (basesDataOperacaoRef.current || "").slice(0, 10) === dataOperacao.slice(0, 10);
      const baseOk =
        !!baseSelecionada &&
        temBasesSessao &&
        basesRef.current.some((b) => b.id_base === baseSelecionada.id_base);
      // Offline: exige snap do dia OU base selecionada na lista carregada neste dataOperacao.
      if (!(await isOnline()) && !snapDia && !baseOk) {
        scanLocked.current = false;
        Alert.alert(
          "Sem conexão",
          `Carregue a lista de ${ownerTipoBase ? entidadeLabelLower + "s" : "bases"} com internet neste aparelho para bipar offline.`
        );
        return;
      }

      setCodigosSessao((prev) => {
        const next = new Set(prev);
        next.add(codigoNorm.toUpperCase());
        return next;
      });
      setUltimaLeitura({ codigo: codigoNorm, servico, status: "pendente" });
      if (origem === "manual") {
        setCodigoInput("");
      }

      setLoading(true);
      try {
        await enqueueColetaLeitura({
          baseId,
          baseNome: baseTrimmed,
          dataOperacao,
          item: {
            codigo: codigoNorm,
            servico,
            ...(classified.qr_payload_raw
              ? { qr_payload_raw: classified.qr_payload_raw }
              : {}),
          },
        });
        const locaisApos =
          useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[baseId]
            ?.totaisLocais;
        if (locaisApos) {
          lastTotaisLocaisRef.current = {
            shopee: Number(locaisApos.shopee) || 0,
            mercado_livre: Number(locaisApos.mercado_livre) || 0,
            avulso: Number(locaisApos.avulso) || 0,
            total:
              (Number(locaisApos.shopee) || 0) +
              (Number(locaisApos.mercado_livre) || 0) +
              (Number(locaisApos.avulso) || 0),
          };
        }
        setUltimaLeitura({ codigo: codigoNorm, servico, status: "enviado" });
        // enqueueColetaLeitura já bumpa totaisLocais. Card do dia e sessão sobem no bip.
        setTotaisSessao((prev) => incrementarServicoTotais(prev, servico));
        setTotaisColeta((prev) => incrementarServicoTotais(prev, servico));
        playSound("success");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        pushFeedback("sucesso", "Coleta registrada. Será enviada ao sincronizar.", codigoNorm);
      } catch (err) {
        setCodigosSessao((prev) => {
          const next = new Set(prev);
          next.delete(codigoNorm.toUpperCase());
          return next;
        });
        setUltimaLeitura({ codigo: codigoNorm, servico, status: "erro" });
        playSound("error");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        const mensagemErro = formatApiError(err, "Falha ao registrar a coleta.");
        pushFeedback("erro", mensagemErro, codigoNorm);
        Alert.alert("Erro ao enfileirar", mensagemErro);
      } finally {
        setLoading(false);
        setTimeout(() => {
          scanLocked.current = false;
        }, 400);
      }
    },
    [
      base,
      baseSelecionada?.id_base,
      codigosLidosSessao,
      dataOperacao,
      entidadeLabel,
      entidadeLabelLower,
      entidadeArticle,
      ignorarColeta,
      incrementarServicoTotais,
      ownerTipoBase,
      avisarFinalizarPendente,
      pedirAcrescentarSeNecessario,
      podeLerColeta,
      pushFeedback,
    ]
  );

  const handleRegistrarManual = useCallback(async () => {
    const c = codigoInput.trim();
    if (!c) {
      Alert.alert("Atenção", "Digite o código para registrar.");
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
      localPhotoUris?: string[];
      campos?: Record<string, string>;
    }) => {
      const baseTrimmed = base.trim();
      if (!baseTrimmed || !baseSelecionada?.id_base) {
        throw new Error(
          `Selecione ${entidadeArticle} ${entidadeLabelLower} antes de lançar o avulso.`
        );
      }
      const ok = await garantirColetaIniciada();
      if (!ok) return;
      const podeAcrescentar = await pedirAcrescentarSeNecessario();
      if (!podeAcrescentar) return;
      setLoading(true);
      try {
        const online = await isOnline();
        const localUris = payload.localPhotoUris || [];
        if (!online || localUris.length > 0) {
          await enqueueColetaAvulso({
            baseId: baseSelecionada.id_base,
            baseNome: baseTrimmed,
            dataOperacao,
            identificacao: payload.identificacao,
            quantidade: payload.quantidade,
            photoUris: localUris,
            fotoObrigatoria: effectiveAvulsoExigeFoto(currentUser),
            campos: payload.campos,
          });
          const qtd = Math.max(1, Number(payload.quantidade) || 1);
          const locaisApos =
            useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[
              baseSelecionada.id_base
            ]?.totaisLocais;
          if (locaisApos) {
            lastTotaisLocaisRef.current = {
              shopee: Number(locaisApos.shopee) || 0,
              mercado_livre: Number(locaisApos.mercado_livre) || 0,
              avulso: Number(locaisApos.avulso) || 0,
              total:
                (Number(locaisApos.shopee) || 0) +
                (Number(locaisApos.mercado_livre) || 0) +
                (Number(locaisApos.avulso) || 0),
            };
          }
          setTotaisSessao((prev) => {
            let next = prev;
            for (let i = 0; i < qtd; i += 1) next = incrementarServicoTotais(next, "Avulso");
            return next;
          });
          setTotaisColeta((prev) => {
            let next = prev;
            for (let i = 0; i < qtd; i += 1) next = incrementarServicoTotais(next, "Avulso");
            return next;
          });
          setUltimaLeitura({
            codigo: payload.identificacao?.trim() || "Avulso",
            servico: "Avulso",
            status: "enviado",
          });
          setAvulsoModalVisible(false);
          playSound("success");
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          pushFeedback(
            "sucesso",
            "Avulso salvo neste aparelho. Envia quando houver internet."
          );
          return;
        }

        const result = await lancarAvulsoColeta({
          base: baseTrimmed,
          identificacao: payload.identificacao,
          quantidade: payload.quantidade,
          fotoObjectKeys: payload.fotoObjectKeys,
          photoIds: payload.photoIds,
          campos: payload.campos,
          ...(isRetroativo ? { dataOperacao } : {}),
        });
        const ultimoCodigo = result.codigos.at(-1) || result.saidas.at(-1)?.codigo || "";
        if (ultimoCodigo) {
          setUltimaLeitura({
            codigo: ultimoCodigo,
            servico: "Avulso",
            status: "enviado",
          });
          setCodigosSessao((prev) => {
            const next = new Set(prev);
            result.codigos.forEach((c) => next.add(String(c).toUpperCase()));
            return next;
          });
        }
        const qtdOnline = Math.max(1, Number(payload.quantidade) || result.codigos.length || 1);
        setTotaisSessao((prev) => {
          let next = prev;
          for (let i = 0; i < qtdOnline; i += 1) next = incrementarServicoTotais(next, "Avulso");
          return next;
        });
        if (result.totais) {
          aplicarTotais(result.totais);
        } else if (baseSelecionada?.id_base) {
          void carregarResumoBase(baseSelecionada.id_base);
        } else {
          setTotaisColeta((prev) => {
            let next = prev;
            for (let i = 0; i < qtdOnline; i += 1) next = incrementarServicoTotais(next, "Avulso");
            return next;
          });
        }
        setAvulsoModalVisible(false);
        playSound("success");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        pushFeedback("sucesso", result.mensagem, result.codigos.at(-1));
      } catch (error) {
        playSound("error");
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        const mensagem = formatApiError(error, "Não foi possível lançar o avulso na coleta.");
        pushFeedback("erro", mensagem);
        throw new Error(mensagem);
      } finally {
        setLoading(false);
      }
    },
    [
      aplicarTotais,
      base,
      baseSelecionada?.id_base,
      incrementarServicoTotais,
      carregarResumoBase,
      currentUser,
      dataOperacao,
      entidadeLabelLower,
      entidadeArticle,
      garantirColetaIniciada,
      pedirAcrescentarSeNecessario,
      isRetroativo,
      pushFeedback,
    ]
  );

  const handleBarcodeScanned = useCallback(
    (event: BarcodeScanningResult | { nativeEvent: BarcodeScanningResult }) => {
      if (loading) return;
      const result = "nativeEvent" in event ? event.nativeEvent : event;
      const type = String(result?.type || "").toLowerCase();
      if (type && type !== "qr") return;
      const data = result?.data ?? "";
      if (data && !scanLocked.current) {
        void processarLeitura(data, "camera");
      }
    },
    [loading, processarLeitura]
  );

  const abrirLeituras = useCallback(() => {
    if (!baseSelecionada) {
      Alert.alert(
        `${entidadeLabel} obrigatóri${ownerTipoBase ? "o" : "a"}`,
        `Selecione ${entidadeArticle} ${entidadeLabelLower} para ver as leituras.`
      );
      return;
    }
    if (cameraAtiva) {
      cameraPausadaPorLeituras.current = true;
      setCameraAtiva(false);
    }
    navigation.navigate("LeiturasColeta", {
      baseId: baseSelecionada.id_base,
      baseNome: baseSelecionada.base,
      dataOperacao,
    });
  }, [
    baseSelecionada,
    cameraAtiva,
    dataOperacao,
    entidadeArticle,
    entidadeLabel,
    entidadeLabelLower,
    navigation,
    ownerTipoBase,
  ]);

  const podeRetroativo = isAdminOperadorRole(currentUser?.role);

  const formatarDataBr = useCallback((iso: string) => {
    const [y, m, d] = String(iso || "").split("-");
    if (!y || !m || !d) return iso;
    return `${d}/${m}/${y}`;
  }, []);

  const dataToIsoLocal = useCallback((d: Date) => {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }, []);

  const onChangeRetroativoDate = useCallback(
    (event: DateTimePickerEvent, selectedDate?: Date) => {
      if (Platform.OS === "android") setShowRetroativoDatePicker(false);
      if (event.type === "dismissed" || !selectedDate) return;
      const hoje = new Date();
      hoje.setHours(0, 0, 0, 0);
      const max = new Date(hoje);
      max.setDate(max.getDate() - 1);
      const picked = new Date(selectedDate);
      picked.setHours(0, 0, 0, 0);
      if (picked > max) {
        Alert.alert("Data inválida", "Use uma data anterior a hoje.");
        return;
      }
      setRetroativoDataDraft(picked);
    },
    []
  );

  const escolherModoAposDataBase = useCallback(
    async (dataOp: string, item: BaseItem, totalExistente: number) => {
      const acrescentar = totalExistente > 0;
      const permiteLeitura = configColeta?.permite_leitura ?? permiteLeituraColeta(currentUser);
      const permiteManual = configColeta?.permite_manual ?? permiteManualColeta(currentUser);

      const ativarLeitura = async () => {
        if (!clientePermiteLancamentoColeta(item, dataOp)) {
          Alert.alert("Fora da agenda", MSG_FORA_AGENDA_COLETA);
          return;
        }
        setDataOperacao(dataOp);
        setManualAcrescentar(acrescentar);
        setModalRetroativoVisible(false);
        setUltimaLeitura(null);
        setCodigosSessao(new Set());
        setTotaisSessao(TOTAIS_VAZIOS);
        setBase(item.base);
        try {
          await iniciarColetaOperacional(item.id_base, {
            metodo: "codigo",
            ajudar: true,
            data_operacao: dataOp,
          });
        } catch (error) {
          const axiosError = error as { response?: { status?: number } };
          if (axiosError?.response?.status === 422) {
            Alert.alert("Fora da agenda", formatApiError(error, MSG_FORA_AGENDA_COLETA));
            return;
          }
          // segue; scans e resumo usam dataOperacao no estado
        }
        void carregarSituacao();
        void carregarResumoBase(item.id_base);
        pushFeedback("info", `Modo outra data: ${formatarDataBr(dataOp)}. Escaneie ou digite os códigos.`);
      };

      const ativarManual = async () => {
        if (!clientePermiteLancamentoColeta(item, dataOp)) {
          Alert.alert("Fora da agenda", MSG_FORA_AGENDA_COLETA);
          return;
        }
        setDataOperacao(dataOp);
        setManualAcrescentar(acrescentar);
        setModalRetroativoVisible(false);
        setBase(item.base);
        setQuantidadeShopee("0");
        setQuantidadeFlex("0");
        setQuantidadeAvulso("0");
        setSemVolume(false);
        try {
          await iniciarColetaOperacional(item.id_base, {
            metodo: "coleta_manual",
            ajudar: true,
            data_operacao: dataOp,
          });
        } catch (error) {
          const axiosError = error as { response?: { status?: number } };
          if (axiosError?.response?.status === 422) {
            Alert.alert("Fora da agenda", formatApiError(error, MSG_FORA_AGENDA_COLETA));
            return;
          }
          // segue para o formulário; o POST manual valida fechamento
        }
        void carregarSituacao();
        void carregarResumoBase(item.id_base);
        setQuantidadesVisible(true);
      };

      if (permiteLeitura && !permiteManual) {
        await ativarLeitura();
        return;
      }
      if (!permiteLeitura && permiteManual) {
        await ativarManual();
        return;
      }

      Alert.alert(
        acrescentar ? "Como deseja acrescentar?" : "Como deseja registrar?",
        acrescentar
          ? `Já há ${totalExistente} pacote(s) em ${item.base} nesta data.`
          : `Nenhum lançamento em ${item.base} nesta data.`,
        [
          { text: "Cancelar", style: "cancel" },
          {
            text: "Leitura / câmera",
            onPress: () => {
              void ativarLeitura();
            },
          },
          {
            text: "Manual",
            onPress: () => {
              void ativarManual();
            },
          },
        ]
      );
    },
    [
      carregarResumoBase,
      carregarSituacao,
      configColeta?.permite_leitura,
      configColeta?.permite_manual,
      currentUser,
      formatarDataBr,
      pushFeedback,
    ]
  );

  const confirmarFluxoRetroativo = useCallback(async () => {
    if (!podeRetroativo) {
      Alert.alert("Sem permissão", "Somente admin ou operador pode lançar em outra data.");
      return;
    }
    const dataOp = dataToIsoLocal(retroativoDataDraft);
    if (dataOp >= hojeOperacaoLocal()) {
      Alert.alert("Data inválida", "Use uma data anterior a hoje.");
      return;
    }
    if (retroativoBaseId == null) {
      Alert.alert("Atenção", `Selecione ${entidadeArticle} ${entidadeLabelLower}.`);
      return;
    }
    const item = bases.find((b) => b.id_base === retroativoBaseId);
    if (!item) {
      Alert.alert("Atenção", `${entidadeLabel} não encontrada.`);
      return;
    }
    setLoading(true);
    try {
      const resumo = await consultarResumoBaseColeta(item.id_base, dataOp);
      const total = Number(resumo.total) || 0;
      if (total > 0) {
        Alert.alert(
          "Já existe quantidade lançada",
          `Em ${item.base} na data selecionada já há ${total} pacote(s). Deseja acrescentar mais?`,
          [
            { text: "Não", style: "cancel" },
            {
              text: "Sim, acrescentar",
              onPress: () => {
                void escolherModoAposDataBase(dataOp, item, total);
              },
            },
          ]
        );
      } else {
        await escolherModoAposDataBase(dataOp, item, 0);
      }
    } catch (error) {
      Alert.alert("Não foi possível continuar", formatApiError(error, "Tente novamente."));
    } finally {
      setLoading(false);
    }
  }, [
    bases,
    dataToIsoLocal,
    entidadeArticle,
    entidadeLabel,
    entidadeLabelLower,
    escolherModoAposDataBase,
    podeRetroativo,
    retroativoBaseId,
    retroativoDataDraft,
  ]);

  const sairModoRetroativo = useCallback(() => {
    setDataOperacao(hojeOperacaoLocal());
    setManualAcrescentar(false);
    pushFeedback("info", "Voltou ao dia de hoje.");
    void carregarSituacao();
    if (baseSelecionada?.id_base) void carregarResumoBase(baseSelecionada.id_base);
  }, [baseSelecionada?.id_base, carregarResumoBase, carregarSituacao, pushFeedback]);

  const abrirModalRetroativo = useCallback(() => {
    const [y, m, d] = ontemOperacaoLocal().split("-").map(Number);
    setRetroativoDataDraft(new Date(y, m - 1, d));
    setRetroativoBaseId(baseSelecionada?.id_base ?? null);
    setShowRetroativoDatePicker(Platform.OS === "ios");
    setModalRetroativoVisible(true);
  }, [baseSelecionada?.id_base]);

  return (
    <>
      <View style={{ flex: 1, backgroundColor: colors.background }}>
        <ScreenHeaderBar
          title="Leitura de coletas"
          onBack={handleHeaderBack}
          paddingTop={Math.max(12, insets.top)}
        />
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: 48 + insets.bottom }]}
    >
      {!hideStaffBadges || ignorarColeta ? (
        <View style={styles.badgeRow}>
          {!hideStaffBadges && subBase ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>Unidade: {subBase}</Text>
            </View>
          ) : null}
          {!hideStaffBadges ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>
                Coleta: {podeLerColeta && !ignorarColeta ? "Ativa" : "Desativada"}
              </Text>
            </View>
          ) : null}
          {ignorarColeta ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>Coletas desativadas para este owner</Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {podeRetroativo ? (
        <TouchableOpacity
          style={[styles.baseCta, { marginBottom: 12, backgroundColor: "rgba(245, 158, 11, 0.12)", borderColor: "#F59E0B" }]}
          onPress={abrirModalRetroativo}
          accessibilityRole="button"
          accessibilityLabel="Lançar coleta em outra data"
        >
          <Text style={[styles.baseCtaText, { color: "#B45309" }]}>Lançar em outra data</Text>
          <Ionicons name="calendar-outline" size={20} color="#B45309" />
        </TouchableOpacity>
      ) : null}

      {isRetroativo ? (
        <View
          style={[
            styles.feedbackStrip,
            { backgroundColor: "rgba(245, 158, 11, 0.14)", borderColor: "rgba(245, 158, 11, 0.45)", marginBottom: 14 },
          ]}
        >
          <Text style={[styles.feedbackTitulo, { color: "#B45309" }]}>
            Lançamento em {formatarDataBr(dataOperacao)}
          </Text>
          <Text style={[styles.feedbackCodigo, { color: "#92400E" }]}>
            {base ? `${entidadeLabel}: ${base}` : "Selecione a base e registre"}
          </Text>
          <TouchableOpacity onPress={sairModoRetroativo} style={{ marginTop: 8 }}>
            <Text style={{ color: "#B45309", fontWeight: "700" }}>Voltar ao dia de hoje</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {feedbackVisual && !cameraAtiva ? renderFeedbackStrip("main") : null}

      <View style={styles.baseBlock}>
        {baseSelecionadaOk ? (
          <View style={styles.situacaoRow}>
            {situacaoSelecionada ? (
              <View style={{ flex: 1, gap: 4 }}>
                <ColetaSituacaoBadge status={situacaoSelecionada.status} />
                {nomesEmColeta(situacaoSelecionada) ? (
                  <Text style={styles.pickerItemSub} numberOfLines={2}>
                    Em coleta por {nomesEmColeta(situacaoSelecionada)}
                  </Text>
                ) : null}
              </View>
            ) : (
              <View style={styles.baseBadge}>
                <Text style={styles.baseBadgeText}>{entidadeLabel} selecionad{ownerTipoBase ? "o" : "a"}</Text>
              </View>
            )}
          </View>
        ) : null}
        {!baseSelecionadaOk ? <Text style={styles.baseLabel}>{entidadeLabel}</Text> : null}
        {baseSelecionadaOk ? (
          <Text style={styles.baseNome} numberOfLines={2}>
            {base.trim()}
          </Text>
        ) : (
          <Text style={styles.baseHint}>
            Selecione {entidadeArticle} {entidadeLabelLower} para iniciar as leituras de coleta.
          </Text>
        )}
        {baseSelecionadaOk && enderecoSelecionado ? (
          <>
            <Text style={styles.enderecoTexto}>{enderecoSelecionado}</Text>
            <TouchableOpacity
              style={styles.navegarBtn}
              onPress={() => setModalNavegarVisible(true)}
              accessibilityLabel="Navegar até endereço"
              accessibilityRole="button"
            >
              <Ionicons name="navigate-outline" size={18} color={colors.primary} />
              <Text style={styles.navegarBtnText}>Navegar até endereço</Text>
              <Ionicons name="chevron-down" size={18} color={colors.primary} />
            </TouchableOpacity>
          </>
        ) : null}
        <TouchableOpacity
          style={[styles.baseCta, baseSelecionadaOk && enderecoSelecionado ? { marginTop: 12 } : null]}
          onPress={() => {
            setGruposExpandidos({ pendente: true, em_coleta: true, sem_volume: true, coletado: false });
            setModalBaseVisible(true);
            void carregarSituacao();
          }}
          disabled={loading}
          accessibilityLabel={
            baseSelecionadaOk ? `Trocar ${entidadeLabel}` : `Selecionar ${entidadeLabel}`
          }
          accessibilityRole="button"
        >
          <Text style={styles.baseCtaText}>
            {baseSelecionadaOk ? `Trocar ${entidadeLabel}` : `Selecionar ${entidadeLabel}`}
          </Text>
          <Ionicons name="chevron-forward" size={20} color="#0F766E" />
        </TouchableOpacity>
        <View style={{ flexDirection: "row", marginTop: 10, justifyContent: "flex-end" }}>
          <TouchableOpacity onPress={() => void carregarBases()} disabled={carregandoBases}>
            {carregandoBases ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : (
              <Text style={styles.atualizarLink}>Atualizar lista</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>

      {baseSelecionadaOk && podeVoltarPendente && !ignorarColeta ? (
        <TouchableOpacity
          style={styles.sairColetaBtn}
          onPress={handleSairDaColeta}
          disabled={loading}
          accessibilityRole="button"
          accessibilityLabel="Sair da coleta"
        >
          <View style={{ flex: 1 }}>
            <Text style={styles.sairColetaTitle}>Sair da coleta</Text>
            <Text style={styles.sairColetaSub}>
              Sem pacotes — libera a base para escolher outra
            </Text>
          </View>
          <Ionicons name="exit-outline" size={22} color={colors.textSecondary} />
        </TouchableOpacity>
      ) : null}

      {baseSelecionadaOk && (mostrarLeitura || mostrarManual) && !ignorarColeta ? (
        <View style={styles.registrarPacotesBlock}>
          <Text style={styles.sectionTitleHome}>Registrar pacotes</Text>
          {mostrarLeitura ? (
            <TouchableOpacity
              style={styles.scanChoicePrimary}
              onPress={ensurePermissionAndOpenCamera}
              disabled={loading}
              activeOpacity={0.85}
              accessibilityLabel="Ler com câmera"
            >
              <Ionicons name="camera-outline" size={22} color={colors.primaryContrast} />
              <Text style={styles.cameraCtaText}>Ler com câmera</Text>
              <Ionicons name="chevron-forward" size={20} color={colors.primaryContrast} />
            </TouchableOpacity>
          ) : null}
          <View style={styles.scanChoiceRowSecondary}>
            {mostrarLeitura ? (
              <TouchableOpacity
                style={[styles.scanChoice, styles.scanChoiceOutline, styles.scanChoiceHalf]}
                onPress={openPhysicalScanner}
                disabled={loading}
                activeOpacity={0.85}
                accessibilityLabel="Usar leitor físico"
              >
                <Ionicons name="barcode-outline" size={20} color={colors.primary} />
                <Text style={styles.scanChoiceOutlineText} numberOfLines={1}>
                  Leitor
                </Text>
              </TouchableOpacity>
            ) : null}
            {podeManual && mostrarLeitura ? (
              <TouchableOpacity
                style={[styles.scanChoice, styles.scanChoiceOutline, styles.scanChoiceHalf]}
                onPress={() => {
                  void (async () => {
                    const ok = await garantirColetaIniciada();
                    if (!ok) return;
                    const podeAcrescentar = await pedirAcrescentarSeNecessario();
                    if (!podeAcrescentar) return;
                    setModoLeitorFisico(false);
                    setModoManual(true);
                    setCameraAtiva(true);
                  })();
                }}
                disabled={loading}
                activeOpacity={0.85}
                accessibilityLabel="Digitar código"
              >
                <Ionicons name="keypad-outline" size={20} color={colors.primary} />
                <Text style={styles.scanChoiceOutlineText} numberOfLines={1}>
                  Digitar código
                </Text>
              </TouchableOpacity>
            ) : null}
            {mostrarManual ? (
              <TouchableOpacity
                style={[styles.scanChoice, styles.scanChoiceOutline, styles.scanChoiceHalf]}
                onPress={abrirQuantidades}
                disabled={loading}
                activeOpacity={0.85}
                accessibilityLabel="Informar quantidades"
              >
                <Ionicons name="create-outline" size={20} color={colors.primary} />
                <Text style={styles.scanChoiceOutlineText} numberOfLines={1}>
                  Quantidades
                </Text>
              </TouchableOpacity>
            ) : null}
          </View>
        </View>
      ) : null}

      {baseSelecionadaOk && !ignorarColeta && (podeLancarAvulso || podeMarcarSemVolume || podeLerColeta) ? (
        <View style={styles.outrasAcoesCard}>
          <Text style={styles.sectionTitleHome}>Outras ações nesta base</Text>
          {podeLancarAvulso ? (
            <TouchableOpacity
              style={styles.outrasAcoesRow}
              onPress={() => {
                void (async () => {
                  setAvulsoDeferUpload(!(await isOnline()));
                  setAvulsoModalVisible(true);
                })();
              }}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel="Lançar avulso"
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.outrasAcoesTitle}>Lançar avulso</Text>
                <Text style={styles.outrasAcoesSub}>Registrar item sem código de barras</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          ) : null}
          {podeLerColeta && mostrarLeitura ? (
            <TouchableOpacity
              style={[
                styles.outrasAcoesRow,
                !podeMarcarSemVolume ? { borderBottomWidth: 0 } : null,
              ]}
              onPress={() => {
                void (async () => {
                  if (!(await isOnline())) {
                    Alert.alert("Importar arquivo", "É preciso estar online para importar a planilha.");
                    return;
                  }
                  const ok = await garantirColetaIniciada();
                  if (!ok) return;
                  const podeAcrescentar = await pedirAcrescentarSeNecessario();
                  if (!podeAcrescentar) return;
                  setImportModalVisible(true);
                })();
              }}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel="Importar arquivo"
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.outrasAcoesTitle}>Importar arquivo</Text>
                <Text style={styles.outrasAcoesSub}>CSV ou Excel lido em outro sistema</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          ) : null}
          {podeMarcarSemVolume ? (
            <TouchableOpacity
              style={[styles.outrasAcoesRow, { borderBottomWidth: 0 }]}
              onPress={handleMarcarSemVolume}
              disabled={loading}
              accessibilityRole="button"
              accessibilityLabel="Marcar sem volume"
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.outrasAcoesTitle}>Marcar sem volume</Text>
                <Text style={styles.outrasAcoesSub}>Quando não houve coleta nesta base hoje</Text>
              </View>
              <Ionicons name="chevron-forward" size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      <View style={styles.resumoCard}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <Text style={styles.sessaoTitulo}>Resumo do dia</Text>
          {resumoLoading ? <ActivityIndicator size="small" color={colors.primary} /> : null}
        </View>
        <Text style={styles.totalGigante}>{resumo.total}</Text>
        <Text style={styles.totalLegenda}>
          {isRetroativo
            ? `Pacotes em ${formatarDataBr(dataOperacao)}`
            : "Total coletado nesta base + o que acabou de ser lido"}
        </Text>
        <View style={styles.resumoRow}>
          <ServicoCanalBadge
            servico="Shopee"
            quantidade={resumo.shopee}
            bg="rgba(238,77,45,0.16)"
            fg="#c2410c"
          />
          <ServicoCanalBadge
            servico="Mercado Livre"
            quantidade={resumo.mercado_livre}
            bg="rgba(255,230,0,0.28)"
            fg="#6a5a00"
          />
          <ServicoCanalBadge
            servico="Avulso"
            quantidade={resumo.avulso}
            bg="rgba(99,102,241,0.16)"
            fg="#4338ca"
          />
        </View>
        <View style={styles.ultimaLeituraBox}>
          <Text style={styles.ultimaLeituraLabel}>Última leitura</Text>
          {ultimaLeitura ? (
            <>
              <Text style={styles.ultimaLeituraTexto}>{ultimaLeitura.codigo}</Text>
              <Text style={styles.ultimaLeituraSub}>
                {ultimaLeitura.servico}
                {ultimaLeitura.status === "enviado"
                  ? " · Registrado"
                  : ultimaLeitura.status === "duplicado"
                    ? " · Duplicado"
                    : ultimaLeitura.status === "erro"
                      ? " · Erro"
                      : ultimaLeitura.status === "pendente"
                        ? " · Enviando"
                        : ultimaLeitura.status === "removido"
                          ? " · Leitura removida"
                          : ""}
              </Text>
            </>
          ) : (
            <Text style={styles.ultimaLeituraSub}>Aguardando leitura nesta base</Text>
          )}
        </View>
        {baseSelecionadaOk ? (
          <TouchableOpacity
            style={[styles.btnLeiturasRemoverCard, loading && { opacity: 0.7 }]}
            onPress={abrirLeituras}
            disabled={loading}
            accessibilityRole="button"
            accessibilityLabel={`Leituras ${resumo.total}, remover`}
          >
            <Text style={styles.btnLeiturasRemoverCardText}>
              Leituras ({resumo.total}) / Remover
            </Text>
            <Ionicons name="list-outline" size={20} color="#0F766E" />
          </TouchableOpacity>
        ) : null}
      </View>

      {loading && (
        <View style={styles.loadingOverlay}>
          <ActivityIndicator color="#fff" size="large" />
          <Text style={styles.loadingText}>Enviando coleta...</Text>
        </View>
      )}

      <Modal visible={cameraAtiva} animationType="slide" onRequestClose={handleVoltarComPendencia}>
        {modoManual && podeManual ? (
          <View style={styles.modoManualWrap}>
            <TouchableOpacity onPress={() => setModoManual(false)} disabled={loading}>
              <Text style={styles.btnTextOutline}>
                ← Voltar para {modoLeitorFisico ? "o leitor físico" : "a câmera"}
              </Text>
            </TouchableOpacity>
            <Text style={[styles.modoManualTitle, { marginTop: 28 }]}>Digitar código</Text>
            <Text style={styles.modoManualSubtitle}>
              O código será registrado na coleta da base {base.trim()}.
            </Text>
            {renderFeedbackStrip("main")}
            <TextInput
              style={styles.input}
              placeholder="Código do pacote"
              placeholderTextColor={colors.placeholder}
              value={codigoInput}
              onChangeText={setCodigoInput}
              autoCapitalize="characters"
              autoCorrect={false}
              editable={!loading}
              autoFocus
              onSubmitEditing={() => void handleRegistrarManual()}
            />
            <TouchableOpacity
              style={styles.btnPrimary}
              onPress={() => void handleRegistrarManual()}
              disabled={loading || !codigoInput.trim()}
            >
              {loading ? (
                <ActivityIndicator color={colors.primaryContrast} />
              ) : (
                <Text style={styles.btnTextPrimary}>Registrar coleta</Text>
              )}
            </TouchableOpacity>
          </View>
        ) : modoLeitorFisico ? (
          <PhysicalScannerInput
            active={cameraAtiva && modoLeitorFisico && !modoManual && !holdScannerCamera}
            disabled={loading}
            title="Leitor físico de coletas"
            subtitle={`Base ${base.trim()} · Nesta leitura: ${resumoSessao.total}`}
            onClose={handleVoltarComPendencia}
            onScan={(codigo) => processarLeitura(codigo, "leitor")}
          >
            {feedbackVisual ? renderFeedbackStrip("main") : null}
            <TouchableOpacity
              style={[styles.btnOutline, { marginTop: 12 }]}
              onPress={abrirLeituras}
              disabled={loading}
            >
              <Text style={styles.btnTextOutline}>Leituras ({resumoSessao.total})</Text>
            </TouchableOpacity>
            {podeManual ? (
              <TouchableOpacity
                style={styles.btnOutline}
                onPress={() => setModoManual(true)}
                disabled={loading}
              >
                <Text style={styles.btnTextOutline}>Digitar código manualmente</Text>
              </TouchableOpacity>
            ) : null}
          </PhysicalScannerInput>
        ) : (
        <View style={styles.cameraModalOverlay}>
          <View style={styles.cameraHeader}>
            <View style={styles.cameraHeaderRow}>
              <TouchableOpacity
                onPress={handleVoltarComPendencia}
                accessibilityLabel="Fechar câmera"
              >
                <Text style={styles.cameraBackText}>← Fechar</Text>
              </TouchableOpacity>
              <View style={styles.cameraMeta}>
                <Text style={styles.cameraMetaLine} numberOfLines={1}>
                  {base.trim() || "Coleta"}
                </Text>
                <Text style={styles.cameraMetaMuted}>Lidos: {resumoSessao.total}</Text>
              </View>
            </View>
          </View>

          {feedbackVisual ? renderFeedbackStrip("camera") : null}

          {!permission ? (
            <View style={[styles.cameraModalOverlay, { justifyContent: "center", alignItems: "center" }]}>
              <Text style={[styles.permissionText, { color: "#fff" }]}>
                Carregando permissões da câmera...
              </Text>
            </View>
          ) : !permission.granted ? (
            <View
              style={[
                styles.cameraModalOverlay,
                { justifyContent: "center", alignItems: "center", padding: 24 },
              ]}
            >
              <Text style={[styles.permissionText, { color: "#fff" }]}>
                Precisamos de acesso à câmera para escanear os códigos de coleta.
              </Text>
              <TouchableOpacity
                style={styles.btnPrimary}
                onPress={requestPermission}
                disabled={loading}
              >
                <Text style={styles.btnTextPrimary}>Permitir câmera</Text>
              </TouchableOpacity>

              {podeManual ? (
                <TouchableOpacity
                  style={styles.linkManualWhite}
                  onPress={() => setModoManual(true)}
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
                onBarcodeScanned={loading ? undefined : handleBarcodeScanned}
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
              <View style={styles.cameraFooter}>
                <View style={styles.cameraContadorRow} pointerEvents="none">
                  <View style={[styles.cameraContadorBadge, styles.badgeShopeeCam]}>
                    <Text style={styles.cameraContadorNum}>{resumoSessao.shopee}</Text>
                    <Text style={styles.cameraContadorLabel}>Shopee</Text>
                  </View>
                  <View style={[styles.cameraContadorBadge, styles.badgeMlCam]}>
                    <Text style={[styles.cameraContadorNum, styles.badgeMlCamText]}>
                      {resumoSessao.mercado_livre}
                    </Text>
                    <Text style={[styles.cameraContadorLabel, styles.badgeMlCamText]}>ML</Text>
                  </View>
                  <View style={[styles.cameraContadorBadge, styles.badgeAvulsoCam]}>
                    <Text style={styles.cameraContadorNum}>{resumoSessao.avulso}</Text>
                    <Text style={styles.cameraContadorLabel}>Avulso</Text>
                  </View>
                </View>
                <View style={styles.cameraFooterBox} pointerEvents="none">
                  <Text style={styles.cameraFooterLabel}>Última leitura</Text>
                  {ultimaLeitura ? (
                    <Text style={styles.cameraFooterCodigo} numberOfLines={1}>
                      {ultimaLeitura.codigo}
                      <Text style={styles.cameraFooterStatus}>
                        {" · "}
                        {ultimaLeitura.status === "enviado"
                          ? "Registrado"
                          : ultimaLeitura.status === "duplicado"
                            ? "Duplicado"
                            : ultimaLeitura.status === "erro"
                              ? "Erro"
                              : ultimaLeitura.status === "pendente"
                                ? "Enviando"
                                : ultimaLeitura.status === "removido"
                                  ? "Leitura removida"
                                  : ultimaLeitura.servico}
                      </Text>
                    </Text>
                  ) : (
                    <Text style={styles.cameraFooterStatus}>Aguardando primeiro código…</Text>
                  )}
                </View>
                <TouchableOpacity
                  style={[
                    styles.btnFinalizarCamera,
                    (loading || coletaFinalizadaSemAcrescimo) && { opacity: 0.7 },
                  ]}
                  onPress={() => void handleFinalizarColeta()}
                  disabled={loading || coletaFinalizadaSemAcrescimo}
                  accessibilityRole="button"
                  accessibilityLabel={
                    coletaFinalizadaSemAcrescimo ? "Coleta finalizada" : "Finalizar coleta"
                  }
                >
                  {loading ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.btnFinalizarCameraText}>
                      {coletaFinalizadaSemAcrescimo ? "Coleta finalizada" : "Finalizar coleta"}
                    </Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.btnAvulsoGhost}
                  onPress={abrirLeituras}
                  disabled={loading}
                  accessibilityLabel={`Leituras ${resumoSessao.total}`}
                >
                  <Text style={styles.btnAvulsoGhostText}>
                    Leituras ({resumoSessao.total})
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
                    {podeLancarAvulso ? (
                      <TouchableOpacity
                        style={[styles.btnAvulsoGhost, loading && { opacity: 0.7 }]}
                        onPress={() => {
                          void (async () => {
                            setAvulsoDeferUpload(!(await isOnline()));
                            setAvulsoModalVisible(true);
                          })();
                        }}
                        disabled={loading}
                        accessibilityLabel="Lançar avulso"
                      >
                        <Text style={styles.btnAvulsoGhostText}>Lançar avulso</Text>
                      </TouchableOpacity>
                    ) : null}
                    {podeManual ? (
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
        visible={modalBaseVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalBaseVisible(false)}
      >
        <Pressable style={styles.pickerOverlay} onPress={() => setModalBaseVisible(false)}>
          <Pressable style={styles.pickerSheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.pickerTitle}>Escolher {entidadeLabel}</Text>
            <ScrollView keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>
              {carregandoBases && bases.length === 0 ? (
                <ActivityIndicator color={colors.primary} style={{ marginVertical: 24 }} />
              ) : bases.length === 0 ? (
                <Text style={[styles.infoText, { paddingVertical: 16 }]}>
                  Nenhum{ownerTipoBase ? "" : "a"} {entidadeLabelLower} ativ{ownerTipoBase ? "o" : "a"} disponível.
                </Text>
              ) : (
                <>
                  {gruposPicker.map((group) => {
                    const expanded = Boolean(gruposExpandidos[group.status]);
                    const label = labelGrupoSeletorColeta(group.status);
                    const badgeColors = situacaoColetaBadgeColors(group.status);
                    return (
                      <View key={group.status}>
                        <TouchableOpacity
                          style={styles.pickerGroupToggle}
                          onPress={() => toggleGrupoPicker(group.status)}
                          accessibilityRole="button"
                          accessibilityState={{ expanded }}
                          accessibilityLabel={`${label}, ${group.items.length}`}
                        >
                          <View style={styles.pickerGroupHeading}>
                            <View
                              style={[
                                styles.pickerGroupBadge,
                                { backgroundColor: badgeColors.bg, borderColor: badgeColors.border },
                              ]}
                            >
                              <Text style={[styles.pickerGroupBadgeText, { color: badgeColors.fg }]}>
                                {label}
                              </Text>
                            </View>
                            <Text style={styles.pickerGroupCount}>{group.items.length}</Text>
                          </View>
                          <Ionicons
                            name={expanded ? "chevron-up" : "chevron-down"}
                            size={20}
                            color={colors.textSecondary}
                          />
                        </TouchableOpacity>
                        {expanded
                          ? group.items.map((item) => {
                              const ativo = base === item.base;
                              const situacao =
                                situacaoPorBaseId[item.id_base] || situacaoPorNome[item.base];
                              const emColetaPor =
                                group.status === "em_coleta" ? nomesEmColeta(situacao) : "";
                              return (
                                <TouchableOpacity
                                  key={item.id_base}
                                  style={[styles.pickerItem, ativo && styles.pickerItemActive]}
                                  onPress={() => void selecionarBase(item)}
                                  accessibilityState={{ selected: ativo }}
                                >
                                  <View style={styles.pickerItemTop}>
                                    <Text style={styles.pickerItemText}>{item.base}</Text>
                                    {situacao ? (
                                      <ColetaSituacaoBadge status={situacao.status} />
                                    ) : null}
                                  </View>
                                  {emColetaPor ? (
                                    <Text style={styles.pickerItemSub} numberOfLines={2}>
                                      Em coleta por {emColetaPor}
                                    </Text>
                                  ) : null}
                                  {item.endereco_completo ? (
                                    <Text style={styles.pickerItemSub} numberOfLines={2}>
                                      {item.endereco_completo}
                                    </Text>
                                  ) : null}
                                  {ativo ? (
                                    <Text style={styles.pickerItemSub}>
                                      Selecionad{ownerTipoBase ? "o" : "a"}
                                    </Text>
                                  ) : null}
                                </TouchableOpacity>
                              );
                            })
                          : null}
                      </View>
                    );
                  })}
                </>
              )}
            </ScrollView>
            <TouchableOpacity style={styles.pickerClose} onPress={() => setModalBaseVisible(false)}>
              <Text style={styles.pickerCloseText}>Cancelar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal
        visible={modalNavegarVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalNavegarVisible(false)}
      >
        <Pressable style={styles.pickerOverlay} onPress={() => setModalNavegarVisible(false)}>
          <Pressable style={styles.pickerSheet} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.pickerTitle}>Navegar até endereço</Text>
            {enderecoSelecionado ? (
              <Text style={[styles.pickerItemSub, { marginBottom: 12 }]} numberOfLines={3}>
                {enderecoSelecionado}
              </Text>
            ) : null}
            {navOptions.map((opt) => (
              <TouchableOpacity
                key={opt.id}
                style={styles.navSheetOption}
                onPress={() => void handleNavEndereco(opt.id)}
                accessibilityLabel={opt.label}
                accessibilityRole="button"
              >
                <Ionicons
                  name={
                    opt.id === "copy"
                      ? "copy-outline"
                      : opt.id === "waze"
                        ? "navigate-outline"
                        : "map-outline"
                  }
                  size={20}
                  color={colors.primary}
                />
                <Text style={styles.navSheetOptionText}>{opt.label}</Text>
                <Ionicons name="chevron-forward" size={18} color={colors.textSecondary} />
              </TouchableOpacity>
            ))}
            <TouchableOpacity style={styles.pickerClose} onPress={() => setModalNavegarVisible(false)}>
              <Text style={styles.pickerCloseText}>Cancelar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal
        visible={quantidadesVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setQuantidadesVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.keyboardAvoid}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          keyboardVerticalOffset={Platform.OS === "ios" ? 12 : 0}
        >
          <Pressable style={styles.pickerOverlay} onPress={() => setQuantidadesVisible(false)}>
            <Pressable style={styles.pickerSheet} onPress={(event) => event.stopPropagation()}>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                contentContainerStyle={styles.quantityScrollContent}
                showsVerticalScrollIndicator={false}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                  <Text style={styles.pickerTitle}>
                    {manualAcrescentar || (isRetroativo && totaisColeta.total > 0)
                      ? "Acrescentar quantidades"
                      : "Informar quantidades"}
                  </Text>
                  <TouchableOpacity onPress={() => setQuantidadesVisible(false)} hitSlop={12}>
                    <Ionicons name="close" size={25} color={colors.text} />
                  </TouchableOpacity>
                </View>
                <Text style={styles.infoText}>
                  {entidadeLabel}: {baseSelecionada?.base || "—"}
                  {isRetroativo ? ` · ${formatarDataBr(dataOperacao)}` : ""}
                </Text>
                {(manualAcrescentar || (isRetroativo && totaisColeta.total > 0)) ? (
                  <Text style={[styles.infoText, { marginBottom: 8 }]}>
                    Informe só a quantidade a somar ao que já está lançado.
                  </Text>
                ) : null}
                <View style={styles.quantityRow}>
                  {(
                    [
                      ["Flex", quantidadeFlex, setQuantidadeFlex],
                      ["Shopee", quantidadeShopee, setQuantidadeShopee],
                      ["Avulso", quantidadeAvulso, setQuantidadeAvulso],
                    ] as const
                  ).map(([label, value, setter]) => (
                    <View style={styles.quantityField} key={label}>
                      <Text style={styles.quantityLabel}>{label}</Text>
                      <TextInput
                        style={styles.quantityInput}
                        value={value}
                        onChangeText={setter}
                        keyboardType="number-pad"
                        editable={!loading}
                        selectTextOnFocus
                      />
                    </View>
                  ))}
                </View>
                {podeDefinirTamanho && categoriasG.length ? (
                  <View style={{ marginTop: 14 }}>
                    <TouchableOpacity
                      style={styles.gToggle}
                      onPress={() => setGAberto((v) => !v)}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: gAberto }}
                    >
                      <Text style={styles.gToggleText}>Pacotes grandes (opcional)</Text>
                      <Ionicons name={gAberto ? "chevron-up" : "chevron-down"} size={18} color={colors.textSecondary} />
                    </TouchableOpacity>
                    {gAberto ? (
                      <>
                        <Text style={[styles.infoText, { marginBottom: 6 }]}>
                          Quantos dos pacotes acima são grandes, por tamanho.
                        </Text>
                        <View style={styles.gLinha}>
                          <Text style={styles.gNome} />
                          {["Flex", "Shopee", "Avulso"].map((r) => (
                            <Text key={r} style={styles.gColuna}>
                              {r}
                            </Text>
                          ))}
                        </View>
                        {categoriasG.map((cat) => (
                          <View key={cat.id} style={styles.gLinha}>
                            <Text style={styles.gNome} numberOfLines={1}>
                              {cat.nome}
                            </Text>
                            {(
                              [
                                ["ml", "Flex"],
                                ["shopee", "Shopee"],
                                ["avulso", "Avulso"],
                              ] as const
                            ).map(([chave, rotulo]) => (
                              <TextInput
                                key={chave}
                                style={[styles.quantityInput, styles.gInput]}
                                value={gQtd[`${cat.id}:${chave}`] ?? ""}
                                onChangeText={(t) => setGQtd((prev) => ({ ...prev, [`${cat.id}:${chave}`]: t }))}
                                keyboardType="number-pad"
                                placeholder="0"
                                placeholderTextColor={colors.textSecondary}
                                editable={!loading && !semVolume}
                                accessibilityLabel={`${cat.nome} ${rotulo}`}
                              />
                            ))}
                          </View>
                        ))}
                      </>
                    ) : null}
                  </View>
                ) : null}
                <TouchableOpacity
                  style={[styles.btnPrimary, { marginTop: 18 }]}
                  onPress={() => void salvarQuantidades()}
                  disabled={loading}
                >
                  {loading ? (
                    <ActivityIndicator color={colors.primaryContrast} />
                  ) : (
                    <Text style={styles.btnTextPrimary}>
                      {manualAcrescentar || (isRetroativo && totaisColeta.total > 0) ? "Acrescentar" : "Salvar"}
                    </Text>
                  )}
                </TouchableOpacity>
              </ScrollView>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      <Modal
        visible={modalRetroativoVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setModalRetroativoVisible(false)}
      >
        <Pressable style={styles.pickerOverlay} onPress={() => setModalRetroativoVisible(false)}>
          <Pressable style={styles.pickerSheet} onPress={(event) => event.stopPropagation()}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
              <Text style={styles.pickerTitle}>Lançar em outra data</Text>
              <TouchableOpacity onPress={() => setModalRetroativoVisible(false)} hitSlop={12}>
                <Ionicons name="close" size={25} color={colors.text} />
              </TouchableOpacity>
            </View>
            <Text style={styles.baseLabel}>Data</Text>
            <TouchableOpacity
              style={[styles.baseCta, { marginBottom: 12 }]}
              onPress={() => setShowRetroativoDatePicker(true)}
            >
              <Text style={styles.baseCtaText}>{formatarDataBr(dataToIsoLocal(retroativoDataDraft))}</Text>
              <Ionicons name="calendar-outline" size={20} color="#0F766E" />
            </TouchableOpacity>
            {showRetroativoDatePicker ? (
              <DateTimePicker
                value={retroativoDataDraft}
                mode="date"
                display={Platform.OS === "ios" ? "spinner" : "default"}
                maximumDate={(() => {
                  const d = new Date();
                  d.setHours(0, 0, 0, 0);
                  d.setDate(d.getDate() - 1);
                  return d;
                })()}
                onChange={onChangeRetroativoDate}
              />
            ) : null}
            <Text style={styles.baseLabel}>{entidadeLabel}</Text>
            <ScrollView style={{ maxHeight: 220 }} keyboardShouldPersistTaps="handled">
              {bases.map((item) => {
                const selected = retroativoBaseId === item.id_base;
                return (
                  <TouchableOpacity
                    key={item.id_base}
                    style={[
                      styles.baseCta,
                      {
                        marginBottom: 8,
                        backgroundColor: selected ? "rgba(20, 184, 166, 0.18)" : colors.backgroundCard,
                      },
                    ]}
                    onPress={() => setRetroativoBaseId(item.id_base)}
                  >
                    <Text style={styles.baseCtaText} numberOfLines={1}>
                      {item.base}
                    </Text>
                    {selected ? <Ionicons name="checkmark-circle" size={20} color="#0F766E" /> : null}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            <TouchableOpacity
              style={[styles.btnPrimary, { marginTop: 16 }]}
              onPress={() => void confirmarFluxoRetroativo()}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color={colors.primaryContrast} />
              ) : (
                <Text style={styles.btnTextPrimary}>Continuar</Text>
              )}
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      <AvulsoLancamentoModal
        visible={avulsoModalVisible}
        loading={loading}
        exigeFoto={effectiveAvulsoExigeFoto(currentUser)}
        permitirFotos={effectiveAvulsoPermitirFotos(currentUser)}
        source="coleta"
        contextoCampos="COLETA_AVULSO"
        deferPhotoUpload={avulsoDeferUpload}
        onClose={() => setAvulsoModalVisible(false)}
        onConfirm={handleLancarAvulso}
      />

      <ColetaImportModal
        visible={importModalVisible}
        baseNome={baseSelecionada?.base || ""}
        dataOperacao={dataOperacao}
        onClose={() => setImportModalVisible(false)}
        onDone={(result) => {
          const baseId = baseSelecionada?.id_base;
          const baseNomeSel = baseSelecionada?.base || "";
          const gravou =
            Number(result?.inseridos || 0) + Number(result?.adotados || 0) > 0;
          const statusRaw = String(result?.status_base || "").trim().toLowerCase();
          const statusNorm =
            statusRaw === "coletado" || statusRaw === "em_coleta" || statusRaw === "sem_volume"
              ? statusRaw
              : gravou
                ? "coletado"
                : null;
          // Otimista: move a base para Coletada/Em coleta antes do GET /situacao.
          if (statusNorm && (baseId || baseNomeSel)) {
            const totais = result?.totais;
            stickyImportStatusRef.current = {
              baseId: baseId || undefined,
              baseNome: baseNomeSel || undefined,
              dataOperacao: String(dataOperacao || "").slice(0, 10),
              status: statusNorm as SituacaoBaseColeta["status"],
              id_execucao: result?.id_execucao ?? null,
              total: Number(totais?.total ?? 0),
              shopee: Number(totais?.shopee ?? 0),
              mercado_livre: Number(totais?.mercado_livre ?? 0),
              avulso: Number(totais?.avulso ?? 0),
            };
            setSituacaoPorBaseId((prev) => {
              if (!baseId) return prev;
              const atual = prev[baseId];
              return {
                ...prev,
                [baseId]: {
                  ...(atual || {
                    base_id: baseId,
                    base: baseNomeSel,
                    participantes: [],
                    participando: false,
                    pode_ajudar: false,
                    modo: "codigo",
                    total: 0,
                    shopee: 0,
                    mercado_livre: 0,
                    avulso: 0,
                    id_execucao: null,
                    status: "pendente" as const,
                  }),
                  status: statusNorm as SituacaoBaseColeta["status"],
                  id_execucao: result?.id_execucao ?? atual?.id_execucao ?? null,
                  total: Number(totais?.total ?? atual?.total ?? 0),
                  shopee: Number(totais?.shopee ?? atual?.shopee ?? 0),
                  mercado_livre: Number(totais?.mercado_livre ?? atual?.mercado_livre ?? 0),
                  avulso: Number(totais?.avulso ?? atual?.avulso ?? 0),
                  participando: false,
                },
              };
            });
            if (baseNomeSel) {
              setSituacaoPorNome((prev) => {
                const atual = prev[baseNomeSel];
                const baseIdEff = baseId || atual?.base_id || 0;
                return {
                  ...prev,
                  [baseNomeSel]: {
                    ...(atual || {
                      base_id: baseIdEff,
                      base: baseNomeSel,
                      participantes: [],
                      participando: false,
                      pode_ajudar: false,
                      modo: "codigo",
                      total: 0,
                      shopee: 0,
                      mercado_livre: 0,
                      avulso: 0,
                      id_execucao: null,
                      status: "pendente" as const,
                    }),
                    base_id: baseIdEff,
                    status: statusNorm as SituacaoBaseColeta["status"],
                    id_execucao: result?.id_execucao ?? atual?.id_execucao ?? null,
                    total: Number(totais?.total ?? atual?.total ?? 0),
                    shopee: Number(totais?.shopee ?? atual?.shopee ?? 0),
                    mercado_livre: Number(totais?.mercado_livre ?? atual?.mercado_livre ?? 0),
                    avulso: Number(totais?.avulso ?? atual?.avulso ?? 0),
                    participando: false,
                  },
                };
              });
            }
            setGruposExpandidos((prev) => ({ ...prev, [statusNorm]: true }));
            if (totais) setTotaisColeta(totais);
          }
          const gravados = Array.isArray(result?.itens_gravados) ? result.itens_gravados : [];
          if (gravados.length) {
            const mapServico = (raw: string): ServicoColeta => {
              const s = String(raw || "").toLowerCase();
              if (s.includes("shopee")) return "Shopee";
              if (s.includes("mercado") || s.includes("flex") || s === "ml") return "Mercado Livre";
              return "Avulso";
            };
            const ultimo = gravados[gravados.length - 1];
            setUltimaLeitura({
              codigo: String(ultimo.codigo || "").trim(),
              servico: mapServico(String(ultimo.servico || "")),
              status: "enviado",
            });
            setCodigosSessao((prev) => {
              const next = new Set(prev);
              const novos = gravados.filter((it) => {
                const cod = String(it.codigo || "").trim();
                return Boolean(cod) && !next.has(cod);
              });
              for (const it of novos) next.add(String(it.codigo || "").trim());
              if (novos.length) {
                setTotaisSessao((prevTotais) => {
                  const nextTotais = { ...prevTotais };
                  for (const it of novos) {
                    const servico = mapServico(String(it.servico || ""));
                    if (servico === "Shopee") nextTotais.shopee += 1;
                    else if (servico === "Mercado Livre") nextTotais.mercado_livre += 1;
                    else nextTotais.avulso += 1;
                    nextTotais.total += 1;
                  }
                  return nextTotais;
                });
              }
              return next;
            });
          }
          if (baseId) void carregarResumoBase(baseId);
          void carregarSituacao();
        }}
      />
    </ScrollView>
      </View>
    </>
  );
}
