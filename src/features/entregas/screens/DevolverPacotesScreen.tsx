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
import { alertDevolucaoFeita } from "../utils/deliveryAlerts";
import { formatApiError } from "../../../utils/formatApiError";

type Props = {
  navigation: { goBack: () => void };
};

const MAX_FOTOS = 3;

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

export default function DevolverPacotesScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const scanLockedRef = useRef(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [searchQuery, setSearchQuery] = useState("");
  const [scannerVisible, setScannerVisible] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [selected, setSelected] = useState<DevolucaoBuscaItem | null>(null);
  const [recebidoPor, setRecebidoPor] = useState("");
  const [photoUris, setPhotoUris] = useState<string[]>([]);
  const [bases, setBases] = useState<BaseItem[]>([]);
  const [basesLoading, setBasesLoading] = useState(false);
  const [baseEscolhida, setBaseEscolhida] = useState<string | null>(null);
  const [basePickerVisible, setBasePickerVisible] = useState(false);
  const [baseSearchQuery, setBaseSearchQuery] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [takingPhoto, setTakingPhoto] = useState(false);
  const photoCaptureActive = usePhotoCaptureStore((s) => s.hardwareBusy);
  const torch = useScannerTorch(scannerVisible && !!cameraPermission?.granted && !photoCaptureActive);

  const precisaEscolherBase = Boolean(selected && !(selected.base || "").trim());
  const baseDestino = (selected?.base || "").trim() || (baseEscolhida || "").trim() || null;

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
        centered: { justifyContent: "center", alignItems: "center", padding: 24 },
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
        cliente: { marginTop: 8, color: colors.text, fontSize: 14, fontWeight: "600" },
        endereco: { marginTop: 4, color: colors.textSecondary, fontSize: 13, lineHeight: 18 },
        meta: { marginTop: 6, color: colors.textSecondary, fontSize: 13 },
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
        photoRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
        photoPreview: {
          width: 96,
          height: 96,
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
        secondaryBtn: {
          minHeight: 46,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
          marginBottom: 10,
        },
        secondaryBtnText: { color: colors.primary, fontWeight: "700", fontSize: 15 },
        primaryBtn: {
          minHeight: 48,
          borderRadius: 10,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
        },
        primaryBtnDisabled: { opacity: 0.45 },
        primaryBtnText: { color: colors.primaryContrast, fontWeight: "800", fontSize: 16 },
        clearBtn: {
          alignSelf: "flex-start",
          marginTop: 8,
          paddingVertical: 6,
          paddingHorizontal: 2,
        },
        clearBtnText: { color: colors.textSecondary, fontSize: 13, fontWeight: "600" },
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
      const uris = draft.photoUris?.length
        ? draft.photoUris
        : draft.photoUri
          ? [draft.photoUri]
          : [];
      if (uris.length) setPhotoUris(uris);
      if (draft.codigo) {
        try {
          const found = await buscarPacoteDevolucao(draft.codigo);
          if (!cancelled) setSelected(found);
        } catch {
          /* rascunho sem pacote válido — usuário busca de novo */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selected && photoUris.length === 0 && !recebidoPor && !baseEscolhida) return;
    void saveDevolucaoPhotoDraft({
      idSaida: selected?.id_saida ?? null,
      codigo: selected?.codigo ?? undefined,
      photoUris,
      recebidoPor,
      baseColetada: baseEscolhida,
    });
  }, [selected, photoUris, recebidoPor, baseEscolhida]);

  const limparSelecao = useCallback(() => {
    setSelected(null);
    setPhotoUris([]);
    setBaseEscolhida(null);
    fecharBasePicker();
  }, [fecharBasePicker]);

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
        setSelected(found);
        setSearchQuery("");
        setPhotoUris([]);
        setBaseEscolhida(null);
        if (!(found.base || "").trim() && bases.length === 0) {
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
    [bases.length, carregarBases]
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

  const tirarFoto = useCallback(async () => {
    if (takingPhoto || photoUris.length >= MAX_FOTOS) return;
    setScannerVisible(false);
    setTakingPhoto(true);
    try {
      await saveDevolucaoPhotoDraft({
        idSaida: selected?.id_saida ?? null,
        codigo: selected?.codigo ?? undefined,
        photoUris,
        recebidoPor,
        baseColetada: baseEscolhida,
      });
      const result = await takeDeliveryPhoto({
        kind: "devolucao",
        idSaida: selected?.id_saida ?? null,
      });
      if (!result.ok) {
        if (result.reason !== "cancel") {
          Alert.alert("Foto", result.message || "Não foi possível tirar a foto.");
        }
        return;
      }
      setPhotoUris((prev) => [...prev, result.photo.uri].slice(0, MAX_FOTOS));
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Não foi possível tirar a foto.";
      Alert.alert("Foto", msg);
    } finally {
      setTakingPhoto(false);
    }
  }, [takingPhoto, photoUris, selected, recebidoPor, baseEscolhida]);

  const confirmarDevolucao = useCallback(async () => {
    if (!selected || submitting) return;
    const nome = recebidoPor.trim();
    if (!nome) {
      Alert.alert("Quem recebeu", "Informe o nome de quem recebeu a devolução.");
      return;
    }
    if (photoUris.length === 0) {
      Alert.alert("Comprovante", "Tire ao menos uma foto do comprovante.");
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

    if (isPacoteEntregue(selected)) {
      const confirmed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          "Pacote já entregue",
          "Este pacote está como Entregue. A devolução cancela o pedido e registra a devolução à base coletada. Deseja continuar?",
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
      const result = await enqueueDevolucaoCompletion({
        idSaidas: [selected.id_saida],
        photoUris,
        recebidoPor: nome,
        baseColetada: precisaEscolherBase ? baseEscolhida || undefined : undefined,
      });
      const codigo = selected.codigo;
      const destino = baseDestino || "base";
      limparSelecao();
      setRecebidoPor("");
      await clearDevolucaoPhotoDraft();
      alertDevolucaoFeita(codigo, destino, undefined, result.queued);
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
    selected,
    submitting,
    recebidoPor,
    photoUris,
    precisaEscolherBase,
    baseEscolhida,
    bases.length,
    baseDestino,
    limparSelecao,
  ]);

  const canConfirm =
    Boolean(selected) &&
    recebidoPor.trim().length > 0 &&
    photoUris.length > 0 &&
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
        Busque ou escaneie qualquer pacote desta operação para devolver à base coletada. Informe quem
        recebeu e anexe até {MAX_FOTOS} comprovantes.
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
        {!selected ? (
          <Text style={styles.emptyText}>
            Digite o código ou toque em Escanear para localizar o pacote nesta operação.
          </Text>
        ) : (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Pacote selecionado</Text>
              <EntregaCodigoHeader
                codigo={(selected.codigo_exibicao || selected.codigo || "").trim() || selected.codigo || ""}
                servico={selected.servico}
              />
              {selected.cliente ? <Text style={styles.cliente}>{selected.cliente}</Text> : null}
              {selected.endereco_formatado || selected.endereco ? (
                <Text style={styles.endereco}>
                  {selected.endereco_formatado || selected.endereco}
                </Text>
              ) : null}
              <Text style={styles.meta}>
                Situação: {selected.status_label}
                {selected.ja_cancelado ? " · já cancelado" : ""}
              </Text>
              {selected.base ? (
                <Text style={styles.meta}>Base coletada: {selected.base}</Text>
              ) : null}
              <TouchableOpacity style={styles.clearBtn} onPress={limparSelecao}>
                <Text style={styles.clearBtnText}>Trocar pacote</Text>
              </TouchableOpacity>
            </View>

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
              placeholder="Nome de quem recebeu"
              placeholderTextColor={colors.placeholder}
              value={recebidoPor}
              onChangeText={setRecebidoPor}
              autoCapitalize="words"
            />

            {photoUris.length > 0 ? (
              <View style={styles.photoRow}>
                {photoUris.map((uri) => (
                  <View key={uri}>
                    <Image source={{ uri }} style={styles.photoPreview} resizeMode="cover" />
                    <TouchableOpacity
                      style={styles.photoRemove}
                      onPress={() => setPhotoUris((prev) => prev.filter((u) => u !== uri))}
                    >
                      <Ionicons name="close" size={14} color="#fff" />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : null}

            <TouchableOpacity
              style={styles.secondaryBtn}
              onPress={() => void tirarFoto()}
              disabled={takingPhoto || photoUris.length >= MAX_FOTOS}
            >
              {takingPhoto ? (
                <ActivityIndicator color={colors.primary} />
              ) : (
                <>
                  <Ionicons name="camera-outline" size={20} color={colors.primary} />
                  <Text style={styles.secondaryBtnText}>
                    {photoUris.length === 0
                      ? "Tirar foto"
                      : photoUris.length >= MAX_FOTOS
                        ? `Limite de ${MAX_FOTOS} fotos`
                        : `Adicionar foto (${photoUris.length}/${MAX_FOTOS})`}
                  </Text>
                </>
              )}
            </TouchableOpacity>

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
                    ? `Confirmar devolução à ${baseDestino}`
                    : "Confirmar devolução"}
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
              Qualquer pacote desta operação pode ser devolvido
            </Text>
          </View>
        </View>
      </Modal>
    </View>
  );
}
