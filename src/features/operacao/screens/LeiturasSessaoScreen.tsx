import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  TextInput,
  Modal,
} from "react-native";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation, useRoute } from "@react-navigation/native";
import { useThemeColors } from "../../../theme/colors";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import { ScanFrameOverlay } from "../components/ScanFrameOverlay";
import {
  confirmarERemoverLeituraPorId,
  mensagemErroRemocao,
  removerLeituraPorCodigo,
} from "../leiturasRemocaoApi";
import { classifyCodigoParaOperacao } from "../parseCodigoQr";
import {
  clearLeiturasSessaoLista,
  detachLeiturasSessaoListaSync,
  getLeiturasSessaoLista,
  notifyLeiturasSessaoListaRemovido,
  subscribeLeiturasSessaoLista,
  type LeituraSessaoListaItem,
  type LeiturasSessaoListaSnapshot,
} from "../leiturasSessaoListaStore";
import { playSound } from "../../../utils/sound";

const BARCODE_TYPES = ["qr"] as const;

export default function LeiturasSessaoScreen() {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const navigation = useNavigation();
  const route = useRoute();
  const fluxoRota = route.name === "LeiturasSaida" ? "saida" : "entrada";

  const [snapshot, setSnapshot] = useState<LeiturasSessaoListaSnapshot | null>(() =>
    getLeiturasSessaoLista()
  );
  const generationRef = useRef(snapshot?.generation);

  useEffect(() => {
    generationRef.current = snapshot?.generation;
  }, [snapshot?.generation]);

  useEffect(() => {
    return () => {
      detachLeiturasSessaoListaSync();
      clearLeiturasSessaoLista(generationRef.current);
    };
  }, []);
  const [removendoId, setRemovendoId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [scannerVisible, setScannerVisible] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const scanLocked = useRef(false);

  useEffect(() => subscribeLeiturasSessaoLista(setSnapshot), []);

  const items = snapshot?.items ?? [];
  const fluxo = snapshot?.fluxo ?? fluxoRota;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { padding: 16, paddingBottom: 32 },
        subtitle: { fontSize: 14, color: colors.textSecondary, marginBottom: 8 },
        searchRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 16,
          marginBottom: 8,
        },
        searchInput: {
          flex: 1,
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          fontSize: 15,
          color: colors.text,
          backgroundColor: colors.backgroundCard,
        },
        searchIconBtn: {
          backgroundColor: colors.primary,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          alignItems: "center",
          justifyContent: "center",
          minWidth: 88,
        },
        searchIconBtnText: {
          color: colors.primaryContrast,
          fontSize: 11,
          fontWeight: "700",
          marginTop: 2,
        },
        empty: { paddingVertical: 40, alignItems: "center" },
        emptyText: { color: colors.textSecondary, fontSize: 15, textAlign: "center" },
        card: {
          backgroundColor: colors.backgroundCard,
          borderRadius: 12,
          padding: 14,
          marginBottom: 10,
          borderWidth: 1,
          borderColor: colors.border,
        },
        codigo: { fontSize: 15, fontWeight: "700", color: colors.text },
        meta: { fontSize: 13, color: colors.textSecondary, marginTop: 4 },
        btnRemover: {
          marginTop: 10,
          alignSelf: "flex-start",
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 8,
          backgroundColor: "rgba(220,53,69,0.12)",
        },
        btnRemoverText: { color: "#dc3545", fontWeight: "700", fontSize: 13 },
        btnDisabled: { opacity: 0.5 },
        cameraOverlay: { flex: 1, backgroundColor: "#000" },
        cameraHeader: {
          position: "absolute",
          top: insets.top + 12,
          left: 16,
          right: 16,
          zIndex: 10,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        },
        cameraBackText: { fontSize: 16, color: "#fff", fontWeight: "600" },
        cameraHint: {
          position: "absolute",
          bottom: Math.max(28, insets.bottom + 16),
          left: 20,
          right: 20,
          backgroundColor: "rgba(0,0,0,0.65)",
          borderRadius: 12,
          padding: 14,
        },
        cameraHintText: {
          color: "#fff",
          textAlign: "center",
          fontWeight: "700",
          fontSize: 15,
        },
        cameraHintSub: {
          color: "rgba(255,255,255,0.85)",
          textAlign: "center",
          marginTop: 6,
          fontSize: 13,
        },
      }),
    [colors, insets.bottom, insets.top]
  );

  const itensFiltrados = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    if (!q) return items;
    return items.filter((it) => String(it.codigo || "").toUpperCase().includes(q));
  }, [items, searchQuery]);

  const confirmarRemoverItem = useCallback((item: LeituraSessaoListaItem) => {
    if (item.pode_remover === false) {
      Alert.alert("Remoção indisponível", "Esta leitura não pode ser removida.");
      return;
    }
    void (async () => {
      setRemovendoId(item.id_saida);
      try {
        const result = await confirmarERemoverLeituraPorId(item.id_saida, item.codigo);
        if (result) {
          playSound("success");
          notifyLeiturasSessaoListaRemovido({
            id_saida: result.id_saida || item.id_saida,
            codigo: result.codigo || item.codigo,
          });
          Alert.alert(
            "Leitura removida",
            `Leitura removida com sucesso.\n${result.codigo || item.codigo}`
          );
        }
      } finally {
        setRemovendoId(null);
      }
    })();
  }, []);

  const confirmarRemoverPorCodigo = useCallback(
    (codigoRaw: string) => {
      const raw = String(codigoRaw || "").trim();
      if (!raw || scanBusy) return;
      const classified = classifyCodigoParaOperacao(raw);
      if (!classified.ok || !classified.codigo) {
        scanLocked.current = false;
        Alert.alert(
          "Código não reconhecido",
          !classified.ok ? classified.motivo : "Informe um código válido da etiqueta."
        );
        return;
      }
      const codigo = classified.codigo;
      Alert.alert(
        "Remover leitura",
        `Remover o código ${codigo}? Esta ação atualiza os totais da sessão.`,
        [
          {
            text: "Cancelar",
            style: "cancel",
            onPress: () => {
              scanLocked.current = false;
            },
          },
          {
            text: "Remover",
            style: "destructive",
            onPress: () => {
              void (async () => {
                setScanBusy(true);
                try {
                  const result = await removerLeituraPorCodigo({
                    codigo,
                    fluxo,
                    motoboyId: snapshot?.motoboyId,
                    repasseBaseId: snapshot?.repasseBaseId,
                    dataOperacao: snapshot?.dataOperacao,
                  });
                  playSound("success");
                  notifyLeiturasSessaoListaRemovido({
                    id_saida: result.id_saida,
                    codigo: result.codigo || codigo,
                  });
                  setScannerVisible(false);
                  Alert.alert(
                    "Leitura removida",
                    `Leitura removida com sucesso.\n${result.codigo || codigo}`
                  );
                } catch (error) {
                  playSound("error");
                  Alert.alert("Não foi possível remover", mensagemErroRemocao(error));
                } finally {
                  setScanBusy(false);
                  scanLocked.current = false;
                }
              })();
            },
          },
        ]
      );
    },
    [fluxo, scanBusy, snapshot?.dataOperacao, snapshot?.motoboyId, snapshot?.repasseBaseId]
  );

  const openScanner = useCallback(async () => {
    if (!permission?.granted) {
      const res = await requestPermission();
      if (!res.granted) {
        Alert.alert("Permissão", "Permita acesso à câmera para escanear.");
        return;
      }
    }
    scanLocked.current = false;
    setScannerVisible(true);
  }, [permission?.granted, requestPermission]);

  const handleBarcodeScanned = useCallback(
    (event: BarcodeScanningResult | { nativeEvent: BarcodeScanningResult }) => {
      if (scanBusy || scanLocked.current) return;
      const result = "nativeEvent" in event ? event.nativeEvent : event;
      const type = String(result?.type || "").toLowerCase();
      if (type && type !== "qr") return;
      const data = String(result?.data || "").trim();
      if (!data) return;
      scanLocked.current = true;
      confirmarRemoverPorCodigo(data);
    },
    [confirmarRemoverPorCodigo, scanBusy]
  );

  const onSubmitBusca = useCallback(() => {
    const q = searchQuery.trim();
    if (!q) return;
    const match = items.find((it) => String(it.codigo || "").toUpperCase() === q.toUpperCase());
    if (match) {
      confirmarRemoverItem(match);
      return;
    }
    confirmarRemoverPorCodigo(q);
  }, [confirmarRemoverItem, confirmarRemoverPorCodigo, items, searchQuery]);

  const renderItem = useCallback(
    ({ item }: { item: LeituraSessaoListaItem }) => (
      <View style={styles.card}>
        <Text style={styles.codigo}>{item.codigo}</Text>
        <Text style={styles.meta}>
          {[item.servico, item.statusLabel].filter(Boolean).join(" · ") || "Leitura da sessão"}
        </Text>
        {item.pode_remover === false ? null : (
          <TouchableOpacity
            style={[styles.btnRemover, removendoId === item.id_saida && styles.btnDisabled]}
            onPress={() => confirmarRemoverItem(item)}
            disabled={removendoId === item.id_saida}
            accessibilityRole="button"
            accessibilityLabel={`Remover leitura ${item.codigo}`}
          >
            {removendoId === item.id_saida ? (
              <ActivityIndicator size="small" color="#dc3545" />
            ) : (
              <Text style={styles.btnRemoverText}>Remover</Text>
            )}
          </TouchableOpacity>
        )}
      </View>
    ),
    [confirmarRemoverItem, removendoId, styles]
  );

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title={snapshot?.titulo || "Leituras"}
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
      />
      <Text style={[styles.subtitle, { paddingHorizontal: 16 }]}>
        {snapshot?.subtitulo || "Sessão atual"}
      </Text>
      <View style={styles.searchRow}>
        <TextInput
          style={styles.searchInput}
          placeholder="Buscar ou digitar código"
          placeholderTextColor={colors.placeholder}
          value={searchQuery}
          onChangeText={setSearchQuery}
          autoCapitalize="characters"
          autoCorrect={false}
          returnKeyType="search"
          onSubmitEditing={onSubmitBusca}
        />
        <TouchableOpacity
          style={styles.searchIconBtn}
          onPress={() => void openScanner()}
          accessibilityLabel="Escanear para remover"
        >
          <Ionicons name="scan-outline" size={22} color={colors.primaryContrast} />
          <Text style={styles.searchIconBtnText}>Escanear</Text>
        </TouchableOpacity>
      </View>
      <FlatList
        data={itensFiltrados}
        keyExtractor={(item) => String(item.id_saida)}
        renderItem={renderItem}
        contentContainerStyle={[styles.content, { paddingBottom: 32 + insets.bottom }]}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyText}>
              {searchQuery.trim()
                ? "Nenhuma leitura encontrada com esse trecho."
                : "Nenhuma leitura removível nesta sessão."}
            </Text>
          </View>
        }
      />

      <Modal
        visible={scannerVisible}
        animationType="slide"
        onRequestClose={() => setScannerVisible(false)}
      >
        <View style={styles.cameraOverlay}>
          <View style={styles.cameraHeader}>
            <TouchableOpacity
              onPress={() => setScannerVisible(false)}
              accessibilityLabel="Fechar scanner"
            >
              <Text style={styles.cameraBackText}>← Fechar</Text>
            </TouchableOpacity>
            <Text style={[styles.cameraBackText, { fontWeight: "500", fontSize: 14 }]}>
              Escanear para remover
            </Text>
          </View>
          {!permission?.granted ? (
            <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
              <Text style={[styles.emptyText, { color: "#fff" }]}>
                Precisamos de acesso à câmera para escanear.
              </Text>
              <TouchableOpacity
                style={[styles.searchIconBtn, { alignSelf: "center", marginTop: 16 }]}
                onPress={() => void requestPermission()}
              >
                <Text style={styles.searchIconBtnText}>Permitir câmera</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <>
              <CameraView
                style={StyleSheet.absoluteFill}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: [...BARCODE_TYPES] }}
                onBarcodeScanned={scanBusy ? undefined : handleBarcodeScanned}
              />
              <View
                style={{
                  ...StyleSheet.absoluteFillObject,
                  justifyContent: "center",
                  alignItems: "center",
                  paddingBottom: 100,
                }}
                pointerEvents="none"
              >
                <ScanFrameOverlay wrapStyle={{}} />
              </View>
              <View style={styles.cameraHint} pointerEvents="none">
                <Text style={styles.cameraHintText}>
                  {scanBusy ? "Removendo…" : "Aponte para o código a remover"}
                </Text>
                <Text style={styles.cameraHintSub}>A remoção pedirá confirmação</Text>
              </View>
            </>
          )}
        </View>
      </Modal>
    </View>
  );
}
