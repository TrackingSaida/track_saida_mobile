import React, { useState, useRef, useCallback, useMemo, useEffect } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  TextInput,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Modal,
  ScrollView,
  Dimensions,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { RootStackParamList } from "../../../../App";
import { useThemeColors } from "../../../theme/colors";
import { CameraView, useCameraPermissions } from "expo-camera";
import type { BarcodeScanningResult } from "expo-camera";
import { useFocusEffect, useIsFocused } from "@react-navigation/native";
import { useScannerTorch } from "../hooks/useScannerTorch";
import ScannerTorchButton from "../components/ScannerTorchButton";
import { scanCodigo, assumirEntrega, getEntrega, confirmarNovaSaidaMesmoEntregador, confirmarReativacaoEncerrado, lancarAvulsoMobile, confirmarSaidaSessoes, getSaidaSessoesPendentes, type ScanOrigem } from "../api";
import { formatApiError } from "../../../utils/formatApiError";
import { classifyCodigoParaOperacao } from "../../operacao/parseCodigoQr";
import { useModoRemoverLeitura } from "../../operacao/hooks/useModoRemoverLeitura";
import { confirmarERemoverLeituraPorId, mensagemErroRemocao } from "../../operacao/leiturasRemocaoApi";
import { useScanSessionStore } from "../../../store/scanSessionStore";
import { useSaidaConfirmacaoUiStore } from "../../../store/saidaConfirmacaoUiStore";
import { useDeliveryStore } from "../../../store/deliveryStore";
import { useMotoboyPrefsStore } from "../../../store/motoboyPrefsStore";
import { useAuthStore } from "../../../store/authStore";
import { effectivePodeDigitarCodigoManual, effectivePodeCriarAvulsoSaida, effectiveAvulsoExigeFoto, effectiveAvulsoPermitirFotos, effectiveConfirmacaoSaidaSessoes, ownerExigeSelecaoAvulso, isStaffEntregaRole } from "../../../utils/role";
import { playSound } from "../../../utils/sound";
import { deliveryNeedsAddressForRoute, runPostScanRouteFlow } from "../utils/postScanRouteFlow";
import { navigateToEntregasList } from "../utils/navigationHelpers";
import { bootstrapStaffEntregaOperacional } from "../utils/staffEntregaBootstrap";
import { getEntregaActorMotoboyId } from "../../../utils/role";
import type { EntregaListItem } from "../types";
import AvulsoLancamentoModal from "../../operacao/components/AvulsoLancamentoModal";
import AvulsoSelecionarModal from "../../operacao/components/AvulsoSelecionarModal";
import type { AvulsoPendenteItem } from "../../operacao/saidasApi";
import { usePhotoCaptureStore } from "../../../store/photoCaptureStore";

type Props = NativeStackScreenProps<RootStackParamList, "Scan">;

function classifyServico(serv?: string | null): "Shopee" | "Flex" | "Avulso" {
  const s = (serv || "").trim().toLowerCase();
  if (s.includes("shopee")) return "Shopee";
  if (s.includes("mercado") || s.includes("ml") || s.includes("flex")) return "Flex";
  return "Avulso";
}

// Debounce: evita processar o mesmo código várias vezes (performance igual/superior ao painel web)
const SCAN_DEBOUNCE_MS = 1500;
/** Liberação do lock após bip confirmado (evita frame duplicado sem “congelar” a câmera). */
const SCAN_UNLOCK_MS = 180;
const SCAN_UNLOCK_DUP_MS = 150;
const SCAN_UNLOCK_ERR_MS = 250;
const recentCodes = new Map<string, number>();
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

// Mobile motoboy: leitura por câmera somente via QRCode.
const BARCODE_TYPES: import("expo-camera").BarcodeType[] = [
  "qr",
];

const FRAME_SIZE = Math.min(Dimensions.get("window").width, Dimensions.get("window").height) * 0.52;
const CORNER_LENGTH = 32;
const CORNER_THICKNESS = 4;
const CORNER_COLOR = "#00bfff"; // azul claro visível sobre a câmera
const FEEDBACK_MS = 900;

type FeedbackTipo = "sucesso" | "duplicado" | "erro" | "info";
type ScanConflictLocal = {
  conflito: true;
  motoboy_atual: string;
  id_saida: number;
  status_atual?: string;
};
type ScanSuccessLocal = {
  conflito: false;
  ja_existia?: boolean;
  qr_atualizado?: boolean;
  qr_alerta?: boolean;
  qr_alerta_mensagem?: string;
  entrega: EntregaListItem;
  fluxo_confirmacao_ativo?: boolean;
};

interface FeedbackVisual {
  tipo: FeedbackTipo;
  mensagem: string;
  codigo?: string;
}

type ApiErroDetalhe = {
  code?: string;
  message?: string;
};

function extrairErroApi(error: unknown): { code?: string; message: string } {
  const fallback = "Não foi possível remover a leitura.";
  if (!error || typeof error !== "object") {
    return { message: fallback };
  }
  const maybe = error as {
    response?: {
      data?: {
        detail?: string | ApiErroDetalhe;
        code?: string;
      };
    };
  };
  const data = maybe.response?.data;
  const detail = data?.detail;
  if (typeof detail === "string" && detail.trim()) {
    return { message: detail };
  }
  if (detail && typeof detail === "object") {
    const code = typeof detail.code === "string" ? detail.code : data?.code;
    const message = typeof detail.message === "string" && detail.message.trim() ? detail.message : fallback;
    return { code, message };
  }
  if (data?.code) {
    return { code: data.code, message: fallback };
  }
  return { message: fallback };
}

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
      {/* Top-left L */}
      <View style={[cornerStyle, { top: 0, left: 0, borderTopWidth: CORNER_THICKNESS, borderLeftWidth: CORNER_THICKNESS }]} />
      {/* Top-right L */}
      <View style={[cornerStyle, { top: 0, right: 0, borderTopWidth: CORNER_THICKNESS, borderRightWidth: CORNER_THICKNESS }]} />
      {/* Bottom-left L */}
      <View style={[cornerStyle, { bottom: 0, left: 0, borderBottomWidth: CORNER_THICKNESS, borderLeftWidth: CORNER_THICKNESS }]} />
      {/* Bottom-right L */}
      <View style={[cornerStyle, { bottom: 0, right: 0, borderBottomWidth: CORNER_THICKNESS, borderRightWidth: CORNER_THICKNESS }]} />
    </View>
  );
}

export default function ScanScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1,
          backgroundColor: colors.background,
          padding: 24,
          paddingTop: Math.max(48, insets.top + 16),
          paddingBottom: Math.max(24, insets.bottom + 8),
        },
        containerCamera: { flex: 1, backgroundColor: "#000" },
        header: { marginBottom: 32 },
        headerOverlay: {
          position: "absolute",
          left: 24,
          right: 24,
          zIndex: 10,
        },
        backText: { fontSize: 16, lineHeight: 22, color: colors.primary, marginBottom: 8 },
        backTextWhite: { fontSize: 15, lineHeight: 20, color: "#fff", marginBottom: 4, fontWeight: "600" },
        title: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: colors.text },
        titleWhite: { fontSize: 20, lineHeight: 26, fontWeight: "700", color: "#fff" },
        subtitle: { fontSize: 14, lineHeight: 19, color: colors.textSecondary, marginTop: 4 },
        subtitleWhite: { fontSize: 13, lineHeight: 18, color: "rgba(255,255,255,0.85)", marginTop: 2 },
        input: {
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 12,
          padding: 16,
          fontSize: 18,
          lineHeight: 24,
          marginBottom: 24,
          color: colors.text,
          minHeight: 56,
        },
        btnScan: {
          backgroundColor: colors.success,
          paddingVertical: 18,
          minHeight: 56,
          borderRadius: 12,
          alignItems: "center",
          justifyContent: "center",
        },
        btnDisabled: { opacity: 0.7 },
        btnScanText: { color: colors.primaryContrast, fontSize: 18, fontWeight: "600" },
        linkManual: { marginTop: 24, alignItems: "center" },
        linkManualText: { fontSize: 15, color: colors.primary },
        linkManualWhite: { paddingVertical: 8, alignItems: "center" },
        linkManualTextWhite: { fontSize: 14, color: "rgba(255,255,255,0.92)" },
        btnAvulsoFooter: {
          marginTop: 4,
          backgroundColor: colors.primary,
          paddingVertical: 12,
          borderRadius: 10,
          alignItems: "center",
        },
        btnAvulsoFooterText: { color: colors.primaryContrast, fontSize: 15, fontWeight: "600" },
        permissionText: { fontSize: 16, color: colors.text, textAlign: "center", marginBottom: 24 },
        loadingOverlay: {
          ...StyleSheet.absoluteFillObject,
          backgroundColor: colors.overlay,
          justifyContent: "center",
          alignItems: "center",
          zIndex: 5,
        },
        loadingText: { color: "#fff", marginTop: 12, fontSize: 16 },
        processingChip: {
          position: "absolute",
          alignSelf: "center",
          top: "58%",
          zIndex: 8,
          backgroundColor: "rgba(0,0,0,0.55)",
          paddingHorizontal: 14,
          paddingVertical: 6,
          borderRadius: 16,
        },
        processingChipText: { color: "#fff", fontSize: 13, fontWeight: "600" },
        footerOverlay: {
          position: "absolute",
          bottom: 0,
          left: 12,
          right: 12,
          zIndex: 10,
          maxHeight: "48%",
        },
        scanFrameContainer: {
          ...StyleSheet.absoluteFillObject,
          justifyContent: "center",
          alignItems: "center",
          paddingBottom: 88,
          zIndex: 5,
        },
        scanFrameWrap: { position: "relative" as const },
        contadorRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "space-around",
          marginBottom: 6,
          gap: 6,
        },
        contadorBadge: {
          flex: 1,
          minWidth: 88,
          minHeight: 44,
          paddingVertical: 6,
          paddingHorizontal: 6,
          borderRadius: 8,
          alignItems: "center",
          justifyContent: "center",
        },
        badgeShopee: { backgroundColor: "rgba(238,77,45,0.9)" },
        badgeFlex: { backgroundColor: "rgba(255,224,102,0.9)" },
        badgeAvulso: { backgroundColor: "rgba(99,102,241,0.9)" },
        contadorNum: { fontSize: 18, lineHeight: 22, fontWeight: "700", color: "#fff" },
        contadorLabel: { fontSize: 11, lineHeight: 14, color: "rgba(255,255,255,0.95)", textAlign: "center" },
        btnComecarEntregar: {
          backgroundColor: colors.primary,
          paddingVertical: 14,
          minHeight: 48,
          borderRadius: 12,
          alignItems: "center",
          justifyContent: "center",
          marginBottom: 4,
        },
        btnComecarEntregarText: {
          color: colors.primaryContrast,
          fontSize: 17,
          lineHeight: 22,
          fontWeight: "600",
          textAlign: "center",
        },
        verListaBtn: {
          paddingVertical: 8,
          minHeight: 36,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: "rgba(0,0,0,0.45)",
          borderRadius: 8,
          marginBottom: 4,
        },
        verListaText: { color: "#fff", fontSize: 13, lineHeight: 18 },
        secondaryActionsRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          marginTop: 4,
        },
        secondaryActionBtn: {
          flex: 1,
          minWidth: 120,
          minHeight: 44,
          paddingVertical: 10,
          paddingHorizontal: 8,
          borderRadius: 10,
          borderWidth: 1.5,
          borderColor: "rgba(255,255,255,0.55)",
          backgroundColor: "rgba(0,0,0,0.35)",
          alignItems: "center",
          justifyContent: "center",
        },
        secondaryActionBtnDisabled: { opacity: 0.5 },
        secondaryActionBtnText: {
          fontSize: 14,
          lineHeight: 18,
          color: "#fff",
          fontWeight: "700",
          textAlign: "center",
        },
        listaLeituras: {
          maxHeight: 200,
          backgroundColor: "rgba(0,0,0,0.75)",
          borderRadius: 8,
          marginBottom: 6,
        },
        listaScroll: { maxHeight: 200 },
        listaItem: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingVertical: 8,
          paddingHorizontal: 12,
          minHeight: 44,
          borderBottomWidth: 1,
          borderBottomColor: "rgba(255,255,255,0.2)",
        },
        listaItemInfo: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0 },
        listaItemCodigo: { color: "#fff", fontSize: 14, lineHeight: 19, fontWeight: "600", flexShrink: 1 },
        servicoBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
        servicoBadgeText: { color: "#fff", fontSize: 12, lineHeight: 16, fontWeight: "600" },
        btnRemover: {
          paddingVertical: 6,
          paddingHorizontal: 12,
          minHeight: 32,
          borderRadius: 6,
          backgroundColor: "rgba(220,53,69,0.8)",
          justifyContent: "center",
        },
        btnRemoverText: { color: "#fff", fontSize: 13, lineHeight: 17, fontWeight: "600" },
        modalOverlay: {
          flex: 1,
          backgroundColor: colors.overlay,
          justifyContent: "center",
          padding: 24,
        },
        modalBox: { backgroundColor: colors.backgroundCard, borderRadius: 12, padding: 24 },
        modalTitle: { fontSize: 18, fontWeight: "600", marginBottom: 12, color: colors.text },
        modalMessage: { fontSize: 16, color: colors.text, marginBottom: 24 },
        modalHelp: { fontSize: 12, color: colors.textSecondary, marginBottom: 8, marginTop: -4 },
        modalActions: { flexDirection: "row", justifyContent: "flex-end", gap: 12 },
        modalBtnCancel: { paddingVertical: 12, paddingHorizontal: 24 },
        modalBtnCancelText: { color: colors.textSecondary, fontSize: 16 },
        modalBtnOk: {
          backgroundColor: colors.primary,
          paddingVertical: 12,
          paddingHorizontal: 24,
          borderRadius: 8,
        },
        modalBtnOkText: { color: colors.primaryContrast, fontWeight: "600", fontSize: 16 },
      }),
    [colors, insets.top, insets.bottom]
  );
  const leiturasSession = useScanSessionStore((s) => s.leituras);
  const addLeituraStore = useScanSessionStore((s) => s.addLeitura);
  const setLeiturasStore = useScanSessionStore((s) => s.setLeituras);
  const removeLeituraStore = useScanSessionStore((s) => s.removeLeitura);
  const clearLeituras = useScanSessionStore((s) => s.clearLeituras);
  const setRotaIniciada = useScanSessionStore((s) => s.setRotaIniciada);
  const clearSessionIfRotaIniciada = useScanSessionStore((s) => s.clearSessionIfRotaIniciada);

  const [modoManual, setModoManual] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [showAvulsoModal, setShowAvulsoModal] = useState(false);
  const [showAvulsoSelect, setShowAvulsoSelect] = useState(false);
  const photoCaptureActive = usePhotoCaptureStore((s) => s.hardwareBusy);
  const holdScannerCamera = showAvulsoModal || showAvulsoSelect || photoCaptureActive;

  useEffect(() => {
    if (!route.params?.resumeAvulso) return;
    if (ownerExigeSelecaoAvulso(useAuthStore.getState().currentUser)) {
      setShowAvulsoSelect(true);
    } else {
      setShowAvulsoModal(true);
    }
    navigation.setParams({ resumeAvulso: undefined });
  }, [route.params?.resumeAvulso, navigation]);
  const [loading, setLoading] = useState(false);
  /** Só para bip de câmera: chip leve, sem pausar o scanner nem overlay cheio. */
  const [cameraBusy, setCameraBusy] = useState(false);
  const [conflito, setConflito] = useState<{
    motoboy_atual: string;
    id_saida: number;
    status_atual?: string;
    staff_assume_imediato?: boolean;
  } | null>(null);
  const [conflitoDiaAnterior, setConflitoDiaAnterior] = useState<{
    id_saida: number;
    data_operacional_anterior: string;
    motoboy_nome: string;
    codigo: string;
  } | null>(null);
  const [conflitoEncerrado, setConflitoEncerrado] = useState<{
    id_saida: number;
    codigo: string;
  } | null>(null);
  const [assumindo, setAssumindo] = useState(false);
  const [confirmandoDiaAnterior, setConfirmandoDiaAnterior] = useState(false);
  const [confirmandoEncerrado, setConfirmandoEncerrado] = useState(false);
  const [iniciandoRota, setIniciandoRota] = useState(false);
  const [fluxoConfirmacaoAtivo, setFluxoConfirmacaoAtivo] = useState(false);
  const confirmacaoNasClaims = useAuthStore((s) =>
    effectiveConfirmacaoSaidaSessoes(s.currentUser)
  );
  const exigeConfirmacaoSaida = fluxoConfirmacaoAtivo || confirmacaoNasClaims;
  const [listaExpandida, setListaExpandida] = useState(false);
  const [removendoId, setRemovendoId] = useState<number | null>(null);
  const [showPrepararRotaModal, setShowPrepararRotaModal] = useState(false);
  const [faltamEnderecoNaSessao, setFaltamEnderecoNaSessao] = useState(0);
  const [feedbackVisual, setFeedbackVisual] = useState<FeedbackVisual | null>(null);
  const scanLocked = useRef(false);
  const feedbackClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRoute = useDeliveryStore((s) => s.startRoute);
  const roteirizacaoHabilitada = useMotoboyPrefsStore((s) => s.roteirizacaoHabilitada);
  const prepararDuranteBipagem = useMotoboyPrefsStore(
    (s) => s.prepararRotaMomento === "durante_bipagem"
  );
  const currentUser = useAuthStore((s) => s.currentUser);
  const podeDigitarManual = effectivePodeDigitarCodigoManual(currentUser);
  const podeLancarAvulso = effectivePodeCriarAvulsoSaida(currentUser);
  const exigeSelecaoAvulso = ownerExigeSelecaoAvulso(currentUser);
  const avulsoExigeFoto = effectiveAvulsoExigeFoto(currentUser);
  const avulsoPermitirFotos = effectiveAvulsoPermitirFotos(currentUser);
  const [permission, requestPermission] = useCameraPermissions();
  const isFocused = useIsFocused();
  // Desliga tocha e libera hardware enquanto o modal de avulso usa ImagePicker.
  const torch = useScannerTorch(
    isFocused && !!permission?.granted && !modoManual && !holdScannerCamera
  );
  const sessionHadNewScanRef = useRef(false);

  // Ao sair do scanner, uma única sincronização dos pendentes (não a cada bip).
  useFocusEffect(
    useCallback(() => {
      return () => {
        if (sessionHadNewScanRef.current) {
          sessionHadNewScanRef.current = false;
          void useDeliveryStore.getState().loadDeliveries();
        }
      };
    }, [])
  );

  const pushFeedback = useCallback((tipo: FeedbackTipo, mensagem: string, codigoItem?: string) => {
    if (feedbackClearRef.current) {
      clearTimeout(feedbackClearRef.current);
      feedbackClearRef.current = null;
    }
    setFeedbackVisual({ tipo, mensagem, codigo: codigoItem });
    feedbackClearRef.current = setTimeout(() => {
      setFeedbackVisual(null);
      feedbackClearRef.current = null;
    }, FEEDBACK_MS);
  }, []);

  const feedbackColors = useCallback((tipo: FeedbackTipo) => {
    if (tipo === "sucesso") return { bg: "rgba(25,135,84,0.28)", border: "rgba(25,135,84,0.6)", fg: "#d7ffe7" };
    if (tipo === "duplicado") return { bg: "rgba(255,193,7,0.26)", border: "rgba(255,193,7,0.6)", fg: "#fff3cd" };
    if (tipo === "erro") return { bg: "rgba(220,53,69,0.26)", border: "rgba(220,53,69,0.6)", fg: "#f8d7da" };
    return { bg: "rgba(13,110,253,0.26)", border: "rgba(13,110,253,0.55)", fg: "#cfe2ff" };
  }, []);

  const renderFeedback = useCallback(() => {
    if (!feedbackVisual) return null;
    const c = feedbackColors(feedbackVisual.tipo);
    return (
      <View
        style={{
          position: "absolute",
          left: 16,
          right: 16,
          top: insets.top + 94,
          zIndex: 12,
          borderRadius: 10,
          borderWidth: 1,
          paddingVertical: 9,
          paddingHorizontal: 12,
          backgroundColor: c.bg,
          borderColor: c.border,
        }}
      >
        <Text style={{ color: c.fg, fontSize: 14, fontWeight: "700" }}>{feedbackVisual.mensagem}</Text>
        {feedbackVisual.codigo ? (
          <Text style={{ color: c.fg, fontSize: 13, marginTop: 2 }}>{feedbackVisual.codigo}</Text>
        ) : null}
      </View>
    );
  }, [feedbackVisual, feedbackColors, insets.top, insets.bottom]);

  const isStaffEntrega = isStaffEntregaRole(
    useAuthStore((s) => s.currentUser?.role as number | undefined)
  );
  const [staffScanReady, setStaffScanReady] = useState(!isStaffEntrega);

  const leaveScan = useCallback(() => {
    if (isStaffEntrega) {
      if (navigation.canGoBack()) navigation.goBack();
      return;
    }
    navigation.navigate("Tabs", undefined, { pop: true });
  }, [isStaffEntrega, navigation]);

  const afterStaffOrMotoboyScan = useCallback(
    (idSaida: number, delivery?: EntregaListItem | null) => {
      if (delivery) sessionHadNewScanRef.current = true;
      runPostScanRouteFlow(idSaida, navigation, { delivery });
    },
    [navigation]
  );

  useFocusEffect(
    useCallback(() => {
      if (!isStaffEntrega) {
        setStaffScanReady(true);
        return;
      }
      let cancelled = false;
      const alreadyReady =
        getEntregaActorMotoboyId(useAuthStore.getState().currentUser) != null;
      if (!alreadyReady) {
        setStaffScanReady(false);
      }
      void bootstrapStaffEntregaOperacional().then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setStaffScanReady(false);
          Alert.alert(result.title, result.message, [
            { text: "OK", onPress: () => leaveScan() },
          ]);
          return;
        }
        setStaffScanReady(true);
      });
      return () => {
        cancelled = true;
      };
    }, [isStaffEntrega, leaveScan])
  );

  useFocusEffect(
    useCallback(() => {
      const sub = navigation.addListener("beforeRemove", (e) => {
        const type = e.data.action.type;
        if (type !== "GO_BACK" && type !== "POP") return;
        if (isStaffEntrega) return;
        const state = navigation.getState();
        const below = state.routes[state.index - 1];
        if (below?.name !== "PrepareDeliveries") return;
        e.preventDefault();
        navigation.navigate("Tabs", undefined, { pop: true });
      });
      return () => sub();
    }, [isStaffEntrega, navigation])
  );

  const addLeitura = useCallback((ent: { id_saida: number; codigo?: string | null; servico?: string | null }) => {
    const serv = classifyServico(ent.servico);
    addLeituraStore({ id_saida: ent.id_saida, codigo: ent.codigo || "", servico: serv });
  }, [addLeituraStore]);

  /** Merge sessão AGUARDANDO do servidor (ex.: pós-aceite de transferência) nos contadores do Scan. */
  const hidratarLeiturasDaSessaoPendente = useCallback(async () => {
    try {
      const pendentes = await getSaidaSessoesPendentes();
      const ativo = Boolean(pendentes.fluxo_confirmacao_ativo);
      setFluxoConfirmacaoAtivo(ativo);
      if (!ativo || (pendentes.total ?? 0) <= 0 || !Array.isArray(pendentes.itens)) {
        return;
      }
      const itens = pendentes.itens;
      // Merge atômico no setState: relê leituras no write para não apagar bip concurrente.
      useScanSessionStore.setState((state) => {
        const byId = new Map(state.leituras.map((l) => [l.id_saida, l]));
        let mudou = false;
        for (const item of itens) {
          const id = Number(item.id_saida) || 0;
          if (id <= 0 || byId.has(id)) continue;
          byId.set(id, {
            id_saida: id,
            codigo: String(item.codigo || "").trim(),
            servico: classifyServico(item.servico),
          });
          mudou = true;
        }
        if (!mudou) return state;
        return { ...state, leituras: [...byId.values()] };
      });
    } catch {
      /* offline / rede — mantém leituras locais */
    }
  }, []);

  const confirmacaoEpoch = useSaidaConfirmacaoUiStore((s) => s.epoch);

  useEffect(() => {
    if (confirmacaoEpoch <= 0) return;
    void hidratarLeiturasDaSessaoPendente();
  }, [confirmacaoEpoch, hidratarLeiturasDaSessaoPendente]);

  const handlePostScanDelivery = useCallback(
    (idSaida: number, delivery?: EntregaListItem | null) => {
      afterStaffOrMotoboyScan(idSaida, delivery);
    },
    [afterStaffOrMotoboyScan]
  );

  const currentMotoboyId = useAuthStore((s) => getEntregaActorMotoboyId(s.currentUser) ?? undefined);
  const modoRemocao = useModoRemoverLeitura(
    { fluxo: "saida", motoboyId: currentMotoboyId ?? undefined },
    {
      onRemovido: (result) => {
        removeLeituraStore(result.id_saida);
        const code = String(result.codigo || "").trim().toUpperCase();
        if (code) {
          const still = useScanSessionStore
            .getState()
            .leituras.find((l) => String(l.codigo || "").trim().toUpperCase() === code);
          if (still) removeLeituraStore(still.id_saida);
        }
      },
      playOk: () => playSound("success"),
      playErr: () => playSound("error"),
    }
  );
  const sairModoRemoverRef = useRef(modoRemocao.sairModoRemover);
  sairModoRemoverRef.current = modoRemocao.sairModoRemover;

  useFocusEffect(
    useCallback(() => {
      clearSessionIfRotaIniciada();
      void hidratarLeiturasDaSessaoPendente();
      return () => {
        sairModoRemoverRef.current();
      };
    }, [clearSessionIfRotaIniciada, hidratarLeiturasDaSessaoPendente])
  );

  const removerLeitura = useCallback(
    (id_saida: number) => {
      const item = leiturasSession.find((l) => l.id_saida === id_saida);
      const codigo = item?.codigo || String(id_saida);
      void (async () => {
        setRemovendoId(id_saida);
        try {
          const snapshot = leiturasSession;
          const result = await confirmarERemoverLeituraPorId(id_saida, codigo, {
            onConfirmado: () => {
              removeLeituraStore(id_saida);
            },
          });
          if (!result) {
            setLeiturasStore(snapshot);
          }
        } catch (error: unknown) {
          Alert.alert("Erro", mensagemErroRemocao(error));
        } finally {
          setRemovendoId(null);
        }
      })();
    },
    [leiturasSession, removeLeituraStore, setLeiturasStore]
  );

  const contadores = useMemo(() => {
    let Shopee = 0;
    let Flex = 0;
    let Avulso = 0;
    for (const l of leiturasSession) {
      const s = classifyServico(l.servico);
      if (s === "Shopee") Shopee += 1;
      else if (s === "Flex") Flex += 1;
      else Avulso += 1;
    }
    return { Shopee, Flex, Avulso };
  }, [leiturasSession]);

  const codigosLidosSessao = useMemo(() => {
    const set = new Set<string>();
    leiturasSession.forEach((l) => {
      const code = String(l.codigo || "").trim().toUpperCase();
      if (code) set.add(code);
    });
    return set;
  }, [leiturasSession]);

  const scannerAtivo =
    isFocused &&
    staffScanReady &&
    !listaExpandida &&
    !modoManual &&
    !showAvulsoModal &&
    !showAvulsoSelect &&
    !conflito &&
    !conflitoDiaAnterior &&
    !conflitoEncerrado;

  const processarCodigo = useCallback(
    async (raw: string, origem: ScanOrigem = "camera") => {
      if (isStaffEntrega && !staffScanReady) return;
      const rawTrim = String(raw || "").trim();
      if (!rawTrim || scanLocked.current) return;
      const cls = classifyCodigoParaOperacao(rawTrim);
      if (!cls.ok) {
        playSound("error");
        pushFeedback("erro", "Código inválido", rawTrim.slice(0, 60));
        Alert.alert("Código inválido", cls.motivo);
        return;
      }
      const c = String(cls.codigo || "").trim().toUpperCase();
      if (!c) return;
      if (modoRemocao.modoRemover) {
        await modoRemocao.processarCodigoRemocao(c, origem === "manual" ? "manual" : "camera");
        return;
      }
      const codigoParaApi = cls.qr_payload_raw?.trim() ? cls.qr_payload_raw.trim() : c;
      if (codigosLidosSessao.has(c)) {
        if (shouldNotifyDuplicate(`sess:${c}`)) {
          playSound("warn");
          pushFeedback("duplicado", "Código já lido nesta sessão", c);
        }
        return;
      }
      if (isRecentlyScanned(c) || isRecentlyScanned(rawTrim)) {
        if (shouldNotifyDuplicate(`frame:${c}`)) {
          playSound("warn");
          pushFeedback("duplicado", "Código já está em processamento", c);
        }
        return;
      }
      markScanned(c);
      markScanned(rawTrim);
      scanLocked.current = true;
      // Câmera: não usa loading global (pausava o scanner e cobria a tela).
      if (origem === "camera") setCameraBusy(true);
      else setLoading(true);
      setConflito(null);
      setConflitoDiaAnterior(null);
      setConflitoEncerrado(null);

      try {
        const result = await scanCodigo(codigoParaApi, origem);
        if ((result as { code?: string }).code === "ENVIADO_PARA_BASE") {
          const msg =
            String((result as { message?: string }).message || "").trim() ||
            "Pedido já foi enviado para a base.";
          playSound("error");
          pushFeedback("erro", msg, c);
          setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_ERR_MS);
          return;
        }
        if ((result as { code?: string }).code === "STATUS_FINALIZADO") {
          const statusAtual = String((result as { status_atual?: string }).status_atual ?? "FINALIZADO");
          playSound("warn");
          pushFeedback("erro", `Pedido bloqueado: status ${statusAtual}.`, c);
          setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_ERR_MS);
          return;
        }
        if ((result as { code?: string }).code === "LEITURA_DIA_ANTERIOR") {
          const r = result as {
            id_saida: number;
            data_operacional_anterior: string;
            motoboy_nome?: string | null;
          };
          setConflitoDiaAnterior({
            id_saida: Number(r.id_saida ?? 0),
            data_operacional_anterior: String(r.data_operacional_anterior ?? ""),
            motoboy_nome: String(r.motoboy_nome ?? "Motoboy"),
            codigo: c,
          });
          playSound("warn");
          pushFeedback("info", "Pedido já lido em data anterior. Confirme saída hoje.", c);
          return;
        }
        if ((result as { code?: string }).code === "LEITURA_ENCERRADO_SISTEMA") {
          const r = result as { id_saida: number };
          setConflitoEncerrado({
            id_saida: Number(r.id_saida ?? 0),
            codigo: c,
          });
          playSound("warn");
          pushFeedback("info", "Pedido encerrado. Confirme para abrir nova saída.", c);
          return;
        }
        if ((result as { conflito?: boolean }).conflito) {
          const conflitoResult = result as ScanConflictLocal;
          playSound("warn");
          pushFeedback("info", "Conflito de atribuição detectado", c);
          const nomeMotoboy = String(conflitoResult.motoboy_atual || "").trim();
          setConflito({
            motoboy_atual: nomeMotoboy || "outro motoboy",
            id_saida: conflitoResult.id_saida ?? 0,
            status_atual: (conflitoResult as { status_atual?: string }).status_atual,
            staff_assume_imediato: Boolean(
              (conflitoResult as { staff_assume_imediato?: boolean }).staff_assume_imediato
            ),
          });
        } else if ((result as ScanSuccessLocal).entrega) {
          const sucessoResult = result as ScanSuccessLocal;
          if (sucessoResult.fluxo_confirmacao_ativo) {
            setFluxoConfirmacaoAtivo(true);
          }
          if (sucessoResult.qr_atualizado) {
            addLeitura(sucessoResult.entrega);
            setCodigo("");
            playSound("success");
            pushFeedback("sucesso", "QR da etiqueta salvo", c);
            afterStaffOrMotoboyScan(sucessoResult.entrega.id_saida, sucessoResult.entrega);
            setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_MS);
            return;
          }
          if (sucessoResult.qr_alerta) {
            if (!sucessoResult.ja_existia) {
              addLeitura(sucessoResult.entrega);
              afterStaffOrMotoboyScan(sucessoResult.entrega.id_saida, sucessoResult.entrega);
            }
            setCodigo("");
            playSound("warn");
            pushFeedback(
              "duplicado",
              sucessoResult.qr_alerta_mensagem ||
                "Bipe de novo o QR do Mercado Livre para a etiqueta",
              c
            );
            setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_DUP_MS);
            return;
          }
          if (sucessoResult.ja_existia) {
            playSound("warn");
            pushFeedback("duplicado", "Código já registrado anteriormente", c);
            setCodigo("");
            setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_DUP_MS);
            return;
          }
          addLeitura(sucessoResult.entrega);
          setCodigo("");
          playSound("success");
          pushFeedback("sucesso", "Leitura registrada", c);
          afterStaffOrMotoboyScan(sucessoResult.entrega.id_saida, sucessoResult.entrega);
          setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_MS);
        }
      } catch (e: unknown) {
        const ax = e as {
          response?: { status?: number; data?: { detail?: string | ApiErroDetalhe; code?: string } };
          code?: string;
          name?: string;
          message?: string;
        };
        const apiErro = extrairErroApi(e);
        if (apiErro.code === "BLOQUEADO_AUSENCIAS") {
          playSound("error");
          pushFeedback("erro", "Limite de tentativas atingido.", c);
          Alert.alert(
            "Limite de tentativas",
            "Limite de tentativas atingido. Solicite liberação à operação."
          );
          setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_ERR_MS);
          return;
        }
        const dataCode =
          typeof ax?.response?.data === "object" && ax?.response?.data
            ? String((ax.response.data as { code?: string }).code || "")
            : "";
        if (apiErro.code === "ENTRADA_OBRIGATORIA" || dataCode === "ENTRADA_OBRIGATORIA") {
          const msgEntrada = "Este pacote ainda não teve entrada na base.";
          playSound("error");
          pushFeedback("erro", msgEntrada, c);
          Alert.alert("Entrada necessária", msgEntrada);
          setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_ERR_MS);
          return;
        }
        // 401 pós-refresh: sem replay do POST — não marcar sucesso; orientar novo bip.
        const scanAuthBlocked =
          ax?.name === "ScanAuthRetryBlockedError" ||
          (ax as { code?: string })?.code === "SCAN_AUTH_RETRY_BLOCKED" ||
          String(ax?.message || "").includes("Escaneie de novo");
        if (scanAuthBlocked || ax?.response?.status === 401) {
          const msg =
            "Não foi possível confirmar a leitura. Escaneie de novo.";
          playSound("error");
          pushFeedback("erro", msg, c);
          Alert.alert("Leitura não confirmada", msg);
          setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_ERR_MS);
          return;
        }
        // Timeout/rede: resultado incerto — verificar antes de insistir às cegas.
        const semRespostaClara =
          !ax?.response &&
          (ax?.code === "ECONNABORTED" ||
            ax?.code === "ERR_NETWORK" ||
            ax?.name === "AbortError" ||
            ax?.code === "ERR_CANCELED");
        if (semRespostaClara) {
          const msg =
            "Não deu para confirmar se a leitura entrou. Verifique a lista da sessão ou escaneie de novo.";
          playSound("error");
          pushFeedback("erro", msg, c);
          Alert.alert("Confirmação pendente", msg);
          setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_ERR_MS);
          return;
        }
        const msg = formatApiError(e, "Código não encontrado ou erro ao processar.");
        playSound("error");
        pushFeedback("erro", msg, c);
        Alert.alert("Erro", msg);
        setTimeout(() => (scanLocked.current = false), SCAN_UNLOCK_ERR_MS);
      } finally {
        if (origem === "camera") setCameraBusy(false);
        else setLoading(false);
      }
    },
    [
      addLeitura,
      afterStaffOrMotoboyScan,
      codigosLidosSessao,
      isStaffEntrega,
      pushFeedback,
      modoRemocao,
      staffScanReady,
    ]
  );

  const handleBarcodeScanned = useCallback(
    (event: BarcodeScanningResult | { nativeEvent: BarcodeScanningResult }) => {
      const result = "nativeEvent" in event ? event.nativeEvent : event;
      const type = String(result?.type || "").toLowerCase();
      if (type && type !== "qr") return;
      const data = result?.data ?? "";
      if (data && !scanLocked.current) {
        processarCodigo(data, "camera");
      }
    },
    [processarCodigo]
  );

  const handleScanManual = async () => {
    if (isStaffEntrega && !staffScanReady) return;
    const c = codigo.trim();
    if (!c) {
      Alert.alert("Atenção", "Digite o código.");
      return;
    }
    await processarCodigo(c, "manual");
  };

  const handleLancarAvulso = useCallback(
    async (payload: {
      identificacao: string | null;
      quantidade: number;
      fotoObjectKeys: string[];
      photoIds: string[];
      campos?: Record<string, string>;
      motivo_excepcional?: string;
    }) => {
      setLoading(true);
      try {
        const res = await lancarAvulsoMobile({
          identificacao: payload.identificacao,
          quantidade: payload.quantidade,
          ...(payload.campos && Object.keys(payload.campos).length ? { campos: payload.campos } : {}),
          ...(payload.motivo_excepcional ? { motivo_excepcional: payload.motivo_excepcional } : {}),
          ...(payload.fotoObjectKeys.length
            ? {
                foto_object_keys: payload.fotoObjectKeys,
                photo_ids: payload.photoIds,
                foto_object_key: payload.fotoObjectKeys[0],
                photo_id: payload.photoIds[0],
              }
            : {}),
        });
        (res.saidas ?? []).forEach((s) => {
          addLeitura({ id_saida: s.id_saida, codigo: s.codigo, servico: "Avulso" });
        });
        playSound("success");
        pushFeedback("sucesso", res.mensagem || "Avulsos lançados com sucesso.");
        setShowAvulsoModal(false);
        setModoManual(false);
      } catch (e: unknown) {
        // Modal exibe mensagem amigável + Tentar novamente; evita Alert duplicado.
        playSound("error");
        throw e;
      } finally {
        setLoading(false);
      }
    },
    [addLeitura, pushFeedback]
  );

  const handleSelecionarAvulso = useCallback(
    async (item: AvulsoPendenteItem) => {
      const codigoSel = String(item.codigo || "").trim();
      if (!codigoSel) {
        throw new Error("Avulso sem código.");
      }
      setShowAvulsoSelect(false);
      await processarCodigo(codigoSel, "selecao");
    },
    [processarCodigo]
  );

  const handleAssumir = async () => {
    if (!conflito) return;
    setAssumindo(true);
    try {
      await assumirEntrega(conflito.id_saida);
      const entrega = await getEntrega(conflito.id_saida);
      addLeitura(entrega);
      setConflito(null);
      scanLocked.current = false;
      playSound("success");
      const eraEntregue = String(conflito.status_atual ?? "")
        .toLowerCase()
        .includes("entregue");
      pushFeedback(
        "sucesso",
        isStaffEntrega
          ? "Pacote assumido pela operação"
          : eraEntregue
            ? "Reatribuído — Em rota"
            : "Leitura assumida",
        entrega.codigo ?? String(conflito.id_saida)
      );
      afterStaffOrMotoboyScan(conflito.id_saida, entrega);
    } catch (e: unknown) {
      const { isTransferenciaAguardandoAceite } = await import("../api");
      const aguardando = isTransferenciaAguardandoAceite(e);
      if (aguardando) {
        setConflito(null);
        scanLocked.current = false;
        playSound("error");
        const titulo = aguardando.motoboyOrigemNome
          ? `Aguardando ${aguardando.motoboyOrigemNome}`
          : "Aguardando aceite";
        pushFeedback("erro", titulo);
        Alert.alert(titulo, aguardando.message);
        return;
      }
      const msg = formatApiError(e, "Erro ao assumir.");
      playSound("error");
      pushFeedback("erro", msg);
      Alert.alert("Erro", msg);
    } finally {
      setAssumindo(false);
    }
  };

  const formatDatePtBr = useCallback((iso: string) => {
    const p = String(iso || "").split("-");
    if (p.length !== 3) return iso;
    return `${p[2]}/${p[1]}/${p[0]}`;
  }, []);

  const handleConfirmarDiaAnterior = useCallback(async () => {
    if (!conflitoDiaAnterior) return;
    const idSaida = conflitoDiaAnterior.id_saida;
    setConfirmandoDiaAnterior(true);
    try {
      await confirmarNovaSaidaMesmoEntregador(idSaida);
      const entrega = await getEntrega(idSaida);
      addLeitura(entrega);
      playSound("success");
      pushFeedback("sucesso", "Nova saída confirmada", entrega.codigo ?? conflitoDiaAnterior.codigo);
      setConflitoDiaAnterior(null);
      scanLocked.current = false;
      afterStaffOrMotoboyScan(idSaida, entrega);
    } catch (e: unknown) {
      const msg = formatApiError(e, "Erro ao confirmar nova saída.");
      playSound("error");
      pushFeedback("erro", msg, conflitoDiaAnterior.codigo);
      Alert.alert("Erro", msg);
    } finally {
      setConfirmandoDiaAnterior(false);
    }
  }, [addLeitura, afterStaffOrMotoboyScan, conflitoDiaAnterior, pushFeedback]);

  const handleCancelarDiaAnterior = useCallback(() => {
    setConflitoDiaAnterior(null);
    scanLocked.current = false;
  }, []);

  const handleConfirmarEncerrado = useCallback(async () => {
    if (!conflitoEncerrado) return;
    const idSaida = conflitoEncerrado.id_saida;
    setConfirmandoEncerrado(true);
    try {
      await confirmarReativacaoEncerrado(idSaida);
      const entrega = await getEntrega(idSaida);
      addLeitura(entrega);
      playSound("success");
      pushFeedback("sucesso", "Nova saída confirmada", entrega.codigo ?? conflitoEncerrado.codigo);
      setConflitoEncerrado(null);
      scanLocked.current = false;
      afterStaffOrMotoboyScan(idSaida, entrega);
    } catch (e: unknown) {
      const msg = formatApiError(e, "Erro ao confirmar nova saída.");
      playSound("error");
      pushFeedback("erro", msg, conflitoEncerrado.codigo);
      Alert.alert("Erro", msg);
    } finally {
      setConfirmandoEncerrado(false);
    }
  }, [addLeitura, afterStaffOrMotoboyScan, conflitoEncerrado, pushFeedback]);

  const handleCancelarEncerrado = useCallback(() => {
    setConflitoEncerrado(null);
    scanLocked.current = false;
  }, []);

  const handleComecarEntregar = async () => {
    if (leiturasSession.length === 0) return;
    const deliveryIds = leiturasSession.map((l) => l.id_saida);
    const store = useDeliveryStore.getState();
    const conhecidas = [
      ...store.pendingDeliveries,
      ...store.deliveriesWithoutAddress,
      ...store.deliveriesWithAddress,
    ];
    const semEndereco = deliveryIds.filter((id) => {
      const entrega = conhecidas.find((d) => d.id_saida === id);
      return !entrega || deliveryNeedsAddressForRoute(entrega);
    }).length;
    setIniciandoRota(true);
    try {
      if (exigeConfirmacaoSaida) {
        const pendentes = await getSaidaSessoesPendentes().catch(() => null);
        const totalPend =
          pendentes?.fluxo_confirmacao_ativo && (pendentes.total ?? 0) > 0
            ? pendentes.total
            : 0;
        if (totalPend <= 0) {
          clearLeituras();
          setRotaIniciada(true);
          navigateToEntregasList(navigation);
          return;
        }
        const resposta = await confirmarSaidaSessoes({
          sessao_ids: pendentes?.sessao_ids ?? [],
        });
        setFaltamEnderecoNaSessao(semEndereco);
        clearLeituras();
        setRotaIniciada(true);
        if ((resposta.total_confirmado ?? 0) <= 0) {
          navigateToEntregasList(navigation);
          return;
        }
      } else {
        await startRoute(deliveryIds);
        setFaltamEnderecoNaSessao(semEndereco);
        clearLeituras();
        setRotaIniciada(true);
      }
      if (roteirizacaoHabilitada) {
        setShowPrepararRotaModal(true);
      } else {
        navigateToEntregasList(navigation);
      }
    } catch (e: unknown) {
      const msg = formatApiError(e, "Erro ao iniciar rota.");
      playSound("error");
      Alert.alert("Erro", msg);
    } finally {
      setIniciandoRota(false);
    }
  };

  const handlePrepararRota = () => {
    setShowPrepararRotaModal(false);
    navigation.navigate("PrepareDeliveries");
  };

  const handleGerarRotaDaSessao = () => {
    setShowPrepararRotaModal(false);
    navigation.navigate("PrepareDeliveries", { autoGenerate: true });
  };

  const handleIrParaPendentes = () => {
    setShowPrepararRotaModal(false);
    navigateToEntregasList(navigation);
  };

  const avulsoModal = (
    <>
      <AvulsoLancamentoModal
        visible={showAvulsoModal}
        loading={loading}
        exigeFoto={avulsoExigeFoto}
        permitirFotos={avulsoPermitirFotos}
        source="scan"
        contextoCampos="SAIDA_AVULSO"
        modoExcepcional={exigeSelecaoAvulso}
        onClose={() => setShowAvulsoModal(false)}
        onConfirm={handleLancarAvulso}
      />
      <AvulsoSelecionarModal
        visible={showAvulsoSelect}
        loading={loading}
        onClose={() => setShowAvulsoSelect(false)}
        onSelect={handleSelecionarAvulso}
      />
    </>
  );

  // Modo manual: digitação como opção secundária (somente com permissão)
  if (modoManual && podeDigitarManual) {
    return (
      <View style={styles.container}>
        <View style={styles.header}>
          <TouchableOpacity onPress={() => setModoManual(false)}>
            <Text style={styles.backText}>← Voltar</Text>
          </TouchableOpacity>
          <Text style={styles.title}>Digitar código</Text>
          <Text style={styles.subtitle}>Quando a câmera não for possível</Text>
        </View>

        <TextInput
          style={styles.input}
          placeholder="Código"
          placeholderTextColor={colors.placeholder}
          value={codigo}
          onChangeText={setCodigo}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!loading}
          autoFocus
        />

        <TouchableOpacity
          style={[styles.btnScan, loading && styles.btnDisabled]}
          onPress={handleScanManual}
          disabled={loading}
        >
          {loading ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={styles.btnScanText}>Confirmar</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.linkManual}
          onPress={() => setModoManual(false)}
          disabled={loading}
        >
          <Text style={styles.linkManualText}>← Usar câmera (padrão)</Text>
        </TouchableOpacity>

        <Modal visible={!!conflito} transparent animationType="fade">
          <View style={styles.modalOverlay}>
            <View style={styles.modalBox}>
              <Text style={styles.modalTitle}>
                {String(conflito?.status_atual ?? "").toLowerCase().includes("entregue")
                  ? "Pedido já entregue"
                  : "Conflito"}
              </Text>
              <Text style={styles.modalMessage}>
                {conflito?.staff_assume_imediato
                  ? `Pedido com o motoboy ${conflito?.motoboy_atual}. Ao confirmar, a operação assume na hora (sem aceite do entregador) e você poderá dar baixa.`
                  : String(conflito?.status_atual ?? "").toLowerCase().includes("entregue")
                    ? `Pedido já entregue pelo motoboy ${conflito?.motoboy_atual}. Deseja reassumir e colocar Em rota?`
                    : `Pedido já atribuído ao motoboy ${conflito?.motoboy_atual}. Deseja assumir?`}
              </Text>
              <View style={styles.modalActions}>
                <TouchableOpacity
                  style={styles.modalBtnCancel}
                  onPress={() => {
                    setConflito(null);
                    scanLocked.current = false;
                  }}
                  disabled={assumindo}
                >
                  <Text style={styles.modalBtnCancelText}>Não</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.modalBtnOk, assumindo && styles.btnDisabled]}
                  onPress={handleAssumir}
                  disabled={assumindo}
                >
                  {assumindo ? (
                    <ActivityIndicator color="#fff" size="small" />
                  ) : (
                    <Text style={styles.modalBtnOkText}>Sim, assumir</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>
        {avulsoModal}
      </View>
    );
  }

  // Modo padrão: câmera em tela cheia
  if (!permission) {
    return (
      <View style={styles.container}>
        <Text style={styles.permissionText}>Carregando permissões...</Text>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.container}>
        <Text style={styles.permissionText}>Precisamos de acesso à câmera para escanear.</Text>
        <TouchableOpacity style={styles.btnScan} onPress={requestPermission}>
          <Text style={styles.btnScanText}>Permitir câmera</Text>
        </TouchableOpacity>
        <>
          <TouchableOpacity
            style={[styles.btnScan, loading && styles.btnDisabled, { marginTop: 10, backgroundColor: colors.primary }]}
            onPress={() => setShowAvulsoSelect(true)}
            disabled={loading}
          >
            <Text style={styles.btnScanText}>Selecionar avulso</Text>
          </TouchableOpacity>
          {podeLancarAvulso ? (
            <TouchableOpacity
              style={[styles.btnScan, loading && styles.btnDisabled, { marginTop: 10 }]}
              onPress={() => setShowAvulsoModal(true)}
              disabled={loading}
            >
              <Text style={styles.btnScanText}>
                {exigeSelecaoAvulso ? "Cadastrar avulso não registrado" : "Lançar Avulso"}
              </Text>
            </TouchableOpacity>
          ) : null}
        </>
        {podeDigitarManual ? (
          <TouchableOpacity style={styles.linkManual} onPress={() => setModoManual(true)}>
            <Text style={styles.linkManualText}>Digitar código manualmente</Text>
          </TouchableOpacity>
        ) : null}
        {avulsoModal}
      </View>
    );
  }

  return (
    <View style={styles.containerCamera}>
      <View style={[styles.headerOverlay, { top: insets.top }]}>
        <TouchableOpacity onPress={leaveScan}>
          <Text style={styles.backTextWhite}>← Voltar</Text>
        </TouchableOpacity>
        <Text style={styles.titleWhite}>
          {modoRemocao.modoRemover ? "Remover leitura" : "Escanear"}
        </Text>
        <Text style={styles.subtitleWhite}>
          {modoRemocao.modoRemover
            ? "Aponte para o código a remover"
            : "Aponte para o QRCode da etiqueta"}
        </Text>
      </View>

      {/*
        Desmonta o scanner enquanto o modal de avulso está aberto.
        Evita conflito CameraView + ImagePicker (recriação da Activity / volta à Home).
      */}
      {holdScannerCamera ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: "#000" }]} />
      ) : (
        <CameraView
          style={StyleSheet.absoluteFill}
          facing="back"
          barcodeScannerSettings={{
            barcodeTypes: BARCODE_TYPES,
          }}
          enableTorch={torch.enableTorch}
          onCameraReady={torch.onCameraReady}
          onBarcodeScanned={scannerAtivo ? handleBarcodeScanned : undefined}
        />
      )}

      {!holdScannerCamera ? (
        <ScannerTorchButton
          mode={torch.mode}
          onPress={torch.cycleMode}
          style={{ top: insets.top + 56, right: 16 }}
        />
      ) : null}

      {renderFeedback()}

      {!holdScannerCamera ? (
        <View style={styles.scanFrameContainer} pointerEvents="none">
          <ScanFrameOverlay wrapStyle={styles.scanFrameWrap} />
        </View>
      ) : null}

      {modoRemocao.modoRemover ? (
        <View
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            top: insets.top + 88,
            borderRadius: 10,
            paddingVertical: 10,
            paddingHorizontal: 12,
            backgroundColor:
              modoRemocao.faixa?.tipo === "ok"
                ? "rgba(25,135,84,0.92)"
                : modoRemocao.faixa?.tipo === "erro"
                  ? "rgba(220,53,69,0.92)"
                  : "rgba(108,117,125,0.92)",
            zIndex: 5,
          }}
        >
          <Text style={{ color: "#fff", fontWeight: "700", textAlign: "center" }}>
            {modoRemocao.faixa?.texto || "Aponte para o código a remover"}
          </Text>
          <TouchableOpacity onPress={modoRemocao.sairModoRemover} style={{ marginTop: 8 }}>
            <Text style={{ color: "#fff", textAlign: "center", fontWeight: "600" }}>
              Voltar a registrar
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {isStaffEntrega && !staffScanReady ? (
        <View style={[styles.processingChip, { top: insets.top + 120 }]} pointerEvents="none">
          <Text style={styles.processingChipText}>Preparando entrega…</Text>
        </View>
      ) : null}

      {cameraBusy ? (
        <View style={[styles.processingChip, { top: insets.top + 120 }]} pointerEvents="none">
          <Text style={styles.processingChipText}>Lendo…</Text>
        </View>
      ) : null}

      <View style={[styles.footerOverlay, { paddingBottom: Math.max(16, insets.bottom) }]}>
        {/* Contador Shopee | Flex | Avulso */}
        <View style={styles.contadorRow}>
          <View style={[styles.contadorBadge, styles.badgeShopee]}>
            <Text style={styles.contadorNum}>{contadores.Shopee}</Text>
            <Text style={styles.contadorLabel}>Shopee</Text>
          </View>
          <View style={[styles.contadorBadge, styles.badgeFlex]}>
            <Text style={styles.contadorNum}>{contadores.Flex}</Text>
            <Text style={styles.contadorLabel}>Flex</Text>
          </View>
          <View style={[styles.contadorBadge, styles.badgeAvulso]}>
            <Text style={styles.contadorNum}>{contadores.Avulso}</Text>
            <Text style={styles.contadorLabel}>Avulso</Text>
          </View>
        </View>

        {leiturasSession.length > 0 && (
          <TouchableOpacity
            style={[styles.btnComecarEntregar, iniciandoRota && styles.btnDisabled]}
            onPress={handleComecarEntregar}
            disabled={iniciandoRota}
          >
            {iniciandoRota ? (
              <ActivityIndicator color="#fff" size="small" />
            ) : (
              <Text style={styles.btnComecarEntregarText}>Começar Entrega</Text>
            )}
          </TouchableOpacity>
        )}

        {leiturasSession.length > 0 && (
          <TouchableOpacity
            style={styles.verListaBtn}
            onPress={() => setListaExpandida((v) => !v)}
            activeOpacity={0.8}
          >
            <Text style={styles.verListaText}>
              {listaExpandida ? "▼ Ocultar lista" : "▲ Ver lista (" + leiturasSession.length + " leituras)"}
            </Text>
          </TouchableOpacity>
        )}

        {listaExpandida && leiturasSession.length > 0 && (
          <View style={styles.listaLeituras}>
            <ScrollView style={styles.listaScroll} showsVerticalScrollIndicator>
              {leiturasSession.map((l) => (
                <View key={l.id_saida} style={styles.listaItem}>
                  <View style={styles.listaItemInfo}>
                    <Text
                      style={styles.listaItemCodigo}
                      numberOfLines={2}
                      ellipsizeMode="tail"
                    >
                      {l.codigo || "—"}
                    </Text>
                    <View style={[styles.servicoBadge, l.servico === "Shopee" && styles.badgeShopee, l.servico === "Flex" && styles.badgeFlex, l.servico === "Avulso" && styles.badgeAvulso]}>
                      <Text style={styles.servicoBadgeText}>{l.servico}</Text>
                    </View>
                  </View>
                  <TouchableOpacity
                    style={styles.btnRemover}
                    onPress={() => removerLeitura(l.id_saida)}
                    disabled={removendoId === l.id_saida}
                  >
                    {removendoId === l.id_saida ? (
                      <ActivityIndicator size="small" color="#dc3545" />
                    ) : (
                      <Text style={styles.btnRemoverText}>Remover</Text>
                    )}
                  </TouchableOpacity>
                </View>
              ))}
            </ScrollView>
          </View>
        )}

        <View style={styles.secondaryActionsRow}>
          <TouchableOpacity
            style={[
              styles.secondaryActionBtn,
              modoRemocao.modoRemover && { borderColor: "#dc3545", backgroundColor: "rgba(220,53,69,0.35)" },
              (cameraBusy || loading) && styles.secondaryActionBtnDisabled,
            ]}
            onPress={() =>
              modoRemocao.modoRemover
                ? modoRemocao.sairModoRemover()
                : modoRemocao.entrarModoRemover()
            }
            disabled={cameraBusy || loading}
            activeOpacity={0.85}
          >
            <Text style={styles.secondaryActionBtnText}>
              {modoRemocao.modoRemover ? "Voltar a registrar" : "Remover por leitura"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.secondaryActionBtn, (cameraBusy || loading) && styles.secondaryActionBtnDisabled]}
            onPress={() => setShowAvulsoSelect(true)}
            disabled={cameraBusy || loading || modoRemocao.modoRemover}
            activeOpacity={0.85}
          >
            <Text style={styles.secondaryActionBtnText}>Selecionar avulso</Text>
          </TouchableOpacity>
          {podeLancarAvulso ? (
            <TouchableOpacity
              style={[styles.secondaryActionBtn, (cameraBusy || loading) && styles.secondaryActionBtnDisabled]}
              onPress={() => setShowAvulsoModal(true)}
              disabled={cameraBusy || loading}
              activeOpacity={0.85}
            >
              <Text style={styles.secondaryActionBtnText}>
                {exigeSelecaoAvulso ? "Não registrado" : "Lançar Avulso"}
              </Text>
            </TouchableOpacity>
          ) : null}
          {podeDigitarManual ? (
            <TouchableOpacity
              style={[styles.secondaryActionBtn, (cameraBusy || loading) && styles.secondaryActionBtnDisabled]}
              onPress={() => setModoManual(true)}
              disabled={cameraBusy || loading}
              activeOpacity={0.85}
            >
              <Text style={styles.secondaryActionBtnText}>Digitar código</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {avulsoModal}

      <Modal visible={!!conflito} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>
              {String(conflito?.status_atual ?? "").toLowerCase().includes("entregue")
                ? "Pedido já entregue"
                : "Conflito"}
            </Text>
            <Text style={styles.modalMessage}>
              {conflito?.staff_assume_imediato
                ? `Pedido com o motoboy ${conflito?.motoboy_atual}. Ao confirmar, a operação assume na hora (sem aceite do entregador) e você poderá dar baixa.`
                : String(conflito?.status_atual ?? "").toLowerCase().includes("entregue")
                  ? `Pedido já entregue pelo motoboy ${conflito?.motoboy_atual}. Deseja reassumir e colocar Em rota?`
                  : `Pedido já atribuído ao motoboy ${conflito?.motoboy_atual}. Deseja assumir?`}
            </Text>
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalBtnCancel}
                onPress={() => {
                  setConflito(null);
                  scanLocked.current = false;
                }}
                disabled={assumindo}
              >
                <Text style={styles.modalBtnCancelText}>Não</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtnOk, assumindo && styles.btnDisabled]}
                onPress={handleAssumir}
                disabled={assumindo}
              >
                {assumindo ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.modalBtnOkText}>Sim, assumir</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={!!conflitoDiaAnterior} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Pedido já lido em data anterior</Text>
            <Text style={styles.modalMessage}>
              Este pedido já foi lido em {formatDatePtBr(conflitoDiaAnterior?.data_operacional_anterior ?? "")} para o motoboy{" "}
              {conflitoDiaAnterior?.motoboy_nome ?? "Motoboy"}.
              {"\n\n"}
              Deseja confirmar que ele está saindo novamente para entrega hoje?
            </Text>
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtnCancel} onPress={handleCancelarDiaAnterior} disabled={confirmandoDiaAnterior}>
                <Text style={styles.modalBtnCancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalBtnOk} onPress={handleConfirmarDiaAnterior} disabled={confirmandoDiaAnterior}>
                {confirmandoDiaAnterior ? (
                  <ActivityIndicator color={colors.primaryContrast} />
                ) : (
                  <Text style={styles.modalBtnOkText}>Confirmar saída hoje</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={!!conflitoEncerrado} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>Pedido encerrado</Text>
            <Text style={styles.modalMessage}>
              Este pedido foi encerrado pelo sistema e não está mais na lista de pendentes.
              {"\n\n"}
              Deseja confirmar uma nova saída para entrega?
            </Text>
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.modalBtnCancel}
                onPress={handleCancelarEncerrado}
                disabled={confirmandoEncerrado}
              >
                <Text style={styles.modalBtnCancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.modalBtnOk}
                onPress={handleConfirmarEncerrado}
                disabled={confirmandoEncerrado}
              >
                {confirmandoEncerrado ? (
                  <ActivityIndicator color={colors.primaryContrast} />
                ) : (
                  <Text style={styles.modalBtnOkText}>Confirmar saída</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={showPrepararRotaModal} transparent animationType="fade">
        <View style={styles.modalOverlay}>
          <View style={styles.modalBox}>
            <Text style={styles.modalTitle}>
              {prepararDuranteBipagem ? "Começar entrega" : "Preparar rota"}
            </Text>
            <Text style={styles.modalMessage}>
              {prepararDuranteBipagem
                ? "Os pedidos já estão na sua lista. O que deseja fazer agora?"
                : "Você deseja preparar sua rota agora?"}
            </Text>
            <View style={[styles.modalActions, { flexDirection: "column", gap: 10 }]}>
              {prepararDuranteBipagem ? (
                <>
                  <TouchableOpacity style={styles.modalBtnOk} onPress={handleIrParaPendentes}>
                    <Text style={styles.modalBtnOkText}>Ir para Pendentes</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.modalBtnOk} onPress={handleGerarRotaDaSessao}>
                    <Text style={styles.modalBtnOkText}>Gerar rota</Text>
                  </TouchableOpacity>
                  {faltamEnderecoNaSessao > 0 ? (
                    <TouchableOpacity style={styles.modalBtnCancel} onPress={handlePrepararRota}>
                      <Text style={styles.modalBtnCancelText}>Preparar rota</Text>
                    </TouchableOpacity>
                  ) : null}
                </>
              ) : (
                <>
                  <TouchableOpacity style={styles.modalBtnOk} onPress={handlePrepararRota}>
                    <Text style={styles.modalBtnOkText}>Preparar Rota</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.modalBtnCancel} onPress={handleIrParaPendentes}>
                    <Text style={styles.modalBtnCancelText}>Ir para Pendentes</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}
