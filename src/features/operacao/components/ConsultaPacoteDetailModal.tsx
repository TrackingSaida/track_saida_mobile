import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Modal,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Image,
  Alert,
  Share,
  useWindowDimensions,
} from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeColors } from "../../../theme/colors";
import {
  arrayBufferToBase64,
  exportComprovante,
  fetchComprovanteImagesDataUrisAtIndexes,
} from "../../entregas/api";
import type { SaidaDetail, SaidaHistoricoItem } from "../saidasApi";
import { getAvulsoDetalhe } from "../saidasApi";
import { coresBadgeServico, statusVisualSaida } from "../utils/operacaoStatusUtils";
import {
  buildShareDetalhePacoteMessage,
  resolverEvidenciaUltimoEvento,
} from "../utils/operacaoHistoricoUtils";
import ConsultaPacoteHistoricoTimeline from "./ConsultaPacoteHistoricoTimeline";
import ChipTamanhoG from "./ChipTamanhoG";
import TamanhoPacoteSheet from "./TamanhoPacoteSheet";
import type { TamanhoPacoteResult } from "../pacoteGApi";

type Props = {
  visible: boolean;
  loading: boolean;
  detail: SaidaDetail | null;
  historico: SaidaHistoricoItem[];
  idSaida: number | null;
  podeGerarEtiqueta: boolean;
  podeCancelarSaida: boolean;
  /** Reverter cancelamento: só root/admin (alinhado ao backend). */
  podeReverterCancelamento: boolean;
  gerandoEtiqueta: boolean;
  cancelandoSaida: boolean;
  onClose: () => void;
  onGerarEtiqueta: () => void;
  onCancelarSaida: () => void;
  onReverterStatus: () => void;
  /** Root/admin/operador definem o tamanho (pacote G). */
  podeDefinirTamanho?: boolean;
  onTamanhoAlterado?: (result: TamanhoPacoteResult) => void;
};

export default function ConsultaPacoteDetailModal({
  visible,
  loading,
  detail,
  historico,
  idSaida,
  podeGerarEtiqueta,
  podeCancelarSaida,
  podeReverterCancelamento,
  gerandoEtiqueta,
  cancelandoSaida,
  onClose,
  onGerarEtiqueta,
  onCancelarSaida,
  onReverterStatus,
  podeDefinirTamanho = false,
  onTamanhoAlterado,
}: Props) {
  const [tamanhoVisible, setTamanhoVisible] = useState(false);
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const [comprovanteUris, setComprovanteUris] = useState<string[]>([]);
  const [comprovanteLoading, setComprovanteLoading] = useState(false);
  const [avulsoCampos, setAvulsoCampos] = useState<Record<string, string>>({});
  const [avulsoCamposExibicao, setAvulsoCamposExibicao] = useState<
    Array<{ chave: string; label: string; valor: string }>
  >([]);
  const [avulsoOrigem, setAvulsoOrigem] = useState<string | null>(null);
  const [avulsoLabel, setAvulsoLabel] = useState<string | null>(null);
  const [showComprovanteViewer, setShowComprovanteViewer] = useState(false);
  const [comprovanteViewerIndex, setComprovanteViewerIndex] = useState(0);
  const [sharingComprovante, setSharingComprovante] = useState(false);
  const comprovanteViewerRef = useRef<ScrollView>(null);
  const { width: windowWidth } = useWindowDimensions();

  const detalheCancelado = String(detail?.status ?? "")
    .toLowerCase()
    .includes("cancelad");
  const detalheEntregue = String(detail?.status ?? "")
    .toLowerCase()
    .includes("entregue");
  const categoriaGNome = detail?.is_grande === false ? null : detail?.categoria_g_nome ?? null;
  const mostrarTamanho = podeDefinirTamanho && idSaida != null && !detalheCancelado && !detalheEntregue;

  const evidencia = useMemo(() => {
    if (!visible || loading || historico.length === 0) return null;
    const fotos = detail?.detail?.fotos ?? null;
    return resolverEvidenciaUltimoEvento(historico, fotos);
  }, [visible, loading, historico, detail?.detail?.fotos]);

  const podeCompartilharComprovante = evidencia != null && evidencia.candidavelHistoricoIndex >= 0;
  const exportIndexEvidencia = evidencia?.exportIndex ?? 0;
  const evidenciaHistoricoIndex = evidencia?.evidenciaHistoricoIndex ?? -1;
  const evidenciaIndexesKey = (evidencia?.globalIndexes ?? []).join(",");

  useEffect(() => {
    if (!visible) {
      setTamanhoVisible(false);
      setComprovanteUris([]);
      setComprovanteLoading(false);
      setShowComprovanteViewer(false);
      setComprovanteViewerIndex(0);
      setSharingComprovante(false);
      setAvulsoCampos({});
      setAvulsoCamposExibicao([]);
      setAvulsoOrigem(null);
      setAvulsoLabel(null);
      return;
    }
    const indexes = evidenciaIndexesKey
      ? evidenciaIndexesKey.split(",").map((n) => Number(n)).filter((n) => n >= 0)
      : [];
    if (idSaida == null || indexes.length === 0) {
      setComprovanteUris([]);
      setComprovanteLoading(false);
      return;
    }

    let cancelled = false;
    setComprovanteLoading(true);
    setComprovanteUris([]);

    void (async () => {
      try {
        const uris = await fetchComprovanteImagesDataUrisAtIndexes(idSaida, indexes);
        if (!cancelled && uris.length > 0) {
          setComprovanteUris(uris);
        }
      } catch {
        // Sem comprovante — não exibir placeholder.
      } finally {
        if (!cancelled) setComprovanteLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [visible, idSaida, evidenciaIndexesKey]);

  useEffect(() => {
    if (!visible || idSaida == null) return;
    const serv = String(detail?.servico || "").toLowerCase();
    const codigo = String(detail?.codigo || "").toUpperCase();
    if (!serv.includes("avulso") && !codigo.startsWith("AVULSO-")) return;
    let cancelled = false;
    void (async () => {
      try {
        const avulso = await getAvulsoDetalhe(idSaida);
        if (cancelled) return;
        setAvulsoCampos(avulso.campos || {});
        setAvulsoCamposExibicao(
          Array.isArray(avulso.campos_exibicao) ? avulso.campos_exibicao : []
        );
        setAvulsoOrigem(avulso.origem_label || null);
        setAvulsoLabel(avulso.label || null);
      } catch {
        if (!cancelled) {
          setAvulsoCampos({});
          setAvulsoCamposExibicao([]);
          setAvulsoOrigem(null);
          setAvulsoLabel(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, idSaida, detail?.servico, detail?.codigo]);

  const handleVerComprovante = useCallback((index: number) => {
    if (comprovanteUris.length > 0) {
      setComprovanteViewerIndex(index);
      setShowComprovanteViewer(true);
    }
  }, [comprovanteUris.length]);

  const handleCompartilharComprovante = useCallback(async () => {
    if (sharingComprovante || !podeCompartilharComprovante) return;
    setSharingComprovante(true);
    try {
      if (idSaida != null && comprovanteUris.length > 0) {
        const available = await Sharing.isAvailableAsync();
        if (!available) {
          Alert.alert("Indisponível", "Compartilhamento não está disponível neste dispositivo.");
          return;
        }
        const exported = await exportComprovante(idSaida, exportIndexEvidencia);
        const base64 = arrayBufferToBase64(exported.buffer);
        const path = `${FileSystem.cacheDirectory}comprovante-${idSaida}-${exportIndexEvidencia}.jpg`;
        await FileSystem.writeAsStringAsync(path, base64, {
          encoding: FileSystem.EncodingType.Base64,
        });
        await Sharing.shareAsync(path, {
          mimeType: "image/jpeg",
          dialogTitle: exported.status ? `Comprovante — ${exported.status}` : "Comprovante",
        });
        return;
      }

      const message = buildShareDetalhePacoteMessage({
        codigo: detail?.codigo,
        status: detail?.status,
        servico: detail?.servico,
        entregador: detail?.entregador,
        historico,
        candidavelHistoricoIndex: evidencia?.candidavelHistoricoIndex ?? -1,
        nomeRecebedor: detail?.detail?.nome_recebedor,
      });
      await Share.share({ message });
    } catch {
      Alert.alert("Erro", "Não foi possível compartilhar o comprovante.");
    } finally {
      setSharingComprovante(false);
    }
  }, [
    comprovanteUris.length,
    detail,
    evidencia?.candidavelHistoricoIndex,
    exportIndexEvidencia,
    historico,
    idSaida,
    podeCompartilharComprovante,
    sharingComprovante,
  ]);

  useEffect(() => {
    if (!showComprovanteViewer || comprovanteUris.length === 0) return;
    requestAnimationFrame(() => {
      comprovanteViewerRef.current?.scrollTo({
        x: comprovanteViewerIndex * windowWidth,
        animated: false,
      });
    });
  }, [showComprovanteViewer, comprovanteViewerIndex, comprovanteUris.length, windowWidth]);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        overlay: {
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.45)",
          justifyContent: "center",
          padding: 20,
        },
        card: {
          maxHeight: "88%",
          borderRadius: 16,
          padding: 18,
          backgroundColor: colors.backgroundCard,
        },
        title: { fontSize: 18, fontWeight: "700", color: colors.text },
        statusBadge: {
          alignSelf: "flex-start",
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 999,
          marginTop: 8,
          marginBottom: 4,
        },
        fieldLabel: { fontSize: 12, color: colors.textSecondary, marginBottom: 4 },
        fieldValue: { fontSize: 17, fontWeight: "600", color: colors.text },
        servicoBadge: {
          alignSelf: "flex-start",
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderRadius: 999,
        },
        servicoText: { fontSize: 15, fontWeight: "700" },
        sectionLabel: {
          fontSize: 14,
          fontWeight: "600",
          color: colors.text,
          marginTop: 20,
          marginBottom: 8,
        },
        actionBtn: {
          borderRadius: 12,
          paddingVertical: 12,
          alignItems: "center",
          justifyContent: "center",
        },
        actionPrimary: { backgroundColor: colors.primary, marginTop: 8 },
        actionOutline: {
          backgroundColor: "transparent",
          borderWidth: 1.5,
          borderColor: colors.primary,
          marginTop: 8,
        },
        actionDangerOutline: {
          backgroundColor: "transparent",
          borderWidth: 1.5,
          borderColor: "#dc3545",
        },
        actionWarningOutline: {
          backgroundColor: "transparent",
          borderWidth: 1.5,
          borderColor: "#b45309",
        },
        actionText: { color: colors.primaryContrast, fontSize: 14, fontWeight: "700" },
        actionOutlineText: { color: colors.primary, fontSize: 14, fontWeight: "700" },
        closeBtn: { alignSelf: "flex-end", marginTop: 12, padding: 10 },
        closeText: { color: colors.primary, fontWeight: "700", fontSize: 16 },
        viewerHeader: {
          paddingTop: Math.max(14, insets.top),
          paddingHorizontal: 16,
          paddingBottom: 12,
          backgroundColor: "rgba(0,0,0,0.3)",
        },
        viewerHeaderRow: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 6,
        },
        viewerClose: { color: "#fff", fontSize: 16, fontWeight: "700" },
        viewerShare: {
          paddingHorizontal: 12,
          paddingVertical: 6,
          borderRadius: 8,
          backgroundColor: colors.primary,
          minWidth: 110,
          alignItems: "center",
        },
        viewerShareText: { color: "#fff", fontSize: 14, fontWeight: "700" },
        viewerTitle: { color: "#fff", fontSize: 14 },
      }),
    [colors, insets.top]
  );

  const statusVisual = statusVisualSaida(detail?.status);
  const servicoVisual = coresBadgeServico(detail?.servico);

  return (
    <>
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
        <View style={styles.overlay}>
          <View style={styles.card}>
            {loading ? (
              <ActivityIndicator color={colors.primary} style={{ marginVertical: 24 }} />
            ) : (
              <ScrollView keyboardShouldPersistTaps="handled">
                <Text style={styles.title}>{detail?.codigo || "Detalhe"}</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View style={[styles.statusBadge, { backgroundColor: statusVisual.bg }]}>
                    <Text style={{ fontSize: 12, fontWeight: "700", color: statusVisual.fg }}>
                      {statusVisual.label}
                    </Text>
                  </View>
                  <ChipTamanhoG nome={categoriaGNome} style={{ marginTop: 4 }} />
                </View>
                {categoriaGNome && detail?.categoria_g_atualizado_por ? (
                  <Text style={[styles.fieldLabel, { marginTop: 2 }]}>
                    Pacote grande marcado por {String(detail.categoria_g_atualizado_por)}
                  </Text>
                ) : null}

                <View style={{ marginBottom: 14, marginTop: 4 }}>
                  <Text style={styles.fieldLabel}>Entregador</Text>
                  <Text style={styles.fieldValue}>{detail?.entregador || "—"}</Text>
                </View>

                <View style={{ marginBottom: 8 }}>
                  <Text style={[styles.fieldLabel, { marginBottom: 6 }]}>Serviço</Text>
                  <View style={[styles.servicoBadge, { backgroundColor: servicoVisual.bg }]}>
                    <Text style={[styles.servicoText, { color: servicoVisual.fg }]}>
                      {detail?.servico || "—"}
                    </Text>
                  </View>
                </View>

                {avulsoLabel || avulsoOrigem || avulsoCamposExibicao.length || Object.keys(avulsoCampos).length ? (
                  <View style={{ marginBottom: 14 }}>
                    <Text style={[styles.fieldLabel, { marginBottom: 6 }]}>Identificação do avulso</Text>
                    {avulsoOrigem ? (
                      <Text style={[styles.fieldValue, { marginBottom: 4 }]}>Origem: {avulsoOrigem}</Text>
                    ) : null}
                    {avulsoCamposExibicao.length
                      ? avulsoCamposExibicao.map((c) => (
                          <Text key={c.chave} style={[styles.fieldValue, { marginTop: 4 }]}>
                            {c.label}: {c.valor}
                          </Text>
                        ))
                      : avulsoLabel
                        ? <Text style={styles.fieldValue}>{avulsoLabel}</Text>
                        : Object.entries(avulsoCampos).map(([k, v]) => (
                            <Text key={k} style={[styles.fieldValue, { marginTop: 4 }]}>
                              {k}: {v}
                            </Text>
                          ))}
                  </View>
                ) : null}

                <ConsultaPacoteHistoricoTimeline
                  historico={historico}
                  detail={detail}
                  comprovanteUris={comprovanteUris}
                  comprovanteLoading={comprovanteLoading}
                  evidenciaHistoricoIndex={evidenciaHistoricoIndex}
                  onVerComprovante={comprovanteUris.length ? handleVerComprovante : undefined}
                />

                {podeGerarEtiqueta ? (
                  <TouchableOpacity
                    style={[styles.actionBtn, styles.actionPrimary]}
                    onPress={onGerarEtiqueta}
                    disabled={gerandoEtiqueta || cancelandoSaida || sharingComprovante}
                  >
                    {gerandoEtiqueta ? (
                      <ActivityIndicator color={colors.primaryContrast} />
                    ) : (
                      <Text style={styles.actionText}>Gerar etiqueta</Text>
                    )}
                  </TouchableOpacity>
                ) : null}

                {mostrarTamanho ? (
                  <TouchableOpacity
                    style={[styles.actionBtn, styles.actionOutline]}
                    onPress={() => setTamanhoVisible(true)}
                    disabled={gerandoEtiqueta || cancelandoSaida || sharingComprovante}
                    accessibilityRole="button"
                  >
                    <Text style={styles.actionOutlineText}>
                      Tamanho do pacote{categoriaGNome ? ` · ${categoriaGNome}` : " · Normal"}
                    </Text>
                  </TouchableOpacity>
                ) : null}

                {podeCompartilharComprovante ? (
                  <TouchableOpacity
                    style={[styles.actionBtn, styles.actionOutline]}
                    onPress={() => void handleCompartilharComprovante()}
                    disabled={sharingComprovante || gerandoEtiqueta || cancelandoSaida}
                  >
                    {sharingComprovante ? (
                      <ActivityIndicator color={colors.primary} />
                    ) : (
                      <Text style={styles.actionOutlineText}>Compartilhar comprovante</Text>
                    )}
                  </TouchableOpacity>
                ) : null}

                {podeCancelarSaida && !detalheCancelado ? (
                  <>
                    <Text style={styles.sectionLabel}>Mais ações</Text>
                    <TouchableOpacity
                      style={[styles.actionBtn, styles.actionDangerOutline]}
                      onPress={onCancelarSaida}
                      disabled={cancelandoSaida || gerandoEtiqueta || sharingComprovante}
                    >
                      {cancelandoSaida ? (
                        <ActivityIndicator color="#dc3545" />
                      ) : (
                        <Text style={[styles.actionText, { color: "#dc3545" }]}>Cancelar pacote</Text>
                      )}
                    </TouchableOpacity>
                  </>
                ) : null}

                {podeReverterCancelamento && detalheCancelado ? (
                  <>
                    <Text style={styles.sectionLabel}>Mais ações</Text>
                    <TouchableOpacity
                      style={[styles.actionBtn, styles.actionWarningOutline]}
                      onPress={onReverterStatus}
                      disabled={cancelandoSaida || gerandoEtiqueta || sharingComprovante}
                    >
                      {cancelandoSaida ? (
                        <ActivityIndicator color="#b45309" />
                      ) : (
                        <Text style={[styles.actionText, { color: "#b45309" }]}>Reverter status</Text>
                      )}
                    </TouchableOpacity>
                  </>
                ) : null}
              </ScrollView>
            )}
            <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
              <Text style={styles.closeText}>Fechar</Text>
            </TouchableOpacity>
          </View>
        </View>
        <TamanhoPacoteSheet
          visible={tamanhoVisible}
          idSaida={idSaida}
          codigo={detail?.codigo}
          categoriaAtualId={categoriaGNome ? (detail?.categoria_g_id as number | null | undefined) ?? null : null}
          onClose={() => setTamanhoVisible(false)}
          onSaved={(res) => {
            setTamanhoVisible(false);
            onTamanhoAlterado?.(res);
          }}
        />
      </Modal>

      <Modal
        visible={showComprovanteViewer}
        transparent={false}
        animationType="fade"
        onRequestClose={() => setShowComprovanteViewer(false)}
      >
        <View style={{ flex: 1, backgroundColor: "#000" }}>
          <View style={styles.viewerHeader}>
            <View style={styles.viewerHeaderRow}>
              <TouchableOpacity onPress={() => setShowComprovanteViewer(false)}>
                <Text style={styles.viewerClose}>Fechar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.viewerShare}
                onPress={() => void handleCompartilharComprovante()}
                disabled={sharingComprovante || comprovanteUris.length === 0}
              >
                {sharingComprovante ? (
                  <ActivityIndicator color="#fff" />
                ) : (
                  <Text style={styles.viewerShareText}>Compartilhar</Text>
                )}
              </TouchableOpacity>
            </View>
            <Text style={styles.viewerTitle}>
              Comprovante{detail?.codigo ? ` · ${detail.codigo}` : ""}
              {comprovanteUris.length > 1
                ? ` (${comprovanteViewerIndex + 1}/${comprovanteUris.length})`
                : ""}
            </Text>
          </View>
          {comprovanteUris.length > 0 ? (
            <ScrollView
              ref={comprovanteViewerRef}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              style={{ flex: 1 }}
              onMomentumScrollEnd={(event) => {
                const nextIndex = Math.round(event.nativeEvent.contentOffset.x / windowWidth);
                if (nextIndex >= 0 && nextIndex < comprovanteUris.length) {
                  setComprovanteViewerIndex(nextIndex);
                }
              }}
            >
              {comprovanteUris.map((uri, index) => (
                <View key={`${index}-${uri.slice(0, 24)}`} style={{ width: windowWidth, flex: 1 }}>
                  <Image source={{ uri }} style={{ width: windowWidth, flex: 1, resizeMode: "contain" }} />
                </View>
              ))}
            </ScrollView>
          ) : (
            <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
              <ActivityIndicator color="#fff" />
            </View>
          )}
        </View>
      </Modal>
    </>
  );
}
