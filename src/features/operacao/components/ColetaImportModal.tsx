import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import * as DocumentPicker from "expo-document-picker";
import { useThemeColors } from "../../../theme/colors";
import { formatApiError } from "../../../utils/formatApiError";
import { servicoTipo } from "../../entregas/utils/servico";
import {
  confirmarImportColeta,
  geocodeImportColeta,
  previewImportColeta,
  type ColetaImportConfirmResult,
  type ColetaImportLinha,
  type ColetaImportPreview,
} from "../coletasApi";

type PreviewFiltro = "todas" | "gravar" | "erros";

const PREVIEW_SAMPLE_LIMIT = 80;

function isAcaoGravar(acao?: string | null): boolean {
  const a = String(acao || "").toLowerCase();
  return a === "importar" || a === "adotar";
}

/** Totais a gravar por canal a partir das linhas do preview (não só dos campos da API). */
function totaisPreviewDasLinhas(linhas: ColetaImportLinha[]) {
  let shopee = 0;
  let flex = 0;
  let avulso = 0;
  let pular = 0;
  let erro = 0;
  for (const l of linhas) {
    const acao = String(l.acao || "").toLowerCase();
    if (acao === "pular") {
      pular += 1;
      continue;
    }
    if (acao === "erro") {
      erro += 1;
      continue;
    }
    if (!isAcaoGravar(acao)) continue;
    const tipo = servicoTipo(l.servico);
    if (tipo === "Shopee") shopee += 1;
    else if (tipo === "Flex") flex += 1;
    else avulso += 1;
  }
  return {
    total_shopee: shopee,
    total_flex: flex,
    total_avulso: avulso,
    total_importar: shopee + flex + avulso,
    total_pular: pular,
    total_erro: erro,
  };
}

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
  const [previewFiltro, setPreviewFiltro] = useState<PreviewFiltro>("todas");
  const [analyzeProgress, setAnalyzeProgress] = useState("");
  const [analyzePct, setAnalyzePct] = useState(0);
  const [confirmProgress, setConfirmProgress] = useState("");
  const [confirmPct, setConfirmPct] = useState(0);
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
    setPreviewFiltro("todas");
    setAnalyzeProgress("");
    setAnalyzePct(0);
    setConfirmProgress("");
    setConfirmPct(0);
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
    setAnalyzeProgress("Preparando…");
    setAnalyzePct(0);
    try {
      const data = await previewImportColeta({
        base: baseNome,
        uri: fileMeta.uri,
        name: fileMeta.name,
        mimeType: fileMeta.mimeType,
        onProgress: (done, total) => {
          if (total > 0) {
            setAnalyzeProgress(`${done}/${total}`);
            setAnalyzePct(Math.min(100, Math.round((done / total) * 100)));
          } else {
            setAnalyzeProgress("Analisando…");
          }
        },
      });
      setPreview(data);
      setPreviewFiltro(
        Number(data.total_erro_potencial_avulso || 0) > 0 ? "erros" : "todas"
      );
      setStep("preview");
    } catch (err) {
      Alert.alert(
        "Análise",
        formatApiError(err, "Falha ao analisar o arquivo. Analise novamente.")
      );
    } finally {
      setBusy(false);
      setAnalyzeProgress("");
      setAnalyzePct(0);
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
    setConfirmProgress("Preparando…");
    setConfirmPct(0);
    try {
      const linhas = (preview.linhas || []).filter((l) =>
        ["importar", "adotar"].includes(String(l.acao || ""))
      );
      const data = await confirmarImportColeta({
        base: baseNome,
        dataOperacao,
        linhas,
        onProgress: (done, total) => {
          if (total > 0) {
            setConfirmProgress(`${done}/${total}`);
            setConfirmPct((prev) =>
              Math.max(prev, Math.min(100, Math.round((done / total) * 100)))
            );
          } else {
            setConfirmProgress("Gravando…");
          }
        },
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
      setPreview(null);
      setStep("result");
      setBusy(false);
      setConfirmProgress("");
      setConfirmPct(0);
      onDone(data);
      await geocodeLotes(geoIds);
    } catch (err) {
      Alert.alert(
        "Confirmação",
        formatApiError(err, "Falha ao confirmar a importação. Tente novamente.")
      );
      setBusy(false);
      setConfirmProgress("");
      setConfirmPct(0);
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

  const previewLinhas = preview?.linhas || [];
  const previewLinhasFiltradas = useMemo(() => {
    if (previewFiltro === "gravar") {
      return previewLinhas.filter((l) => isAcaoGravar(l.acao));
    }
    if (previewFiltro === "erros") {
      return previewLinhas.filter((l) => String(l.acao || "").toLowerCase() === "erro");
    }
    return previewLinhas;
  }, [previewLinhas, previewFiltro]);
  const previewSampleLimit = previewFiltro === "erros" ? 500 : PREVIEW_SAMPLE_LIMIT;
  const previewAmostra = useMemo(
    () => previewLinhasFiltradas.slice(0, previewSampleLimit),
    [previewLinhasFiltradas, previewSampleLimit]
  );
  const previewResto = Math.max(0, previewLinhasFiltradas.length - previewAmostra.length);
  const previewTotais = useMemo(() => {
    const fromLinhas = totaisPreviewDasLinhas(previewLinhas);
    if (!preview || previewLinhas.length === 0) {
      return {
        total_shopee: Number(preview?.total_shopee || 0),
        total_flex: Number(preview?.total_flex || 0),
        total_avulso: Number(preview?.total_avulso || 0),
        total_importar: Number(preview?.total_importar || 0),
        total_pular: Number(preview?.total_pular || 0),
        total_erro: Number(preview?.total_erro || 0),
      };
    }
    return {
      total_shopee: fromLinhas.total_shopee,
      total_flex: fromLinhas.total_flex,
      total_avulso: fromLinhas.total_avulso,
      total_importar: fromLinhas.total_importar,
      total_pular: fromLinhas.total_pular || Number(preview.total_pular || 0),
      total_erro: fromLinhas.total_erro || Number(preview.total_erro || 0),
    };
  }, [preview, previewLinhas]);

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
    sheetPreview: {
      height: "88%",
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
    previewBody: { flex: 1, minHeight: 0 },
    channelRow: { flexDirection: "row", gap: 6, marginBottom: 8 },
    channelCell: {
      flex: 1,
      borderRadius: 10,
      paddingHorizontal: 6,
      paddingVertical: 10,
      minHeight: 64,
      alignItems: "center",
      justifyContent: "space-between",
    },
    channelLabel: { fontSize: 12, fontWeight: "700", textAlign: "center" },
    channelValue: { fontSize: 20, fontWeight: "800", marginTop: 4 },
    metaLine: {
      color: colors.textSecondary,
      fontSize: 12,
      lineHeight: 18,
      marginBottom: 10,
    },
    listTitle: {
      color: colors.text,
      fontSize: 14,
      fontWeight: "700",
      marginBottom: 4,
    },
    filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 },
    filterChip: {
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    filterChipActive: {
      borderColor: colors.primary,
      backgroundColor: colors.primary,
    },
    filterChipText: { color: colors.text, fontSize: 12, fontWeight: "600" },
    filterChipTextActive: { color: "#fff" },
    hintErro: { color: "#dc3545", fontSize: 12, marginBottom: 8, lineHeight: 18 },
    analyzeBox: { marginTop: 10, marginBottom: 4 },
    analyzeBarTrack: {
      height: 8,
      borderRadius: 999,
      backgroundColor: colors.border,
      overflow: "hidden",
      marginTop: 6,
    },
    analyzeBarFill: {
      height: 8,
      borderRadius: 999,
      backgroundColor: colors.primary,
    },
    previewList: { flex: 1, minHeight: 0 },
    row: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
      paddingVertical: 8,
    },
    rowCode: { fontFamily: "monospace", color: colors.text, fontSize: 13 },
    rowMeta: { color: colors.textSecondary, fontSize: 12, marginTop: 2 },
    listFooter: { color: colors.textSecondary, fontSize: 12, paddingVertical: 10 },
    actions: { paddingTop: 4 },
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

  const renderPreviewRow = useCallback(
    ({ item }: { item: ColetaImportLinha }) => (
      <View style={styles.row}>
        <Text style={styles.rowCode}>
          {(item.codigo_exibicao || item.pacote || "").toString().slice(0, 40)}
        </Text>
        <Text style={styles.rowMeta}>
          {item.servico || "—"} · {labelAcao(item.acao)}
          {item.erro_tipo === "potencial_avulso" ? " · Potencial avulso" : ""}
          {item.motivo ? ` · ${item.motivo}` : ""}
        </Text>
      </View>
    ),
    [styles.row, styles.rowCode, styles.rowMeta]
  );

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <Pressable style={styles.backdrop} onPress={handleClose}>
        <View
          style={[styles.sheet, step === "preview" ? styles.sheetPreview : null]}
          onStartShouldSetResponder={() => true}
        >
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
              {busy && analyzeProgress ? (
                <View style={styles.analyzeBox}>
                  <Text style={styles.sub}>Analisando… {analyzeProgress}</Text>
                  <View style={styles.analyzeBarTrack}>
                    <View style={[styles.analyzeBarFill, { width: `${analyzePct}%` }]} />
                  </View>
                </View>
              ) : null}
              <TouchableOpacity style={styles.btnSecondary} onPress={handleClose} disabled={busy}>
                <Text style={styles.btnTextDark}>Cancelar</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {step === "preview" && preview ? (
            <View style={styles.previewBody}>
              <View>
                <View style={styles.channelRow}>
                  <View style={[styles.channelCell, { backgroundColor: "#ee4d2d" }]}>
                    <Text style={[styles.channelLabel, { color: "#fff" }]}>Shopee</Text>
                    <Text style={[styles.channelValue, { color: "#fff" }]}>
                      {previewTotais.total_shopee}
                    </Text>
                  </View>
                  <View style={[styles.channelCell, { backgroundColor: "#ffe600" }]}>
                    <Text style={[styles.channelLabel, { color: "#2d3277" }]}>Flex</Text>
                    <Text style={[styles.channelValue, { color: "#2d3277" }]}>
                      {previewTotais.total_flex}
                    </Text>
                  </View>
                  <View style={[styles.channelCell, { backgroundColor: "#6c757d" }]}>
                    <Text style={[styles.channelLabel, { color: "#fff" }]}>Pot. avulso</Text>
                    <Text style={[styles.channelValue, { color: "#fff" }]}>
                      {Number(preview.total_erro_potencial_avulso || 0)}
                    </Text>
                  </View>
                  <View style={[styles.channelCell, { backgroundColor: "#2d3277" }]}>
                    <Text style={[styles.channelLabel, { color: "#fff" }]}>Total</Text>
                    <Text style={[styles.channelValue, { color: "#fff" }]}>
                      {previewTotais.total_importar}
                    </Text>
                  </View>
                </View>
                <Text style={styles.metaLine}>
                  Já existiam {previewTotais.total_pular} · Erros {previewTotais.total_erro} ·
                  Endereços completos {preview.enderecos_completos} · incompletos{" "}
                  {preview.enderecos_incompletos}
                </Text>
                <View style={styles.filterRow}>
                  {(
                    [
                      ["todas", "Todas"],
                      ["gravar", "A gravar"],
                      ["erros", "Erros"],
                    ] as const
                  ).map(([key, label]) => {
                    const active = previewFiltro === key;
                    return (
                      <TouchableOpacity
                        key={key}
                        style={[styles.filterChip, active ? styles.filterChipActive : null]}
                        onPress={() => setPreviewFiltro(key)}
                      >
                        <Text
                          style={[
                            styles.filterChipText,
                            active ? styles.filterChipTextActive : null,
                          ]}
                        >
                          {label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {previewFiltro === "erros" &&
                Number(preview.total_erro_potencial_avulso || 0) > 0 ? (
                  <Text style={styles.hintErro}>
                    Códigos que não são Shopee/Flex. Lance esses avulsos fora da importação.
                  </Text>
                ) : null}
                <Text style={styles.listTitle}>
                  Linhas ({previewLinhasFiltradas.length}
                  {previewFiltro !== "todas" ? ` de ${previewLinhas.length}` : ""})
                </Text>
              </View>

              <FlatList
                style={styles.previewList}
                data={previewAmostra}
                keyExtractor={(item, index) =>
                  `${item.linha ?? index}-${item.pacote ?? ""}-${index}`
                }
                renderItem={renderPreviewRow}
                nestedScrollEnabled
                keyboardShouldPersistTaps="handled"
                ListFooterComponent={
                  previewResto > 0 ? (
                    <Text style={styles.listFooter}>… e mais {previewResto} linhas</Text>
                  ) : null
                }
                ListEmptyComponent={
                  <Text style={styles.listFooter}>Nenhuma linha neste filtro.</Text>
                }
              />

              <View style={styles.actions}>
                {busy && confirmProgress ? (
                  <View style={styles.analyzeBox}>
                    <Text style={styles.sub}>Gravando… {confirmProgress}</Text>
                    <View style={styles.analyzeBarTrack}>
                      <View style={[styles.analyzeBarFill, { width: `${confirmPct}%` }]} />
                    </View>
                  </View>
                ) : null}
                <TouchableOpacity
                  style={[
                    styles.btnPrimary,
                    busy || !(previewTotais.total_importar > 0) ? { opacity: 0.5 } : null,
                  ]}
                  onPress={() => void confirmar()}
                  disabled={busy || !(previewTotais.total_importar > 0)}
                >
                  {busy ? (
                    <ActivityIndicator color="#fff" />
                  ) : (
                    <Text style={styles.btnText}>Confirmar</Text>
                  )}
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.btnSecondary}
                  onPress={() => {
                    setStep("file");
                    setPreview(null);
                    setPreviewFiltro("todas");
                  }}
                  disabled={busy}
                >
                  <Text style={styles.btnTextDark}>Voltar</Text>
                </TouchableOpacity>
              </View>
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
        </View>
      </Pressable>
    </Modal>
  );
}
