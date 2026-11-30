import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useThemeColors } from "../../../theme/colors";
import {
  AVULSO_IDENT_AJUDA,
  AVULSO_IDENT_MAX,
  AVULSO_QTD_MAX,
  validarLancamentoAvulso,
} from "../utils/avulsoLancamento";
import {
  takeDeliveryPhoto,
  uploadAvulsoFotoPending,
} from "../../../services/deliveryPhotoService";
import {
  AvulsoUploadError,
  classifyThrownUploadError,
  friendlyAvulsoUploadMessage,
} from "../../../services/avulsoUploadDiagnostics";
import {
  clearAvulsoPhotoDraft,
  loadAvulsoPhotoDraft,
  saveAvulsoPhotoDraft,
} from "../../../services/deliveryPhotoDraft";
import type { AvulsoPhotoSource } from "../../../services/photoFlowUtils";
import {
  schemaCamposAvulso,
  type AvulsoCampoSchema,
} from "../saidasApi";
import { useColetaDaySnapshotStore } from "../../../store/coletaDaySnapshotStore";

const MAX_FOTOS_AVULSO = 3;
const MSG_SCHEMA_OFFLINE =
  "Abra a coleta com internet uma vez para carregar os campos do avulso.";

export type AvulsoFotoLocal = {
  id: string;
  uri: string;
};

type UploadedCacheEntry = {
  objectKey: string;
  photoId: string;
};

type Props = {
  visible: boolean;
  loading?: boolean;
  /** Quando true, exige ao menos 1 foto antes de confirmar. */
  exigeFoto: boolean;
  /** Origem do lançamento — usada para retomar o rascunho após o app fechar. */
  source?: AvulsoPhotoSource;
  /** Coletas e entradas não utilizam comprovante no lançamento avulso. */
  permitirFotos?: boolean;
  /** Contexto do schema dinâmico (COLETA_AVULSO | ENTRADA_AVULSO | SAIDA_AVULSO). */
  contextoCampos?: string;
  /** Cadastro excepcional na saída (exige motivo). */
  modoExcepcional?: boolean;
  /**
   * PRD-020.1: não sobe foto agora; devolve URIs locais para a outbox (coleta offline).
   */
  deferPhotoUpload?: boolean;
  onClose: () => void;
  onConfirm: (payload: {
    identificacao: string | null;
    quantidade: number;
    fotoObjectKeys: string[];
    photoIds: string[];
    localPhotoUris?: string[];
    campos?: Record<string, string>;
    motivo_excepcional?: string;
  }) => void | Promise<void>;
};

function alertAvulsoError(
  err: unknown,
  onRetry: () => void
): void {
  const classified =
    err instanceof AvulsoUploadError
      ? err
      : classifyThrownUploadError(err, "unknown");
  const message =
    classified.message?.trim() ||
    friendlyAvulsoUploadMessage({
      stage: classified.stage,
      code: classified.code,
      httpStatus: classified.httpStatus,
    });

  const buttons: Array<{
    text: string;
    style?: "cancel" | "destructive" | "default";
    onPress?: () => void;
  }> = [{ text: "Cancelar", style: "cancel" }];

  if (classified.retryable || classified.code === "NETWORK" || classified.code === "TIMEOUT" || classified.code === "STORAGE_TEMPORARY_ERROR" || classified.code === "API_ERROR") {
    buttons.push({
      text: "Tentar novamente",
      onPress: () => onRetry(),
    });
  } else if (classified.code !== "SESSION_EXPIRED" && classified.code !== "VALIDATION") {
    buttons.push({
      text: "Tentar novamente",
      onPress: () => onRetry(),
    });
  }

  Alert.alert("Erro", message, buttons);
}

export default function AvulsoLancamentoModal({
  visible,
  loading = false,
  exigeFoto,
  source = "scan",
  permitirFotos = true,
  contextoCampos = "SAIDA_AVULSO",
  modoExcepcional = false,
  deferPhotoUpload = false,
  onClose,
  onConfirm,
}: Props) {
  const colors = useThemeColors();
  const [identificacao, setIdentificacao] = useState("");
  const [quantidade, setQuantidade] = useState("1");
  const [motivo, setMotivo] = useState("");
  const [camposCfg, setCamposCfg] = useState<AvulsoCampoSchema[]>([]);
  const [camposValores, setCamposValores] = useState<Record<string, string>>({});
  const [fotos, setFotos] = useState<AvulsoFotoLocal[]>([]);
  const [capturando, setCapturando] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [statusEnvio, setStatusEnvio] = useState<string | null>(null);
  const [draftReady, setDraftReady] = useState(false);
  /** Offline sem schema em cache (coleta): não cair no legado silencioso. */
  const [schemaIndisponivel, setSchemaIndisponivel] = useState(false);
  const uploadedByLocalIdRef = useRef<Record<string, UploadedCacheEntry>>({});
  const submitLockRef = useRef(false);

  const busy = loading || capturando || enviando;
  const usarLegado = draftReady && !schemaIndisponivel && camposCfg.length === 0;

  useEffect(() => {
    if (!visible) {
      setDraftReady(false);
      setSchemaIndisponivel(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      let schema: AvulsoCampoSchema[] | null = null;
      let fromNetwork = false;
      try {
        schema = await schemaCamposAvulso(contextoCampos);
        fromNetwork = true;
      } catch {
        const cached =
          useColetaDaySnapshotStore.getState().snapshot?.camposAvulsoPorContexto?.[
            contextoCampos
          ];
        if (cached !== undefined) {
          schema = cached;
        }
      }
      if (cancelled) return;

      if (schema != null) {
        setCamposCfg(schema);
        setSchemaIndisponivel(false);
        if (fromNetwork && contextoCampos === "COLETA_AVULSO") {
          const snap = useColetaDaySnapshotStore.getState().snapshot;
          if (snap) {
            void useColetaDaySnapshotStore
              .getState()
              .patchCamposAvulso(contextoCampos, schema);
          }
        }
      } else if (contextoCampos === "COLETA_AVULSO") {
        setCamposCfg([]);
        setSchemaIndisponivel(true);
      } else {
        setCamposCfg([]);
        setSchemaIndisponivel(false);
      }

      const draft = permitirFotos ? await loadAvulsoPhotoDraft(source) : null;
      if (cancelled) return;
      if (draft && draft.photos.length > 0) {
        setIdentificacao(draft.identificacao);
        setQuantidade(draft.quantidade || "1");
        setFotos(draft.photos.map((p) => ({ id: p.id, uri: p.uri })));
        const cache: Record<string, UploadedCacheEntry> = {};
        for (const photo of draft.photos) {
          if (photo.objectKey && photo.photoId) {
            cache[photo.id] = { objectKey: photo.objectKey, photoId: photo.photoId };
          }
        }
        uploadedByLocalIdRef.current = cache;
      } else {
        setIdentificacao("");
        setQuantidade("1");
        setFotos([]);
        uploadedByLocalIdRef.current = {};
      }
      setMotivo("");
      setCamposValores({});
      setCapturando(false);
      setEnviando(false);
      setStatusEnvio(null);
      submitLockRef.current = false;
      setDraftReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, source, permitirFotos, contextoCampos]);

  useEffect(() => {
    if (!visible || !draftReady || !permitirFotos) return;
    void saveAvulsoPhotoDraft({
      source,
      identificacao,
      quantidade,
      photos: fotos.map((f) => ({
        id: f.id,
        uri: f.uri,
        objectKey: uploadedByLocalIdRef.current[f.id]?.objectKey,
        photoId: uploadedByLocalIdRef.current[f.id]?.photoId,
      })),
    });
  }, [visible, draftReady, permitirFotos, source, identificacao, quantidade, fotos]);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        overlay: {
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.55)",
          justifyContent: "center",
          padding: 20,
        },
        card: {
          backgroundColor: colors.backgroundCard,
          borderRadius: 16,
          padding: 18,
          maxHeight: "92%",
          borderWidth: 1,
          borderColor: colors.inputBorder,
        },
        title: { fontSize: 18, fontWeight: "800", color: colors.text, marginBottom: 12 },
        banner: {
          backgroundColor: "rgba(255,193,7,0.18)",
          borderRadius: 10,
          padding: 10,
          marginBottom: 12,
        },
        bannerText: { fontSize: 13, color: colors.text, fontWeight: "600" },
        label: { fontSize: 13, fontWeight: "600", color: colors.text, marginBottom: 4 },
        help: { fontSize: 12, color: colors.textSecondary, marginBottom: 8 },
        chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 },
        chip: {
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 16,
          paddingHorizontal: 12,
          paddingVertical: 6,
        },
        chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
        chipText: { fontSize: 13, color: colors.text },
        chipTextOn: { color: colors.primaryContrast, fontWeight: "700" },
        input: {
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 12,
          paddingHorizontal: 14,
          paddingVertical: 12,
          fontSize: 16,
          color: colors.text,
          marginBottom: 10,
        },
        fotoSection: { marginTop: 6, marginBottom: 4 },
        fotoHeader: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 8,
        },
        fotoObrigatorio: { fontSize: 12, fontWeight: "700", color: "#dc3545" },
        fotoOpcional: { fontSize: 12, fontWeight: "600", color: colors.textSecondary },
        thumbsRow: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 10 },
        thumbWrap: { width: 72, height: 72, borderRadius: 10, overflow: "hidden" },
        thumb: { width: 72, height: 72, backgroundColor: colors.inputBackground },
        thumbRemove: {
          position: "absolute",
          top: 2,
          right: 2,
          width: 22,
          height: 22,
          borderRadius: 11,
          backgroundColor: "rgba(0,0,0,0.65)",
          alignItems: "center",
          justifyContent: "center",
        },
        btnTirarFoto: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          borderWidth: 1,
          borderColor: colors.primary,
          borderRadius: 12,
          paddingVertical: 12,
          paddingHorizontal: 14,
          backgroundColor: colors.primarySoft ?? "rgba(13,110,253,0.08)",
        },
        btnTirarFotoText: { fontSize: 15, fontWeight: "700", color: colors.primary },
        statusEnvio: {
          marginTop: 10,
          fontSize: 13,
          fontWeight: "600",
          color: colors.textSecondary,
          textAlign: "center",
        },
        actions: {
          flexDirection: "row",
          justifyContent: "flex-end",
          gap: 10,
          marginTop: 16,
        },
        btnCancel: {
          paddingVertical: 12,
          paddingHorizontal: 16,
          borderRadius: 12,
          backgroundColor: colors.inputBackground,
        },
        btnCancelText: { fontSize: 15, fontWeight: "600", color: colors.textSecondary },
        btnOk: {
          paddingVertical: 12,
          paddingHorizontal: 18,
          borderRadius: 12,
          backgroundColor: colors.primary,
          minWidth: 120,
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
        },
        btnOkText: { fontSize: 15, fontWeight: "700", color: colors.primaryContrast },
        btnDisabled: { opacity: 0.65 },
      }),
    [colors]
  );

  const handleTirarFoto = useCallback(async () => {
    if (fotos.length >= MAX_FOTOS_AVULSO) {
      Alert.alert("Atenção", `Máximo de ${MAX_FOTOS_AVULSO} fotos.`);
      return;
    }
    setCapturando(true);
    try {
      await saveAvulsoPhotoDraft({
        source,
        identificacao,
        quantidade,
        photos: fotos.map((f) => ({
          id: f.id,
          uri: f.uri,
          objectKey: uploadedByLocalIdRef.current[f.id]?.objectKey,
          photoId: uploadedByLocalIdRef.current[f.id]?.photoId,
        })),
      });
      const result = await takeDeliveryPhoto({ kind: "avulso" });
      if (!result.ok) {
        if (result.reason !== "cancel") {
          Alert.alert("Foto", result.message || "Não foi possível abrir a câmera.");
        }
        return;
      }
      // takeDeliveryPhoto já faz preparePhoto antes de fechar a câmera.
      const next = [
        ...fotos,
        { id: `local-${Date.now()}-${fotos.length}`, uri: result.photo.uri },
      ];
      setFotos(next);
      await saveAvulsoPhotoDraft({
        source,
        identificacao,
        quantidade,
        photos: next.map((f) => ({
          id: f.id,
          uri: f.uri,
          objectKey: uploadedByLocalIdRef.current[f.id]?.objectKey,
          photoId: uploadedByLocalIdRef.current[f.id]?.photoId,
        })),
      });
    } catch (e) {
      Alert.alert("Erro", e instanceof Error ? e.message : "Não foi possível abrir a câmera.");
    } finally {
      setCapturando(false);
    }
  }, [fotos, identificacao, quantidade, source]);

  const handleRemoverFoto = useCallback((id: string) => {
    setFotos((prev) => prev.filter((f) => f.id !== id));
    const next = { ...uploadedByLocalIdRef.current };
    delete next[id];
    uploadedByLocalIdRef.current = next;
  }, []);

  const handleConfirmar = useCallback(async () => {
    if (submitLockRef.current) return;
    if (!draftReady) return;
    if (schemaIndisponivel) {
      Alert.alert("Campos indisponíveis", MSG_SCHEMA_OFFLINE);
      return;
    }

    const validacao = usarLegado
      ? validarLancamentoAvulso(identificacao, quantidade)
      : validarLancamentoAvulso("", "1");
    if (!validacao.ok) {
      Alert.alert("Atenção", validacao.message);
      return;
    }
    if (modoExcepcional && !motivo.trim()) {
      Alert.alert("Motivo obrigatório", "Informe o motivo do cadastro fora do fluxo normal.");
      return;
    }
    for (const c of camposCfg) {
      const v = (camposValores[c.chave] || "").trim();
      if (c.obrigatorio && !v) {
        Alert.alert("Campo obrigatório", `Preencha: ${c.label}`);
        return;
      }
    }
    if (permitirFotos && exigeFoto && fotos.length === 0) {
      Alert.alert("Foto obrigatória", "Tire ao menos uma foto antes de lançar o avulso.");
      return;
    }

    submitLockRef.current = true;
    setEnviando(true);
    setStatusEnvio(
      deferPhotoUpload
        ? "Salvando avulso..."
        : fotos.length > 0
          ? "Enviando foto..."
          : "Lançando avulso..."
    );

    try {
      const fotoObjectKeys: string[] = [];
      const photoIds: string[] = [];
      const localPhotoUris: string[] = [];

      if (deferPhotoUpload) {
        for (const local of permitirFotos ? fotos : []) {
          localPhotoUris.push(local.uri);
          photoIds.push(`avulso-${local.id}`);
        }
      } else {
        for (let i = 0; permitirFotos && i < fotos.length; i++) {
          const local = fotos[i];
          const cached = uploadedByLocalIdRef.current[local.id];
          if (cached?.objectKey) {
            fotoObjectKeys.push(cached.objectKey);
            photoIds.push(cached.photoId);
            continue;
          }

          setStatusEnvio(
            fotos.length > 1 ? `Enviando foto ${i + 1} de ${fotos.length}...` : "Enviando foto..."
          );
          const photoId = `avulso-${local.id}`;
          const key = await uploadAvulsoFotoPending({
            uri: local.uri,
            mimeType: "image/jpeg",
            filename: `avulso_${i + 1}.jpg`,
            photoId,
          });
          uploadedByLocalIdRef.current[local.id] = { objectKey: key, photoId };
          fotoObjectKeys.push(key);
          photoIds.push(photoId);
          await saveAvulsoPhotoDraft({
            source,
            identificacao,
            quantidade,
            photos: fotos.map((f) => ({
              id: f.id,
              uri: f.uri,
              objectKey: uploadedByLocalIdRef.current[f.id]?.objectKey,
              photoId: uploadedByLocalIdRef.current[f.id]?.photoId,
            })),
          });
        }
      }

      const camposPayload: Record<string, string> = {};
      for (const [k, v] of Object.entries(camposValores)) {
        const t = String(v || "").trim();
        if (t) camposPayload[k] = t;
      }

      setStatusEnvio(deferPhotoUpload ? "Salvando no aparelho..." : "Concluindo lançamento...");
      await onConfirm({
        identificacao: validacao.identificacao,
        quantidade: validacao.quantidade,
        fotoObjectKeys,
        photoIds,
        ...(localPhotoUris.length ? { localPhotoUris } : {}),
        ...(Object.keys(camposPayload).length ? { campos: camposPayload } : {}),
        ...(modoExcepcional ? { motivo_excepcional: motivo.trim() } : {}),
      });
      uploadedByLocalIdRef.current = {};
      await clearAvulsoPhotoDraft();
    } catch (e) {
      const classified = classifyThrownUploadError(
        e,
        e instanceof AvulsoUploadError ? e.stage : "avulso_create"
      );
      alertAvulsoError(classified, () => {
        void handleConfirmar();
      });
    } finally {
      setEnviando(false);
      setStatusEnvio(null);
      submitLockRef.current = false;
    }
  }, [
    identificacao,
    quantidade,
    deferPhotoUpload,
    exigeFoto,
    fotos,
    onConfirm,
    permitirFotos,
    source,
    modoExcepcional,
    motivo,
    camposCfg,
    camposValores,
    draftReady,
    usarLegado,
    schemaIndisponivel,
  ]);

  const handleDescartar = useCallback(() => {
    void clearAvulsoPhotoDraft();
    onClose();
  }, [onClose]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={busy ? undefined : handleDescartar}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <Text style={styles.title}>
              {modoExcepcional ? "Avulso não registrado" : "Lançar Avulso"}
            </Text>

            {schemaIndisponivel ? (
              <Text style={[styles.help, { color: colors.warning || "#B45309", marginBottom: 12 }]}>
                {MSG_SCHEMA_OFFLINE}
              </Text>
            ) : null}

            {modoExcepcional ? (
              <>
                <Text style={[styles.help, { color: colors.warning || "#B45309" }]}>
                  Fora do fluxo normal. Informe o motivo.
                </Text>
                <Text style={styles.label}>Motivo *</Text>
                <TextInput
                  style={[styles.input, { minHeight: 64, textAlignVertical: "top" }]}
                  placeholder="Por que não foi registrado na coleta/entrada?"
                  placeholderTextColor={colors.placeholder}
                  value={motivo}
                  onChangeText={setMotivo}
                  editable={!busy}
                  multiline
                  maxLength={500}
                />
              </>
            ) : null}

            {usarLegado ? (
              <>
                <Text style={styles.label}>Identificação</Text>
                <Text style={styles.help}>{AVULSO_IDENT_AJUDA}</Text>
                <TextInput
                  style={styles.input}
                  placeholder="Ex.: Empresa ABC"
                  placeholderTextColor={colors.placeholder}
                  value={identificacao}
                  onChangeText={setIdentificacao}
                  maxLength={AVULSO_IDENT_MAX}
                  editable={!busy}
                  autoCapitalize="words"
                  autoCorrect={false}
                />
              </>
            ) : null}

            {camposCfg.map((c) => (
              <View key={c.chave}>
                <Text style={styles.label}>
                  {c.label}
                  {c.obrigatorio ? " *" : ""}
                </Text>
                <TextInput
                  style={styles.input}
                  placeholder={c.placeholder || c.label}
                  placeholderTextColor={colors.placeholder}
                  value={camposValores[c.chave] || ""}
                  onChangeText={(t) =>
                    setCamposValores((prev) => ({ ...prev, [c.chave]: t }))
                  }
                  editable={!busy}
                  keyboardType={
                    c.tipo === "numero" || c.tipo === "cep"
                      ? "number-pad"
                      : c.tipo === "telefone"
                        ? "phone-pad"
                        : "default"
                  }
                  autoCapitalize={
                    c.tipo === "primeiro_nome" || c.tipo === "segundo_nome" ? "words" : "none"
                  }
                  maxLength={c.tipo === "cep" ? 9 : undefined}
                />
                {c.tipo_hint ? <Text style={styles.help}>{c.tipo_hint}</Text> : null}
              </View>
            ))}

            {usarLegado ? (
              <>
                <Text style={styles.label}>Quantidade (máx. {AVULSO_QTD_MAX})</Text>
                <TextInput
                  style={styles.input}
                  placeholder="1"
                  placeholderTextColor={colors.placeholder}
                  value={quantidade}
                  onChangeText={setQuantidade}
                  keyboardType="number-pad"
                  maxLength={2}
                  editable={!busy}
                />
              </>
            ) : null}

            {permitirFotos ? <View style={styles.fotoSection}>
              <View style={styles.fotoHeader}>
                <Text style={styles.label}>
                  Imagem{exigeFoto ? "" : " (opcional)"}
                </Text>
                {exigeFoto ? (
                  <Text style={styles.fotoObrigatorio}>Obrigatório</Text>
                ) : (
                  <Text style={styles.fotoOpcional}>até {MAX_FOTOS_AVULSO}</Text>
                )}
              </View>

              {fotos.length > 0 ? (
                <View style={styles.thumbsRow}>
                  {fotos.map((f) => (
                    <View key={f.id} style={styles.thumbWrap}>
                      <Image source={{ uri: f.uri }} style={styles.thumb} resizeMode="cover" />
                      <TouchableOpacity
                        style={styles.thumbRemove}
                        onPress={() => handleRemoverFoto(f.id)}
                        disabled={busy}
                        accessibilityLabel="Remover foto"
                      >
                        <Ionicons name="close" size={14} color="#fff" />
                      </TouchableOpacity>
                    </View>
                  ))}
                </View>
              ) : null}

              {fotos.length < MAX_FOTOS_AVULSO ? (
                <TouchableOpacity
                  style={[styles.btnTirarFoto, busy && styles.btnDisabled]}
                  onPress={() => void handleTirarFoto()}
                  disabled={busy}
                  accessibilityLabel="Tirar foto"
                >
                  {capturando ? (
                    <ActivityIndicator color={colors.primary} size="small" />
                  ) : (
                    <>
                      <Ionicons name="camera" size={20} color={colors.primary} />
                      <Text style={styles.btnTirarFotoText}>
                        {fotos.length === 0 ? "Tirar foto" : "Adicionar foto"}
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              ) : null}
            </View> : null}

            {statusEnvio ? <Text style={styles.statusEnvio}>{statusEnvio}</Text> : null}

            <View style={styles.actions}>
              <TouchableOpacity style={styles.btnCancel} onPress={handleDescartar} disabled={busy}>
                <Text style={styles.btnCancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btnOk, (busy || !draftReady) && styles.btnDisabled]}
                onPress={() => void handleConfirmar()}
                disabled={busy || !draftReady || schemaIndisponivel}
              >
                {enviando || loading ? (
                  <>
                    <ActivityIndicator color={colors.primaryContrast} size="small" />
                    <Text style={styles.btnOkText}>
                      {statusEnvio?.startsWith("Enviando") ? "Enviando..." : "Lançar"}
                    </Text>
                  </>
                ) : (
                  <Text style={styles.btnOkText}>Lançar</Text>
                )}
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
