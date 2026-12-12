import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  Alert,
  RefreshControl,
  TextInput,
  Modal,
} from "react-native";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, useNavigation, useRoute } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { RouteProp } from "@react-navigation/native";
import { useThemeColors } from "../../../theme/colors";
import { formatApiError } from "../../../utils/formatApiError";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import { ScanFrameOverlay } from "../components/ScanFrameOverlay";
import {
  listarLeiturasColeta,
  removerLeituraColeta,
  type LeituraColetaItem,
  type TotaisColetaBase,
} from "../coletasApi";
import {
  mensagemErroRemocao,
  removerLeituraPorCodigo,
} from "../leiturasRemocaoApi";
import { classifyCodigoParaOperacao } from "../parseCodigoQr";
import { hojeOperacaoLocal } from "../utils/coletaSituacaoUi";
import type { ColetasFluxoParamList } from "../../../navigation/staffStackTypes";
import { playSound } from "../../../utils/sound";

const BARCODE_TYPES = ["qr"] as const;

function formatHorario(raw: string | null | undefined): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export default function LeiturasColetaScreen() {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const navigation = useNavigation<NativeStackNavigationProp<ColetasFluxoParamList>>();
  const route = useRoute<RouteProp<ColetasFluxoParamList, "LeiturasColeta">>();
  const { baseId, baseNome, dataOperacao } = route.params;
  const dataRef = dataOperacao || hojeOperacaoLocal();

  const [itens, setItens] = useState<LeituraColetaItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [removendoId, setRemovendoId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [scannerVisible, setScannerVisible] = useState(false);
  const [scanBusy, setScanBusy] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const scanLocked = useRef(false);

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
        row: { flexDirection: "row", alignItems: "center", marginTop: 8, gap: 8, flexWrap: "wrap" },
        chip: {
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 8,
          backgroundColor: colors.background,
        },
        chipText: { fontSize: 12, fontWeight: "600", color: colors.textSecondary },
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
        footer: { paddingVertical: 16, alignItems: "center" },
        bloqueio: { fontSize: 12, color: colors.textSecondary, marginTop: 6, fontStyle: "italic" },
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

  const carregar = useCallback(
    async (opts?: { reset?: boolean; cursorValue?: string | null }) => {
      const reset = opts?.reset !== false && !opts?.cursorValue;
      if (reset) {
        setLoading(true);
      } else {
        setLoadingMore(true);
      }
      try {
        const payload = await listarLeiturasColeta({
          baseId,
          dataOperacao: dataRef,
          limit: 40,
          cursor: opts?.cursorValue ?? null,
        });
        setItens((prev) => (opts?.cursorValue ? [...prev, ...payload.itens] : payload.itens));
        setCursor(payload.next_cursor);
        setHasMore(Boolean(payload.has_more && payload.next_cursor));
      } catch (error) {
        Alert.alert("Erro", formatApiError(error, "Não foi possível carregar as leituras."));
      } finally {
        setLoading(false);
        setLoadingMore(false);
        setRefreshing(false);
      }
    },
    [baseId, dataRef]
  );

  useFocusEffect(
    useCallback(() => {
      void carregar({ reset: true });
    }, [carregar])
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void carregar({ reset: true });
  }, [carregar]);

  const onEndReached = useCallback(() => {
    if (!hasMore || loadingMore || loading || !cursor) return;
    void carregar({ reset: false, cursorValue: cursor });
  }, [carregar, cursor, hasMore, loading, loadingMore]);

  const aplicarTotaisNaVolta = useCallback(
    (
      totais: TotaisColetaBase,
      meta?: { servicoRemovido?: string; codigoRemovido?: string }
    ) => {
      navigation.navigate({
        name: "LeituraColetas",
        params: {
          baseId,
          baseNome,
          totaisRefresh: {
            total: Number(totais.total) || 0,
            shopee: Number(totais.shopee) || 0,
            mercado_livre: Number(totais.mercado_livre) || 0,
            avulso: Number(totais.avulso) || 0,
            servicoRemovido: meta?.servicoRemovido,
            codigoRemovido: meta?.codigoRemovido,
          },
        },
        merge: true,
      });
    },
    [baseId, baseNome, navigation]
  );

  const itensFiltrados = useMemo(() => {
    const q = searchQuery.trim().toUpperCase();
    if (!q) return itens;
    return itens.filter((it) => String(it.codigo || "").toUpperCase().includes(q));
  }, [itens, searchQuery]);

  const executarRemocaoPorId = useCallback(
    async (item: LeituraColetaItem) => {
      const snapshot = item;
      setRemovendoId(item.id_saida);
      setItens((prev) => prev.filter((x) => x.id_saida !== item.id_saida));
      try {
        const result = await removerLeituraColeta(item.id_saida);
        playSound("success");
        aplicarTotaisNaVolta(result.totais, {
          servicoRemovido: item.servico || undefined,
          codigoRemovido: result.codigo || item.codigo || undefined,
        });
        Alert.alert(
          "Leitura removida",
          `Leitura removida com sucesso.\n${result.codigo || item.codigo}`
        );
      } catch (error) {
        setItens((prev) => {
          if (prev.some((x) => x.id_saida === snapshot.id_saida)) return prev;
          return [snapshot, ...prev];
        });
        playSound("error");
        Alert.alert(
          "Não foi possível remover",
          formatApiError(error, "A leitura foi restaurada na lista.")
        );
      } finally {
        setRemovendoId(null);
      }
    },
    [aplicarTotaisNaVolta]
  );

  const confirmarRemoverItem = useCallback(
    (item: LeituraColetaItem) => {
      if (!item.pode_remover) {
        Alert.alert("Remoção indisponível", item.motivo_bloqueio || "Esta leitura não pode ser removida.");
        return;
      }
      Alert.alert(
        "Remover leitura",
        `Remover o código ${item.codigo}? Esta ação atualiza os totais da coleta.`,
        [
          { text: "Cancelar", style: "cancel" },
          {
            text: "Remover",
            style: "destructive",
            onPress: () => void executarRemocaoPorId(item),
          },
        ]
      );
    },
    [executarRemocaoPorId]
  );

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
        `Remover o código ${codigo}? Esta ação atualiza os totais da coleta.`,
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
                    fluxo: "coleta",
                    baseId,
                    base: baseNome,
                    dataOperacao: dataRef,
                  });
                  playSound("success");
                  setItens((prev) =>
                    prev.filter(
                      (x) =>
                        x.id_saida !== result.id_saida &&
                        String(x.codigo || "").toUpperCase() !== codigo.toUpperCase()
                    )
                  );
                  if (result.totais) {
                    const itemRemovido = itens.find(
                      (x) =>
                        x.id_saida === result.id_saida ||
                        String(x.codigo || "").toUpperCase() === codigo.toUpperCase()
                    );
                    aplicarTotaisNaVolta(result.totais as unknown as TotaisColetaBase, {
                      servicoRemovido:
                        itemRemovido?.servico ||
                        (classified.ok ? classified.servico : undefined),
                      codigoRemovido: result.codigo || codigo,
                    });
                  } else {
                    void carregar({ reset: true });
                  }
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
    [aplicarTotaisNaVolta, baseId, baseNome, carregar, dataRef, itens, scanBusy]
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
    const match = itens.find((it) => String(it.codigo || "").toUpperCase() === q.toUpperCase());
    if (match) {
      confirmarRemoverItem(match);
      return;
    }
    // Código digitado: confirma remoção via API por código.
    confirmarRemoverPorCodigo(q);
  }, [confirmarRemoverItem, confirmarRemoverPorCodigo, itens, searchQuery]);

  const renderItem = useCallback(
    ({ item }: { item: LeituraColetaItem }) => (
      <View style={styles.card}>
        <Text style={styles.codigo}>{item.codigo}</Text>
        <Text style={styles.meta}>
          {item.servico || "Serviço"} · {formatHorario(item.horario)} · {item.operador}
        </Text>
        <View style={styles.row}>
          <View style={styles.chip}>
            <Text style={styles.chipText}>{item.situacao}</Text>
          </View>
        </View>
        {!item.pode_remover && item.motivo_bloqueio ? (
          <Text style={styles.bloqueio}>{item.motivo_bloqueio}</Text>
        ) : null}
        {item.pode_remover ? (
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
        ) : null}
      </View>
    ),
    [confirmarRemoverItem, removendoId, styles]
  );

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Leituras"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
      />
      <Text style={[styles.subtitle, { paddingHorizontal: 16 }]}>
        {baseNome} · {dataRef}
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
      {loading && itens.length === 0 ? (
        <View style={styles.empty}>
          <ActivityIndicator color={colors.primary} />
        </View>
      ) : (
        <FlatList
          data={itensFiltrados}
          keyExtractor={(item) => String(item.id_saida)}
          renderItem={renderItem}
          contentContainerStyle={[styles.content, { paddingBottom: 32 + insets.bottom }]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.35}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={styles.emptyText}>
                {searchQuery.trim()
                  ? "Nenhuma leitura encontrada com esse trecho."
                  : "Nenhuma leitura registrada nesta base hoje."}
              </Text>
            </View>
          }
          ListFooterComponent={
            loadingMore ? (
              <View style={styles.footer}>
                <ActivityIndicator color={colors.primary} />
              </View>
            ) : null
          }
        />
      )}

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
