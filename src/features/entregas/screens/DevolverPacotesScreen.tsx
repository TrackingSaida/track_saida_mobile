import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  Modal,
  Image,
  ScrollView,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { CameraView, useCameraPermissions } from "expo-camera";
import type { BarcodeScanningResult } from "expo-camera";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import { useThemeColors } from "../../../theme/colors";
import type { ThemeColors } from "../../../theme/colors";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import EntregaCodigoHeader from "../components/EntregaCodigoHeader";
import { useScannerTorch } from "../hooks/useScannerTorch";
import ScannerTorchButton from "../components/ScannerTorchButton";
import { buscarPacoteDevolucao, type DevolucaoBuscaItem } from "../api";
import { parseCodigoQrRaw } from "../../operacao/parseCodigoQr";
import { listarBasesAtivas, type BaseItem } from "../../operacao/basesApi";
import { takeDeliveryPhoto } from "../../../services/deliveryPhotoService";
import {
  clearDevolucaoPhotoDraft,
  loadDevolucaoPhotoDraft,
  saveDevolucaoPhotoDraft,
} from "../../../services/deliveryPhotoDraft";
import { usePhotoCaptureStore } from "../../../store/photoCaptureStore";
import {
  enqueueDevolucaoCompletion,
  OutboxKindConflictError,
} from "../../../services/outbox/deliveryOutboxService";
import { processOutboxQueue } from "../../../services/outbox/syncEngine";
import { alertDevolucaoFeita } from "../utils/deliveryAlerts";
import { formatApiError } from "../../../utils/formatApiError";

type Props = {
  navigation: { goBack: () => void };
};

const MAX_FOTOS = 3;

type DevolucaoLoteItem = {
  item: DevolucaoBuscaItem;
  photoUris: string[];
};

function isPacoteEntregue(item: Pick<DevolucaoBuscaItem, "status" | "status_label">): boolean {
  const statusNorm = String(item.status || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "_");
  return (
    statusNorm === "ENTREGUE" ||
    String(item.status_label || "")
      .trim()
      .toLowerCase() === "entregue"
  );
}

function baseOf(item: Pick<DevolucaoBuscaItem, "base">): string {
  return String(item.base || "").trim();
}

function statusBadgeColors(
  label: string,
  colors: ThemeColors
): { bg: string; fg: string } {
  const s = String(label || "")
    .trim()
    .toLowerCase();
  if (s.includes("entregue")) return { bg: colors.success, fg: "#fff" };
  if (s.includes("cancelado")) return { bg: colors.danger, fg: "#fff" };
  if (s.includes("ausente") || s.includes("ocorrência") || s.includes("ocorrencia")) {
    return { bg: colors.warning, fg: "#333" };
  }
  if (s.includes("aguardando") || s.includes("confirma")) {
    return { bg: colors.warning + "33", fg: "#8a6d00" };
  }
  if (s.includes("rota") || s.includes("saiu")) return { bg: colors.primary, fg: "#fff" };
  return { bg: colors.primarySoft, fg: colors.primary };
}

export default function DevolverPacotesScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const scanLockedRef = useRef(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [searchQuery, setSearchQuery] = useState("");
  const [scannerVisible, setScannerVisible] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [lote, setLote] = useState<DevolucaoLoteItem[]>([]);
  const [recebidoPor, setRecebidoPor] = useState("");
  const [bases, setBases] = useState<BaseItem[]>([]);
  const [basesLoading, setBasesLoading] = useState(false);
  const [baseEscolhida, setBaseEscolhida] = useState<string | null>(null);
  const [basePickerVisible, setBasePickerVisible] = useState(false);
  const [baseSearchQuery, setBaseSearchQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [takingPhotoForId, setTakingPhotoForId] = useState<number | null>(null);
  const photoCaptureActive = usePhotoCaptureStore((s) => s.hardwareBusy);
  const torch = useScannerTorch(scannerVisible && !!cameraPermission?.granted && !photoCaptureActive);

  const algumaComBase = lote.some((e) => Boolean(baseOf(e.item)));
  const precisaEscolherBase = lote.length > 0 && !algumaComBase;
  const baseLote =
    lote.map((e) => baseOf(e.item)).find(Boolean) || (baseEscolhida || "").trim() || null;
  const baseDestino = baseLote;

  const basesFiltradas = useMemo(() => {
    const q = baseSearchQuery.trim().toLowerCase();
    const sorted = [...bases].sort((a, b) =>
      String(a.base || "").localeCompare(String(b.base || ""), "pt-BR", { sensitivity: "base" })
    );
    if (!q) return sorted;
    return sorted.filter((b) => String(b.base || "").toLowerCase().includes(q));
  }, [bases, baseSearchQuery]);

  const fecharBasePicker = useCallback(() => {
    setBasePickerVisible(false);
    setBaseSearchQuery("");
  }, []);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        hint: {
          color: colors.textSecondary,
          fontSize: 14,
          lineHeight: 20,
          paddingHorizontal: 16,
          marginBottom: 12,
        },
        searchRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 16,
          paddingBottom: 12,
        },
        searchInput: {
          flex: 1,
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          color: colors.text,
        },
        searchIconBtn: {
          minWidth: 110,
          minHeight: 42,
          borderRadius: 10,
          backgroundColor: colors.primary,
          paddingHorizontal: 12,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        searchIconBtnText: {
          color: colors.primaryContrast,
          fontSize: 14,
          fontWeight: "700",
        },
        content: { paddingHorizontal: 16, paddingBottom: 32 },
        emptyText: { color: colors.textSecondary, textAlign: "center", marginTop: 24 },
        sectionTitle: {
          fontSize: 13,
          fontWeight: "700",
          color: colors.textSecondary,
          marginBottom: 8,
          letterSpacing: 0.2,
        },
        card: {
          backgroundColor: colors.backgroundCard,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: colors.border,
          padding: 14,
          marginBottom: 12,
        },
        cardTitle: {
          fontSize: 13,
          fontWeight: "600",
          color: colors.textSecondary,
          marginBottom: 8,
        },
        cardHeaderRow: {
          flexDirection: "row",
          alignItems: "flex-start",
          justifyContent: "space-between",
          gap: 8,
        },
        cardHeaderMain: { flex: 1, minWidth: 0 },
        removeBtn: {
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.chipBackground,
        },
        cliente: { marginTop: 8, color: colors.text, fontSize: 14, fontWeight: "700" },
        endereco: { marginTop: 4, color: colors.textSecondary, fontSize: 13, lineHeight: 18 },
        metaRow: {
          marginTop: 10,
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          alignItems: "center",
        },
        metaPill: {
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 8,
          backgroundColor: colors.chipBackground,
        },
        metaPillText: { fontSize: 12, fontWeight: "700", color: colors.textSecondary },
        metaPillStrong: { color: colors.text },
        label: {
          fontSize: 13,
          fontWeight: "700",
          color: colors.textSecondary,
          marginBottom: 6,
        },
        input: {
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          color: colors.text,
          marginBottom: 12,
        },
        selectBtn: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 12,
          minHeight: 46,
        },
        selectText: { fontSize: 15, fontWeight: "600", color: colors.text, flex: 1, marginRight: 8 },
        selectPlaceholder: { color: colors.textSecondary, fontWeight: "500" },
        pickerOverlay: {
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.45)",
          justifyContent: "flex-end",
        },
        pickerSheet: {
          backgroundColor: colors.backgroundCard,
          borderTopLeftRadius: 16,
          borderTopRightRadius: 16,
          padding: 20,
          paddingBottom: 28,
          maxHeight: "75%",
        },
        pickerTitle: { fontSize: 18, fontWeight: "800", color: colors.text, marginBottom: 12 },
        pickerSearch: {
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          color: colors.text,
          marginBottom: 12,
        },
        pickerItem: {
          paddingVertical: 14,
          paddingHorizontal: 4,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.separator,
        },
        pickerItemActive: { backgroundColor: colors.primarySoft, borderRadius: 8 },
        pickerItemText: { fontSize: 15, fontWeight: "600", color: colors.text },
        pickerClose: { marginTop: 12, alignItems: "center", paddingVertical: 12 },
        pickerCloseText: { fontSize: 15, fontWeight: "700", color: colors.primary },
        photoRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10, marginBottom: 8 },
        photoPreview: {
          width: 84,
          height: 84,
          borderRadius: 10,
          backgroundColor: colors.chipBackground,
        },
        photoRemove: {
          position: "absolute",
          top: 4,
          right: 4,
          width: 24,
          height: 24,
          borderRadius: 12,
          backgroundColor: "rgba(0,0,0,0.55)",
          alignItems: "center",
          justifyContent: "center",
        },
        photoHint: { marginTop: 6, fontSize: 12, color: colors.danger, fontWeight: "600" },
        secondaryBtn: {
          minHeight: 44,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
          marginTop: 4,
        },
        secondaryBtnText: { color: colors.primary, fontWeight: "700", fontSize: 14 },
        primaryBtn: {
          minHeight: 48,
          borderRadius: 10,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
          marginTop: 4,
        },
        primaryBtnDisabled: { opacity: 0.45 },
        primaryBtnText: { color: colors.primaryContrast, fontWeight: "800", fontSize: 16 },
        clearAllBtn: {
          alignSelf: "flex-start",
          marginBottom: 8,
          paddingVertical: 6,
          paddingHorizontal: 2,
        },
        clearAllText: { color: colors.textSecondary, fontSize: 13, fontWeight: "600" },
        scannerHeader: {
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          zIndex: 2,
          paddingHorizontal: 16,
          backgroundColor: "rgba(0,0,0,0.35)",
        },
        scannerClose: { color: "#fff", fontSize: 16, fontWeight: "700", marginBottom: 6 },
        scannerTitle: { color: "#fff", fontSize: 16, fontWeight: "700" },
        scannerSubtitle: { color: "#d5e6ff", fontSize: 13, marginTop: 2, marginBottom: 10 },
        scannerFooter: {
          position: "absolute",
          left: 16,
          right: 16,
          zIndex: 2,
          borderRadius: 10,
          padding: 12,
          backgroundColor: "rgba(0,0,0,0.45)",
        },
        scannerFooterText: { color: "#fff", fontSize: 13, textAlign: "center" },
      }),
    [colors]
  );

  const carregarBases = useCallback(async () => {
    setBasesLoading(true);
    try {
      const list = await listarBasesAtivas();
      setBases(list);
    } catch {
      setBases([]);
    } finally {
      setBasesLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void carregarBases();
    }, [carregarBases])
  );

  const persistDraft = useCallback(
    (nextLote: DevolucaoLoteItem[], nextRecebido: string, nextBase: string | null) => {
      void saveDevolucaoPhotoDraft({
        items: nextLote.map((e) => ({
          idSaida: e.item.id_saida,
          codigo: e.item.codigo ?? undefined,
          photoUris: e.photoUris,
        })),
        idSaida: nextLote[0]?.item.id_saida ?? null,
        codigo: nextLote[0]?.item.codigo ?? undefined,
        photoUris: nextLote[0]?.photoUris ?? [],
        recebidoPor: nextRecebido,
        baseColetada: nextBase,
      });
    },
    []
  );

  const draftHydratedRef = useRef(false);
  useEffect(() => {
    if (draftHydratedRef.current) return;
    draftHydratedRef.current = true;
    let cancelled = false;
    void (async () => {
      const draft = await loadDevolucaoPhotoDraft();
      if (cancelled || !draft) return;
      if (draft.recebidoPor) setRecebidoPor(draft.recebidoPor);
      if (draft.baseColetada) setBaseEscolhida(draft.baseColetada);
      const draftItems = [
        ...(Array.isArray(draft.items) ? draft.items : []),
      ];
      if (!draftItems.length && draft.idSaida && draft.codigo) {
        draftItems.push({
          idSaida: draft.idSaida,
          codigo: draft.codigo,
          photoUris: draft.photoUris ?? [],
        });
      }
      if (!draftItems.length) return;
      const restored: DevolucaoLoteItem[] = [];
      for (const di of draftItems) {
        try {
          const codigo = String(di.codigo || "").trim();
          if (!codigo) continue;
          const found = await buscarPacoteDevolucao(codigo);
          if (cancelled) return;
          restored.push({ item: found, photoUris: di.photoUris || [] });
        } catch {
          /* rascunho parcial */
        }
      }
      if (!cancelled && restored.length) setLote(restored);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (lote.length === 0 && !recebidoPor && !baseEscolhida) return;
    persistDraft(lote, recebidoPor, baseEscolhida);
  }, [lote, recebidoPor, baseEscolhida, persistDraft]);

  const limparLote = useCallback(() => {
    setLote([]);
    setBaseEscolhida(null);
    fecharBasePicker();
    void clearDevolucaoPhotoDraft();
  }, [fecharBasePicker]);

  const removerPacote = useCallback((idSaida: number) => {
    setLote((prev) => {
      const next = prev.filter((e) => e.item.id_saida !== idSaida);
      if (next.length === 0) setBaseEscolhida(null);
      return next;
    });
  }, []);

  const podeAdicionar = useCallback(
    (found: DevolucaoBuscaItem): { ok: true } | { ok: false; message: string } => {
      if (lote.some((e) => e.item.id_saida === found.id_saida)) {
        return { ok: false, message: "Este pacote já está na lista de devolução." };
      }
      if (lote.length === 0) return { ok: true };

      const foundBase = baseOf(found);
      const loteBases = [
        ...new Set(lote.map((e) => baseOf(e.item)).filter(Boolean)),
      ];
      const escolhida = (baseEscolhida || "").trim();

      if (loteBases.length === 0) {
        if (foundBase && escolhida && foundBase !== escolhida) {
          return {
            ok: false,
            message: `Só é possível devolver pacotes da mesma base (${escolhida}).`,
          };
        }
        return { ok: true };
      }

      const baseUnica = loteBases[0];
      if (foundBase && foundBase !== baseUnica) {
        return {
          ok: false,
          message: `Só é possível devolver pacotes da mesma base (${baseUnica}).`,
        };
      }
      return { ok: true };
    },
    [lote, baseEscolhida]
  );

  const resolverCodigo = useCallback(
    async (raw: string) => {
      const parsed = parseCodigoQrRaw(raw);
      const codigo = String(parsed.codigo || raw || "").trim();
      if (!codigo) {
        Alert.alert("Código", "Informe ou escaneie um código válido.");
        return;
      }
      setResolving(true);
      try {
        const found = await buscarPacoteDevolucao(codigo);
        const check = podeAdicionar(found);
        if (!check.ok) {
          Alert.alert("Pacote", check.message);
          return;
        }
        setLote((prev) => [...prev, { item: found, photoUris: [] }]);
        setSearchQuery("");
        if (!baseOf(found) && !algumaComBase && bases.length === 0) {
          void carregarBases();
        }
        if (isPacoteEntregue(found)) {
          Alert.alert(
            "Pacote já entregue",
            "Ao devolver, o pedido será cancelado e a devolução será registrada na base coletada."
          );
        }
      } catch (e) {
        Alert.alert(
          "Não encontrado",
          formatApiError(e, "Pacote não encontrado nesta base.")
        );
      } finally {
        setResolving(false);
      }
    },
    [podeAdicionar, algumaComBase, bases.length, carregarBases]
  );

  const handleBarcodeScanned = useCallback(
    (event: BarcodeScanningResult) => {
      if (scanLockedRef.current) return;
      const data = String(event.data ?? "").trim();
      if (!data) return;
      scanLockedRef.current = true;
      setScannerVisible(false);
      void resolverCodigo(data);
      setTimeout(() => {
        scanLockedRef.current = false;
      }, 500);
    },
    [resolverCodigo]
  );

  const openScanner = useCallback(async () => {
    if (!cameraPermission?.granted) {
      const res = await requestCameraPermission();
      if (!res.granted) {
        Alert.alert("Permissão", "Permita acesso à câmera para escanear.");
        return;
      }
    }
    scanLockedRef.current = false;
    setScannerVisible(true);
  }, [cameraPermission?.granted, requestCameraPermission]);

  const tirarFoto = useCallback(
    async (idSaida: number) => {
      const entry = lote.find((e) => e.item.id_saida === idSaida);
      if (!entry || takingPhotoForId != null || entry.photoUris.length >= MAX_FOTOS) return;
      setScannerVisible(false);
      setTakingPhotoForId(idSaida);
      try {
        persistDraft(lote, recebidoPor, baseEscolhida);
        const result = await takeDeliveryPhoto({
          kind: "devolucao",
          idSaida,
        });
        if (!result.ok) {
          if (result.reason !== "cancel") {
            Alert.alert("Foto", result.message || "Não foi possível tirar a foto.");
          }
          return;
        }
        setLote((prev) =>
          prev.map((e) =>
            e.item.id_saida === idSaida
              ? { ...e, photoUris: [...e.photoUris, result.photo.uri].slice(0, MAX_FOTOS) }
              : e
          )
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : "Não foi possível tirar a foto.";
        Alert.alert("Foto", msg);
      } finally {
        setTakingPhotoForId(null);
      }
    },
    [lote, takingPhotoForId, recebidoPor, baseEscolhida, persistDraft]
  );

  const confirmarDevolucao = useCallback(async () => {
    if (lote.length === 0 || submitting) return;
    const nome = recebidoPor.trim();
    if (!nome) {
      Alert.alert("Quem recebeu", "Informe o nome de quem recebeu a devolução.");
      return;
    }
    const semFoto = lote.filter((e) => e.photoUris.length === 0);
    if (semFoto.length > 0) {
      const cod =
        (semFoto[0].item.codigo_exibicao || semFoto[0].item.codigo || "pacote").trim() ||
        "pacote";
      Alert.alert(
        "Comprovante",
        semFoto.length === 1
          ? `Tire ao menos uma foto do comprovante de ${cod}.`
          : `${semFoto.length} pacotes ainda estão sem comprovante. Tire ao menos uma foto em cada um.`
      );
      return;
    }
    if (precisaEscolherBase && !baseEscolhida) {
      Alert.alert("Base", "Selecione a base cadastrada que recebeu a devolução.");
      return;
    }
    if (precisaEscolherBase && bases.length === 0) {
      Alert.alert("Base", "Não há base ativa cadastrada para receber a devolução.");
      return;
    }

    const entregues = lote.filter((e) => isPacoteEntregue(e.item));
    if (entregues.length > 0) {
      const confirmed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          entregues.length === 1 ? "Pacote já entregue" : "Pacotes já entregues",
          entregues.length === 1
            ? "Há 1 pacote como Entregue. A devolução cancela o pedido e registra a devolução à base coletada. Deseja continuar?"
            : `Há ${entregues.length} pacotes como Entregue. A devolução cancela esses pedidos e registra a devolução à base coletada. Deseja continuar?`,
          [
            { text: "Cancelar", style: "cancel", onPress: () => resolve(false) },
            { text: "Confirmar devolução", style: "destructive", onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) }
        );
      });
      if (!confirmed) return;
    }

    setSubmitting(true);
    try {
      let queued = false;
      for (const entry of lote) {
        const result = await enqueueDevolucaoCompletion({
          idSaidas: [entry.item.id_saida],
          photoUris: entry.photoUris,
          recebidoPor: nome,
          baseColetada: !baseOf(entry.item) ? baseEscolhida || baseDestino || undefined : undefined,
          deferProcess: true,
        });
        queued = queued || result.queued;
      }
      // Um sync após o lote inteiro (evita kick perdido enquanto processing=true).
      void processOutboxQueue();
      const destino = baseDestino || "base";
      const label =
        lote.length === 1
          ? lote[0].item.codigo_exibicao || lote[0].item.codigo
          : `${lote.length} pacotes`;
      limparLote();
      setRecebidoPor("");
      await clearDevolucaoPhotoDraft();
      alertDevolucaoFeita(label, destino, undefined, queued);
    } catch (e) {
      if (e instanceof OutboxKindConflictError) {
        Alert.alert("Envio pendente", e.message);
      } else {
        const msg =
          e instanceof Error ? e.message : "Não foi possível registrar a devolução.";
        Alert.alert("Erro", msg);
      }
    } finally {
      setSubmitting(false);
    }
  }, [
    lote,
    submitting,
    recebidoPor,
    precisaEscolherBase,
    baseEscolhida,
    bases.length,
    baseDestino,
    limparLote,
  ]);

  const canConfirm =
    lote.length > 0 &&
    recebidoPor.trim().length > 0 &&
    lote.every((e) => e.photoUris.length > 0) &&
    (!precisaEscolherBase || Boolean(baseEscolhida)) &&
    !submitting;

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Devolver pacotes"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
      />

      <Text style={styles.hint}>
        Adicione um ou mais pacotes da mesma base. O recebedor pode ser o mesmo para todos; cada
        pacote precisa do próprio comprovante (até {MAX_FOTOS} fotos).
      </Text>

      <View style={styles.searchRow}>
        <TextInput
          style={styles.searchInput}
          placeholder="Código do pacote"
          placeholderTextColor={colors.placeholder}
          value={searchQuery}
          onChangeText={setSearchQuery}
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="search"
          onSubmitEditing={() => {
            if (searchQuery.trim()) void resolverCodigo(searchQuery);
          }}
        />
        <TouchableOpacity
          style={styles.searchIconBtn}
          onPress={() => {
            if (searchQuery.trim()) void resolverCodigo(searchQuery);
            else void openScanner();
          }}
          disabled={resolving}
        >
          {resolving ? (
            <ActivityIndicator color={colors.primaryContrast} />
          ) : (
            <>
              <Ionicons name="scan-outline" size={22} color={colors.primaryContrast} />
              <Text style={styles.searchIconBtnText}>Escanear</Text>
            </>
          )}
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {lote.length === 0 ? (
          <Text style={styles.emptyText}>
            Digite o código ou toque em Escanear para adicionar pacotes à devolução.
          </Text>
        ) : (
          <>
            <Text style={styles.sectionTitle}>
              {lote.length === 1 ? "1 pacote" : `${lote.length} pacotes`}
              {baseDestino ? ` · base ${baseDestino}` : ""}
            </Text>
            <TouchableOpacity style={styles.clearAllBtn} onPress={limparLote}>
              <Text style={styles.clearAllText}>Limpar lista</Text>
            </TouchableOpacity>

            {lote.map((entry) => {
              const badge = statusBadgeColors(entry.item.status_label, colors);
              const codigo =
                (entry.item.codigo_exibicao || entry.item.codigo || "").trim() ||
                entry.item.codigo ||
                "";
              const taking = takingPhotoForId === entry.item.id_saida;
              return (
                <View key={entry.item.id_saida} style={styles.card}>
                  <View style={styles.cardHeaderRow}>
                    <View style={styles.cardHeaderMain}>
                      <EntregaCodigoHeader
                        codigo={codigo}
                        servico={entry.item.servico}
                        exibicao={entry.item.status_label}
                        largeLogo
                        statusBadgeBg={badge.bg}
                        statusBadgeFg={badge.fg}
                      />
                    </View>
                    <TouchableOpacity
                      style={styles.removeBtn}
                      onPress={() => removerPacote(entry.item.id_saida)}
                      accessibilityRole="button"
                      accessibilityLabel="Remover pacote"
                    >
                      <Ionicons name="close" size={18} color={colors.textSecondary} />
                    </TouchableOpacity>
                  </View>

                  {entry.item.cliente ? (
                    <Text style={styles.cliente}>{entry.item.cliente}</Text>
                  ) : null}
                  {entry.item.endereco_formatado || entry.item.endereco ? (
                    <Text style={styles.endereco}>
                      {entry.item.endereco_formatado || entry.item.endereco}
                    </Text>
                  ) : null}

                  <View style={styles.metaRow}>
                    {entry.item.base ? (
                      <View style={styles.metaPill}>
                        <Text style={[styles.metaPillText, styles.metaPillStrong]}>
                          Base {entry.item.base}
                        </Text>
                      </View>
                    ) : (
                      <View style={styles.metaPill}>
                        <Text style={styles.metaPillText}>Sem base no pacote</Text>
                      </View>
                    )}
                    {entry.item.ja_cancelado ? (
                      <View style={styles.metaPill}>
                        <Text style={styles.metaPillText}>Já cancelado</Text>
                      </View>
                    ) : null}
                    <View style={styles.metaPill}>
                      <Text style={styles.metaPillText}>
                        {entry.photoUris.length}/{MAX_FOTOS} fotos
                      </Text>
                    </View>
                  </View>

                  {entry.photoUris.length > 0 ? (
                    <View style={styles.photoRow}>
                      {entry.photoUris.map((uri) => (
                        <View key={uri}>
                          <Image source={{ uri }} style={styles.photoPreview} resizeMode="cover" />
                          <TouchableOpacity
                            style={styles.photoRemove}
                            onPress={() =>
                              setLote((prev) =>
                                prev.map((e) =>
                                  e.item.id_saida === entry.item.id_saida
                                    ? {
                                        ...e,
                                        photoUris: e.photoUris.filter((u) => u !== uri),
                                      }
                                    : e
                                )
                              )
                            }
                          >
                            <Ionicons name="close" size={14} color="#fff" />
                          </TouchableOpacity>
                        </View>
                      ))}
                    </View>
                  ) : (
                    <Text style={styles.photoHint}>Comprovante obrigatório neste pacote</Text>
                  )}

                  <TouchableOpacity
                    style={styles.secondaryBtn}
                    onPress={() => void tirarFoto(entry.item.id_saida)}
                    disabled={taking || entry.photoUris.length >= MAX_FOTOS || takingPhotoForId != null}
                  >
                    {taking ? (
                      <ActivityIndicator color={colors.primary} />
                    ) : (
                      <>
                        <Ionicons name="camera-outline" size={20} color={colors.primary} />
                        <Text style={styles.secondaryBtnText}>
                          {entry.photoUris.length === 0
                            ? "Tirar foto"
                            : entry.photoUris.length >= MAX_FOTOS
                              ? `Limite de ${MAX_FOTOS} fotos`
                              : `Adicionar foto (${entry.photoUris.length}/${MAX_FOTOS})`}
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              );
            })}

            {precisaEscolherBase ? (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>Para qual base devolver?</Text>
                {basesLoading ? (
                  <ActivityIndicator color={colors.primary} />
                ) : bases.length === 0 ? (
                  <Text style={styles.emptyText}>
                    Não há base ativa cadastrada. Cadastre uma base antes de concluir.
                  </Text>
                ) : (
                  <TouchableOpacity
                    style={styles.selectBtn}
                    onPress={() => setBasePickerVisible(true)}
                    accessibilityRole="button"
                    accessibilityLabel={
                      baseEscolhida ? `Base selecionada: ${baseEscolhida}` : "Selecionar base"
                    }
                  >
                    <Text
                      style={[styles.selectText, !baseEscolhida && styles.selectPlaceholder]}
                      numberOfLines={1}
                    >
                      {baseEscolhida || "Selecionar base"}
                    </Text>
                    <Ionicons name="chevron-down" size={18} color={colors.textSecondary} />
                  </TouchableOpacity>
                )}
              </View>
            ) : null}

            <Text style={styles.label}>Quem recebeu</Text>
            <TextInput
              style={styles.input}
              placeholder="Nome de quem recebeu (vale para todos)"
              placeholderTextColor={colors.placeholder}
              value={recebidoPor}
              onChangeText={setRecebidoPor}
              autoCapitalize="words"
            />

            <TouchableOpacity
              style={[styles.primaryBtn, !canConfirm && styles.primaryBtnDisabled]}
              onPress={() => void confirmarDevolucao()}
              disabled={!canConfirm}
            >
              {submitting ? (
                <ActivityIndicator color={colors.primaryContrast} />
              ) : (
                <Text style={styles.primaryBtnText}>
                  {baseDestino
                    ? lote.length === 1
                      ? `Confirmar devolução à ${baseDestino}`
                      : `Confirmar ${lote.length} devoluções à ${baseDestino}`
                    : lote.length === 1
                      ? "Confirmar devolução"
                      : `Confirmar ${lote.length} devoluções`}
                </Text>
              )}
            </TouchableOpacity>
          </>
        )}
      </ScrollView>

      <Modal
        visible={basePickerVisible}
        transparent
        animationType="slide"
        onRequestClose={fecharBasePicker}
      >
        <Pressable style={styles.pickerOverlay} onPress={fecharBasePicker}>
          <Pressable
            style={[styles.pickerSheet, { paddingBottom: Math.max(20, insets.bottom + 12) }]}
            onPress={(e) => e.stopPropagation()}
          >
            <Text style={styles.pickerTitle}>Escolher base</Text>
            <TextInput
              style={styles.pickerSearch}
              placeholder="Buscar base"
              placeholderTextColor={colors.placeholder}
              value={baseSearchQuery}
              onChangeText={setBaseSearchQuery}
              autoCorrect={false}
              autoCapitalize="characters"
            />
            <ScrollView keyboardShouldPersistTaps="handled">
              {basesFiltradas.length === 0 ? (
                <Text style={[styles.selectPlaceholder, { paddingVertical: 16 }]}>
                  Nenhuma base encontrada.
                </Text>
              ) : (
                basesFiltradas.map((b) => {
                  const ativa = baseEscolhida === b.base;
                  return (
                    <TouchableOpacity
                      key={b.id_base}
                      style={[styles.pickerItem, ativa && styles.pickerItemActive]}
                      onPress={() => {
                        setBaseEscolhida(b.base);
                        fecharBasePicker();
                      }}
                    >
                      <Text style={styles.pickerItemText}>{b.base}</Text>
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
            <TouchableOpacity style={styles.pickerClose} onPress={fecharBasePicker}>
              <Text style={styles.pickerCloseText}>Cancelar</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal
        visible={scannerVisible}
        transparent={false}
        animationType="slide"
        onRequestClose={() => setScannerVisible(false)}
      >
        <View style={{ flex: 1, backgroundColor: "#000" }}>
          <View
            style={[
              styles.scannerHeader,
              { paddingTop: Math.max(14, insets.top), paddingBottom: 10 },
            ]}
          >
            <TouchableOpacity onPress={() => setScannerVisible(false)}>
              <Text style={styles.scannerClose}>← Fechar</Text>
            </TouchableOpacity>
            <Text style={styles.scannerTitle}>Escanear pedido</Text>
            <Text style={styles.scannerSubtitle}>Aponte para o QR Code da etiqueta</Text>
          </View>
          {photoCaptureActive ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: "#000" }]} />
          ) : (
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              enableTorch={torch.enableTorch}
              onCameraReady={torch.onCameraReady}
              onBarcodeScanned={scanLockedRef.current ? undefined : handleBarcodeScanned}
            />
          )}
          <ScannerTorchButton
            mode={torch.mode}
            onPress={torch.cycleMode}
            style={{ top: insets.top + 72, right: 16 }}
          />
          <View style={[styles.scannerFooter, { bottom: Math.max(14, insets.bottom) }]}>
            <Text style={styles.scannerFooterText}>
              Pacotes da mesma base podem ser devolvidos juntos
            </Text>
          </View>
        </View>
      </Modal>
    </View>
  );
}
