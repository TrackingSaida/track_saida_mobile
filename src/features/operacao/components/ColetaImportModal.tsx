import React, { useCallback, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useThemeColors } from "../../../theme/colors";
import { formatApiError } from "../../../utils/formatApiError";
import { servicoCanalLogo } from "../../entregas/utils/servicoCanalLogo";
import {
  confirmarImportColeta,
  geocodeImportColeta,
  previewImportColeta,
  type ColetaImportConfirmResult,
  type ColetaImportPreview,
} from "../coletasApi";

const LOGO_SHOPEE = servicoCanalLogo("Shopee");
const LOGO_FLEX = servicoCanalLogo("Flex");

type Props = {
  visible: boolean;
  baseNome: string;
  dataOperacao?: string | null;
  onClose: () => void;
  onDone: (result?: ColetaImportConfirmResult) => void;
};

type Step = "file" | "preview" | "result";

function labelStatusBase(status?: string | null): string {
  const s = String(status || "").trim().toLowerCase();
  if (s === "coletado") return "Coletada";
  if (s === "em_coleta") return "Em coleta";
  if (s === "sem_volume") return "Sem volume";
  return "";
}

export default function ColetaImportModal({
  visible,
  baseNome,
  dataOperacao,
  onClose,
  onDone,
}: Props) {
  const colors = useThemeColors();
  const [step, setStep] = useState<Step>("file");
  const [busy, setBusy] = useState(false);
  const [fileMeta, setFileMeta] = useState<{
    uri: string;
    name: string;
    mimeType?: string | null;
  } | null>(null);
  const [preview, setPreview] = useState<ColetaImportPreview | null>(null);
  const [resultHeadline, setResultHeadline] = useState("");
  const [resultTotais, setResultTotais] = useState("");
  const [resultStatusLabel, setResultStatusLabel] = useState("");
  const [resultCounts, setResultCounts] = useState("");
  const [geoPending, setGeoPending] = useState(false);
  const [geoRunning, setGeoRunning] = useState(false);
  const [geoOk, setGeoOk] = useState(0);
  const [geoFail, setGeoFail] = useState(0);
  const [geoProgress, setGeoProgress] = useState("");
  const [geoDoneMsg, setGeoDoneMsg] = useState("");
  const geoGenRef = useRef(0);

  const reset = useCallback(() => {
    geoGenRef.current += 1;
    setStep("file");
    setBusy(false);
    setFileMeta(null);
    setPreview(null);
    setResultHeadline("");
    setResultTotais("");
    setResultStatusLabel("");
    setResultCounts("");
    setGeoPending(false);
    setGeoRunning(false);
    setGeoOk(0);
    setGeoFail(0);
    setGeoProgress("");
    setGeoDoneMsg("");
  }, []);

  const handleClose = () => {
    if (busy && step !== "result") return;
    if (step === "result" && geoRunning) {
      Alert.alert("Importação ok", "Mapa segue em segundo plano.");
    }
    reset();
    onClose();
  };

  const pickFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: [
          "text/csv",
          "text/comma-separated-values",
          "application/vnd.ms-excel",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/octet-stream",
          "*/*",
        ],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      setFileMeta({
        uri: asset.uri,
        name: asset.name || "import.csv",
        mimeType: asset.mimeType,
      });
    } catch (err) {
      Alert.alert("Arquivo", formatApiError(err, "Não foi possível abrir o arquivo."));
    }
  };

  const analisar = async () => {
    if (!fileMeta) {
      Alert.alert("Arquivo", "Escolha um CSV ou Excel primeiro.");
      return;
    }
    setBusy(true);
    try {
      const data = await previewImportColeta({
        base: baseNome,
        uri: fileMeta.uri,
        name: fileMeta.name,
        mimeType: fileMeta.mimeType,
      });
      setPreview(data);
      setStep("preview");
    } catch (err) {
      Alert.alert("Análise", formatApiError(err, "Falha ao analisar o arquivo."));
    } finally {
      setBusy(false);
    }
  };

  const geocodeLotes = async (ids: number[]) => {
    const gen = geoGenRef.current;
    const stillActive = () => gen === geoGenRef.current;
    if (!ids.length) {
      if (!stillActive()) return;
      setGeoPending(false);
      setGeoRunning(false);
      setGeoOk(0);
      setGeoFail(0);
      setGeoProgress("");
      setGeoDoneMsg("");
      return;
    }
    setGeoPending(true);
    setGeoRunning(true);
    setGeoProgress(`0/${ids.length}`);
    setGeoDoneMsg("");
    let ok = 0;
    let fail = 0;
    const chunk = 20;
    for (let i = 0; i < ids.length; i += chunk) {
      if (!stillActive()) return;
      const slice = ids.slice(i, i + chunk);
      try {
        const res = await geocodeImportColeta(slice);
        if (!stillActive()) return;
        ok += Number(res.com_coordenada || 0);
        fail += Number(res.falhas || 0);
      } catch {
        if (!stillActive()) return;
        fail += slice.length;
      }
      if (!stillActive()) return;
      setGeoProgress(`${Math.min(i + slice.length, ids.length)}/${ids.length}`);
      setGeoOk(ok);
      setGeoFail(fail);
    }
    if (!stillActive()) return;
    setGeoRunning(false);
    setGeoProgress("");
    setGeoDoneMsg(
      fail > 0
        ? `Mapa atualizado. ${ok} com pin · ${fail} sem pin.`
        : `Mapa atualizado. ${ok} endereço${ok === 1 ? "" : "s"} com pin.`
    );
  };

  const confirmar = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const linhas = (preview.linhas || []).filter((l) =>
        ["importar", "adotar"].includes(String(l.acao || ""))
      );
      const data = await confirmarImportColeta({
        base: baseNome,
        dataOperacao,
        linhas,
      });
      const inseridos = Number(data.inseridos || 0);
      const adotados = Number(data.adotados || 0);
      const pulados = Number(data.pulados || 0);
      const gravados = inseridos + adotados;
      const statusRaw = String(data.status_base || "").trim().toLowerCase();
      const statusNorm =
        statusRaw === "coletado" || statusRaw === "em_coleta" || statusRaw === "sem_volume"
          ? statusRaw
          : gravados > 0
            ? "coletado"
            : "";
      setResultHeadline(
        gravados > 0
          ? `${gravados} pacote${gravados === 1 ? "" : "s"} gravado${gravados === 1 ? "" : "s"} na base ${baseNome}.`
          : `Nenhum pacote novo. ${pulados} já existiam.`
      );
      setResultTotais(
        `Total Flex ${data.contagem?.mercado_livre || 0}, Shopee ${data.contagem?.shopee || 0}, Avulso ${data.contagem?.avulso || 0}.`
      );
      setResultCounts(`Importados: ${inseridos} · Adotados: ${adotados} · Pulados: ${pulados}`);
      setResultStatusLabel(labelStatusBase(statusNorm));
      const geoIds = data.geocode_pendentes || [];
      setGeoPending(geoIds.length > 0);
      setGeoOk(0);
      setGeoFail(0);
      setGeoProgress(geoIds.length ? `0/${geoIds.length}` : "");
      setGeoDoneMsg("");
      setStep("result");
      setBusy(false);
      onDone(data);
      await geocodeLotes(geoIds);
    } catch (err) {
      Alert.alert("Confirmação", formatApiError(err, "Falha ao confirmar."));
      setBusy(false);
    }
  };

  const labelAcao = (acao?: string | null) => {
    const a = String(acao || "").toLowerCase();
    if (a === "importar") return "Importar";
    if (a === "adotar") return "Adotar";
    if (a === "pular") return "Já existia";
    if (a === "erro") return "Erro";
    return a || "—";
  };

  const styles = StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: "rgba(0,0,0,0.45)",
      justifyContent: "flex-end",
    },
    sheet: {
      backgroundColor: colors.backgroundCard,
      borderTopLeftRadius: 16,
      borderTopRightRadius: 16,
      maxHeight: "88%",
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 24,
    },
    title: { fontSize: 18, fontWeight: "700", color: colors.text, marginBottom: 4 },
    successTitle: { fontSize: 17, fontWeight: "700", color: colors.success, marginBottom: 8 },
    sub: { color: colors.textSecondary, marginBottom: 12 },
    body: { color: colors.text, marginBottom: 8, fontSize: 15, lineHeight: 22 },
    statusChip: {
      alignSelf: "flex-start",
      borderRadius: 999,
      borderWidth: 1.5,
      borderColor: "#198754",
      backgroundColor: "rgba(25, 135, 84, 0.18)",
      paddingHorizontal: 10,
      paddingVertical: 6,
      marginBottom: 10,
    },
    statusChipText: { color: "#0f5132", fontSize: 12, fontWeight: "700" },
    geoBox: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: colors.border,
      paddingTop: 12,
      marginTop: 4,
      marginBottom: 8,
    },
    cardsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 8 },
    previewCard: {
      width: "47%",
      flexGrow: 1,
      borderRadius: 12,
      paddingHorizontal: 12,
      paddingVertical: 12,
      minHeight: 72,
      justifyContent: "space-between",
    },
    previewCardLabelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    previewCardLogo: { width: 56, height: 18 },
    previewCardLabel: { fontSize: 12, fontWeight: "700" },
    previewCardValue: { fontSize: 22, fontWeight: "800", marginTop: 6 },
    metaCard: { minHeight: 56 },
    row: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      paddingVertical: 8,
    },
    rowCode: { fontFamily: "monospace", color: colors.text, fontSize: 13 },
    rowMeta: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    btnPrimary: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 14,
      alignItems: "center",
      marginTop: 8,
    },
    btnSecondary: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingVertical: 14,
      alignItems: "center",
      marginTop: 8,
    },
    btnText: { color: "#fff", fontWeight: "700" },
    btnTextDark: { color: colors.text, fontWeight: "700" },
  });

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <Pressable style={styles.backdrop} onPress={handleClose}>
        <Pressable style={styles.sheet} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.title}>Importar arquivo</Text>
          {step !== "result" ? <Text style={styles.sub}>Base: {baseNome}</Text> : null}

          {step === "file" ? (
            <View>
              <Text style={styles.sub}>
                Use CSV ou Excel com Pacote, Endereço e Cliente. Exige internet.
              </Text>
              <TouchableOpacity style={styles.btnSecondary} onPress={() => void pickFile()} disabled={busy}>
                <Text style={styles.btnTextDark}>
                  {fileMeta ? fileMeta.name : "Escolher arquivo"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btnPrimary, !fileMeta || busy ? { opacity: 0.5 } : null]}
                onPress={() => void analisar()}
                disabled={!fileMeta || busy}
              >
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>Analisar</Text>}
              </TouchableOpacity>
              <TouchableOpacity style={styles.btnSecondary} onPress={handleClose} disabled={busy}>
                <Text style={styles.btnTextDark}>Cancelar</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {step === "preview" && preview ? (
            <View style={{ flexShrink: 1 }}>
              <View style={styles.cardsRow}>
                <View style={[styles.previewCard, { backgroundColor: "#ee4d2d" }]}>
                  <View style={styles.previewCardLabelRow}>
                    {LOGO_SHOPEE ? (
                      <Image source={LOGO_SHOPEE} style={styles.previewCardLogo} resizeMode="contain" />
                    ) : null}
                    <Text style={[styles.previewCardLabel, { color: "#fff" }]}>Shopee</Text>
                  </View>
                  <Text style={[styles.previewCardValue, { color: "#fff" }]}>
                    {preview.total_shopee}
                  </Text>
                </View>
                <View style={[styles.previewCard, { backgroundColor: "#ffe600" }]}>
                  <View style={styles.previewCardLabelRow}>
                    {LOGO_FLEX ? (
                      <Image source={LOGO_FLEX} style={styles.previewCardLogo} resizeMode="contain" />
                    ) : null}
                    <Text style={[styles.previewCardLabel, { color: "#2d3277" }]}>Flex</Text>
                  </View>
                  <Text style={[styles.previewCardValue, { color: "#2d3277" }]}>
                    {preview.total_flex}
                  </Text>
                </View>
                <View style={[styles.previewCard, { backgroundColor: "#6c757d" }]}>
                  <Text style={[styles.previewCardLabel, { color: "#fff" }]}>Avulso</Text>
                  <Text style={[styles.previewCardValue, { color: "#fff" }]}>
                    {preview.total_avulso}
                  </Text>
                </View>
                <View style={[styles.previewCard, { backgroundColor: "#2d3277" }]}>
                  <Text style={[styles.previewCardLabel, { color: "#fff" }]}>Total</Text>
                  <Text style={[styles.previewCardValue, { color: "#fff" }]}>
                    {preview.total_importar}
                  </Text>
                </View>
                <View
                  style={[
                    styles.previewCard,
                    styles.metaCard,
                    { backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border },
                  ]}
                >
                  <Text style={[styles.previewCardLabel, { color: colors.textSecondary }]}>
                    Já existiam
                  </Text>
                  <Text style={[styles.previewCardValue, { color: colors.text, fontSize: 18 }]}>
                    {preview.total_pular}
                  </Text>
                </View>
                <View
                  style={[
                    styles.previewCard,
                    styles.metaCard,
                    { backgroundColor: "rgba(220,53,69,0.12)" },
                  ]}
                >
                  <Text style={[styles.previewCardLabel, { color: "#dc3545" }]}>Erros</Text>
                  <Text style={[styles.previewCardValue, { color: "#dc3545", fontSize: 18 }]}>
                    {preview.total_erro}
                  </Text>
                </View>
              </View>
              <Text style={styles.sub}>
                Endereços completos {preview.enderecos_completos} · incompletos{" "}
                {preview.enderecos_incompletos}
              </Text>
              <ScrollView style={{ maxHeight: 240 }}>
                {(preview.linhas || []).slice(0, 40).map((l) => (
                  <View key={`${l.linha}-${l.pacote}`} style={styles.row}>
                    <Text style={styles.rowCode}>
                      {(l.codigo_exibicao || l.pacote || "").toString().slice(0, 28)}
                    </Text>
                    <Text style={styles.rowMeta}>
                      {l.servico || "—"} · {labelAcao(l.acao)}
                      {l.motivo ? ` · ${l.motivo}` : ""}
                    </Text>
                  </View>
                ))}
              </ScrollView>
              <TouchableOpacity
                style={[
                  styles.btnPrimary,
                  busy || !(preview.total_importar > 0) ? { opacity: 0.5 } : null,
                ]}
                onPress={() => void confirmar()}
                disabled={busy || !(preview.total_importar > 0)}
              >
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.btnText}>Confirmar</Text>}
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.btnSecondary}
                onPress={() => {
                  setStep("file");
                  setPreview(null);
                }}
                disabled={busy}
              >
                <Text style={styles.btnTextDark}>Voltar</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {step === "result" ? (
            <View>
              <Text style={styles.successTitle}>Importação concluída</Text>
              <Text style={styles.body}>{resultHeadline}</Text>
              {resultStatusLabel ? (
                <View style={styles.statusChip}>
                  <Text style={styles.statusChipText}>Base agora: {resultStatusLabel}</Text>
                </View>
              ) : null}
              {resultTotais ? <Text style={styles.sub}>{resultTotais}</Text> : null}
              {resultCounts ? <Text style={styles.sub}>{resultCounts}</Text> : null}

              {geoPending ? (
                <View style={styles.geoBox}>
                  {geoRunning ? (
                    <Text style={styles.sub}>
                      Localizando endereços no mapa (opcional). Pode fechar — isso não desfaz a
                      importação.
                    </Text>
                  ) : null}
                  {geoProgress ? (
                    <Text style={styles.sub}>Localizando no mapa… {geoProgress}</Text>
                  ) : null}
                  {geoDoneMsg ? <Text style={styles.body}>{geoDoneMsg}</Text> : null}
                  <Text style={styles.sub}>
                    Com mapa: {geoOk} · Sem pin: {geoFail}
                  </Text>
                </View>
              ) : null}

              <TouchableOpacity style={styles.btnPrimary} onPress={handleClose}>
                <Text style={styles.btnText}>Pronto</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}
