import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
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
import {
  confirmarImportColeta,
  geocodeImportColeta,
  previewImportColeta,
  type ColetaImportConfirmResult,
  type ColetaImportPreview,
} from "../coletasApi";

type Props = {
  visible: boolean;
  baseNome: string;
  dataOperacao?: string | null;
  onClose: () => void;
  onDone: (result?: ColetaImportConfirmResult) => void;
};

type Step = "file" | "preview" | "result";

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
  const [resultMsg, setResultMsg] = useState("");
  const [geoOk, setGeoOk] = useState(0);
  const [geoFail, setGeoFail] = useState(0);
  const [geoProgress, setGeoProgress] = useState("");

  const reset = useCallback(() => {
    setStep("file");
    setBusy(false);
    setFileMeta(null);
    setPreview(null);
    setResultMsg("");
    setGeoOk(0);
    setGeoFail(0);
    setGeoProgress("");
  }, []);

  const handleClose = () => {
    if (busy) return;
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
    if (!ids.length) {
      setGeoOk(0);
      setGeoFail(0);
      return;
    }
    let ok = 0;
    let fail = 0;
    const chunk = 20;
    for (let i = 0; i < ids.length; i += chunk) {
      const slice = ids.slice(i, i + chunk);
      setGeoProgress(`${Math.min(i + slice.length, ids.length)}/${ids.length}`);
      try {
        const res = await geocodeImportColeta(slice);
        ok += Number(res.com_coordenada || 0);
        fail += Number(res.falhas || 0);
      } catch {
        fail += slice.length;
      }
    }
    setGeoOk(ok);
    setGeoFail(fail);
    setGeoProgress("");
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
      setResultMsg(
        `Importados ${data.inseridos}. Adotados ${data.adotados}. Pulados ${data.pulados}.`
      );
      setStep("result");
      setBusy(false);
      onDone(data);
      // Geocode em background; não mantém o modal travado.
      await geocodeLotes(data.geocode_pendentes || []);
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
    sub: { color: colors.textSecondary, marginBottom: 12 },
    badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
    badge: {
      backgroundColor: colors.background,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    badgeText: { color: colors.text, fontSize: 12, fontWeight: "600" },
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
          <Text style={styles.sub}>Base: {baseNome}</Text>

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
              <View style={styles.badgeRow}>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>Total {preview.total_importar}</Text>
                </View>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>Flex {preview.total_flex}</Text>
                </View>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>Shopee {preview.total_shopee}</Text>
                </View>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>Avulso {preview.total_avulso}</Text>
                </View>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>Já existiam {preview.total_pular}</Text>
                </View>
                <View style={styles.badge}>
                  <Text style={styles.badgeText}>Erros {preview.total_erro}</Text>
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
              <Text style={styles.sub}>{resultMsg}</Text>
              <Text style={styles.sub}>
                Com mapa: {geoOk} · Sem pin: {geoFail}
                {geoProgress ? ` · Localizando ${geoProgress}` : ""}
              </Text>
              <TouchableOpacity
                style={styles.btnPrimary}
                onPress={() => {
                  reset();
                  onClose();
                }}
                disabled={busy}
              >
                <Text style={styles.btnText}>Fechar</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}
