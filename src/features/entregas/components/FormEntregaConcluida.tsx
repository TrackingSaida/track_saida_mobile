import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Modal,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Image,
  Alert,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeColors } from "../../../theme/colors";
import { getEntrega, type EntregueBody } from "../api";
import type { MarcacaoEntregaResponse } from "../types";
import { formatCPF, formatRG, unmaskCPF, unmaskRG } from "../utils/formatDocument";
import {
  enqueueEntregueCompletion,
  completeOutboxCamposPendentes,
} from "../../../services/outbox/deliveryOutboxService";
import {
  createClientActionId,
  trackTelemetry,
} from "../../../services/telemetry/telemetryClient";
import {
  takeDeliveryPhoto,
  pickAndPrepareDeliveryPhoto,
  MAX_PHOTOS,
} from "../../../services/deliveryPhotoService";
import { createPhotoAttemptId } from "../../../services/photoFlowUtils";
import { trackBaixaFotoStage } from "../../../services/telemetry/photoPipelineTelemetry";
import {
  clearDeliveryPhotoDraft,
  loadDeliveryPhotoDraftRecord,
  saveDeliveryPhotoDraft,
} from "../../../services/deliveryPhotoDraft";
import {
  canConfirmWithPhotos,
} from "../utils/photoValidationUtils";
import {
  CAMPOS_REGRAS_CARREGAR_MSG,
  missingCamposEntregue,
  resolveCamposLoadState,
  shouldWaitForCamposRules,
  unionCamposObrigatorios,
} from "../utils/camposObrigatoriosUtils";
import { getNetworkState } from "../../../services/outbox/networkStatus";
import { useAuthStore } from "../../../store/authStore";
import { effectiveFotoComprovanteObrigatoria } from "../../../utils/role";

const TIPOS_RECEBEDOR = ["Comprador", "Familiar", "Vizinho", "Porteiro", "Outro"] as const;
const TIPOS_DOCUMENTO = ["RG", "CPF"] as const;

const CAMPO_LABEL: Record<string, string> = {
  foto: "Comprovante (foto)",
  recebedor: "Nome do recebedor",
  tipo_recebedor: "Tipo do recebedor",
  documento: "Número do documento",
  observacao: "Observação",
};

type CampoKey = "foto" | "recebedor" | "tipo_recebedor" | "documento" | "observacao";

function labelCampo(key: CampoKey): string {
  return CAMPO_LABEL[key] || key;
}

function hexToRgba(hex: string, alpha: number): string {
  const normalized = hex.replace("#", "");
  const full = normalized.length === 3 ? normalized.split("").map((c) => c + c).join("") : normalized;
  const value = Number.parseInt(full, 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface FormEntregaConcluidaProps {
  visible: boolean;
  idSaida: number;
  destinatarioPreenchido?: string;
  requiredFields?: string[];
  /** Código do pacote sendo finalizado (ex.: BR257683187244F). */
  codigo?: string;
  /** Quando > 1, exibe banner de lote na mesma parada. */
  batchCount?: number;
  /** Ex.: "Parada 7 de 19". */
  stopLabel?: string;
  onConfirm?: (body: EntregueBody) => Promise<MarcacaoEntregaResponse | void>;
  onClose: () => void;
  /** IDs adicionais no lote (rota) — fotos propagadas a todos. */
  extraIdSaidas?: number[];
  onSuccess: (result?: { marcacao?: MarcacaoEntregaResponse; queued?: boolean }) => void | Promise<void>;
  /** Reenvio a partir da fila: atualiza a ação existente em vez de criar outra. */
  outboxActionId?: string;
  initialPhotos?: string[];
  initialEntregue?: EntregueBody;
}

export default function FormEntregaConcluida({
  visible,
  idSaida,
  destinatarioPreenchido,
  requiredFields = [],
  codigo,
  batchCount = 1,
  stopLabel,
  onConfirm,
  onClose,
  onSuccess,
  extraIdSaidas = [],
  outboxActionId,
  initialPhotos = [],
  initialEntregue,
}: FormEntregaConcluidaProps) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const styles = useMemo(
    () =>
      StyleSheet.create({
        overlay: { flex: 1, justifyContent: "flex-end" },
        backdrop: { flex: 1, backgroundColor: colors.overlay },
        box: {
          backgroundColor: colors.backgroundCard,
          borderTopLeftRadius: 16,
          borderTopRightRadius: 16,
          maxHeight: "85%",
        },
        boxHeader: { paddingHorizontal: 24, paddingTop: 24 },
        scroll: { flexGrow: 0, flexShrink: 1 },
        scrollContent: { paddingHorizontal: 24, paddingBottom: 12 },
        footer: {
          paddingHorizontal: 24,
          paddingTop: 12,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.separator,
          backgroundColor: colors.backgroundCard,
        },
        title: { fontSize: 18, fontWeight: "600", marginBottom: 8, color: colors.text },
        packageBanner: {
          backgroundColor: hexToRgba(colors.primary, 0.08),
          borderWidth: 1,
          borderColor: hexToRgba(colors.primary, 0.2),
          borderRadius: 10,
          padding: 12,
          marginBottom: 12,
        },
        packageCodigo: { fontSize: 16, fontWeight: "800", color: colors.primary, marginBottom: 4 },
        packageMeta: { fontSize: 13, color: colors.textSecondary },
        requiredBanner: {
          backgroundColor: hexToRgba(colors.primary, 0.08),
          borderWidth: 1,
          borderColor: hexToRgba(colors.primary, 0.25),
          borderRadius: 10,
          padding: 12,
          marginBottom: 12,
        },
        requiredBannerTitle: { fontSize: 13, fontWeight: "700", color: colors.text, marginBottom: 4 },
        requiredBannerText: { fontSize: 13, color: colors.textSecondary, lineHeight: 18 },
        labelRow: { flexDirection: "row" as const, alignItems: "center" as const, flexWrap: "wrap" as const, gap: 6, marginTop: 12, marginBottom: 6 },
        label: { fontSize: 14, fontWeight: "600", color: colors.text },
        labelOptional: { fontSize: 12, color: colors.textSecondary, fontWeight: "400" },
        requiredBadge: {
          backgroundColor: hexToRgba(colors.danger, 0.12),
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 6,
        },
        requiredBadgeText: { fontSize: 11, fontWeight: "700", color: colors.danger },
        fieldHint: { fontSize: 12, color: colors.danger, marginTop: 4 },
        input: {
          borderWidth: 1,
          borderColor: colors.inputBorder,
          borderRadius: 8,
          padding: 12,
          fontSize: 16,
          backgroundColor: colors.inputBackground,
          color: colors.text,
        },
        inputError: { borderColor: colors.danger, borderWidth: 2 },
        sectionError: { borderWidth: 2, borderColor: colors.danger, borderRadius: 10, padding: 8 },
        textArea: { minHeight: 80, textAlignVertical: "top" as const },
        opcoesRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
        chip: {
          paddingVertical: 8,
          paddingHorizontal: 14,
          borderRadius: 8,
          backgroundColor: colors.inputBackground,
        },
        chipActive: { backgroundColor: colors.primary },
        chipText: { fontSize: 14, color: colors.text },
        chipTextActive: { color: colors.primaryContrast, fontWeight: "600" },
        errorBox: {
          backgroundColor: hexToRgba(colors.danger, 0.08),
          borderWidth: 1,
          borderColor: hexToRgba(colors.danger, 0.35),
          borderRadius: 10,
          padding: 12,
          marginTop: 12,
        },
        error: { color: colors.danger, fontSize: 14, fontWeight: "600" },
        errorList: { color: colors.danger, fontSize: 13, marginTop: 6, lineHeight: 18 },
        actions: { flexDirection: "row", justifyContent: "flex-end", gap: 12 },
        btnCancel: { minHeight: 44, justifyContent: "center", paddingHorizontal: 20 },
        btnCancelText: { color: colors.textSecondary, fontSize: 16 },
        btnOk: {
          backgroundColor: colors.success,
          paddingHorizontal: 24,
          borderRadius: 8,
          minWidth: 120,
          minHeight: 44,
          alignItems: "center",
          justifyContent: "center",
        },
        btnDisabled: { opacity: 0.7 },
        btnOkText: { color: colors.primaryContrast, fontWeight: "600", fontSize: 16 },
        photoRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8, marginTop: 8 },
        photoWrap: { width: 72, height: 72, borderRadius: 8, overflow: "hidden", backgroundColor: colors.inputBackground },
        photoImg: { width: 72, height: 72 },
        photoRemove: { position: "absolute" as const, top: 4, right: 4, backgroundColor: "rgba(0,0,0,0.6)", borderRadius: 12, padding: 4 },
        photoStatus: { fontSize: 10, color: colors.textSecondary, marginTop: 2, textAlign: "center" as const },
        btnAddPhoto: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, backgroundColor: colors.inputBackground, alignSelf: "flex-start" },
        btnAddPhotoText: { fontSize: 14, color: colors.primary },
      }),
    [colors]
  );
  const [tipoRecebedor, setTipoRecebedor] = useState<string>("Comprador");
  const [nomeRecebedor, setNomeRecebedor] = useState("");
  const [tipoDocumento, setTipoDocumento] = useState<"RG" | "CPF">("RG");
  const [numeroDocumento, setNumeroDocumento] = useState("");
  const [observacao, setObservacao] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missingKeys, setMissingKeys] = useState<Set<CampoKey>>(new Set());
  const [resolvedRequiredFields, setResolvedRequiredFields] = useState<string[]>(
    () => unionCamposObrigatorios(requiredFields)
  );
  const [requiredFieldsReady, setRequiredFieldsReady] = useState(false);
  const [requiredFieldsLoadFailed, setRequiredFieldsLoadFailed] = useState(false);

  const uploadTargets = useMemo(() => {
    const ids = [idSaida, ...(extraIdSaidas || [])].filter((id) => id > 0);
    return [...new Set(ids)];
  }, [idSaida, extraIdSaidas]);
  const uploadTargetsKey = uploadTargets.join(",");
  const requiredFieldsKey = unionCamposObrigatorios(requiredFields).join("|");

  useEffect(() => {
    if (!visible) {
      setRequiredFieldsReady(false);
      setRequiredFieldsLoadFailed(false);
      return;
    }
    const fromProp = unionCamposObrigatorios(requiredFields);
    setResolvedRequiredFields(fromProp);
    setRequiredFieldsLoadFailed(false);
    let cancelled = false;
    void (async () => {
      const net = await getNetworkState();
      const wait = shouldWaitForCamposRules({
        knownFromProp: fromProp,
        online: net.online,
      });
      if (!wait) setRequiredFieldsReady(true);
      if (uploadTargets.length === 0) {
        setRequiredFieldsReady(true);
        return;
      }
      const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
        Promise.race([
          p,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
        ]);
      const fetched = await Promise.all(
        uploadTargets.map((id) =>
          withTimeout(getEntrega(id).catch(() => null), 8000)
        )
      );
      if (cancelled) return;
      const fetchFailed = fetched.some((d) => d == null);
      const fromApi = unionCamposObrigatorios(
        ...fetched.map((d) => d?.campos_obrigatorios_entregue)
      );
      const load = resolveCamposLoadState({
        knownFromProp: fromProp,
        fromApi,
        online: net.online,
        fetchFailed,
      });
      setResolvedRequiredFields(load.fields);
      setRequiredFieldsLoadFailed(load.loadFailed);
      setRequiredFieldsReady(load.ready);
      if (load.loadFailed) setError(CAMPOS_REGRAS_CARREGAR_MSG);
    })();
    return () => {
      cancelled = true;
    };
    // requiredFields/uploadTargets via keys estáveis (evita loop com `|| []`)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keys acima
  }, [visible, idSaida, requiredFieldsKey, uploadTargetsKey]);

  const currentUser = useAuthStore((s) => s.currentUser);
  const required = useMemo(() => {
    const raw = resolvedRequiredFields.map((f) => String(f || "").trim().toLowerCase());
    const fotoOn = effectiveFotoComprovanteObrigatoria(currentUser, raw);
    return new Set(fotoOn ? raw : raw.filter((f) => f !== "foto"));
  }, [resolvedRequiredFields, currentUser]);
  const requiredLabels = useMemo(
    () =>
      [...required]
        .map((f) => labelCampo(f as CampoKey))
        .filter(Boolean),
    [required]
  );
  const hasRequiredRules = required.size > 0;

  const clearMissing = (key: CampoKey) => {
    setMissingKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  type PhotoItem = { uri: string };
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [addingPhoto, setAddingPhoto] = useState(false);
  const [draftReady, setDraftReady] = useState(false);
  const loadedIdSaidaRef = useRef<number | null>(null);
  const clientActionIdRef = useRef<string | null>(null);
  const formOpenedAtRef = useRef<number>(0);
  const formSessionKey = visible ? `open:${idSaida}` : "closed";
  const [activeFormSession, setActiveFormSession] = useState(formSessionKey);
  if (activeFormSession !== formSessionKey) {
    setActiveFormSession(formSessionKey);
    loadedIdSaidaRef.current = null;
    clientActionIdRef.current = null;
    formOpenedAtRef.current = 0;
    setPhotos([]);
    setTipoRecebedor("Comprador");
    setNomeRecebedor(visible ? destinatarioPreenchido?.trim() || "" : "");
    setTipoDocumento("RG");
    setNumeroDocumento("");
    setObservacao("");
    setError(null);
    setMissingKeys(new Set());
    setDraftReady(false);
    setSaving(false);
  }

  useEffect(() => {
    if (!visible) {
      setDraftReady(false);
      loadedIdSaidaRef.current = null;
      clientActionIdRef.current = null;
      formOpenedAtRef.current = 0;
      return;
    }
    const clientActionId = createClientActionId();
    clientActionIdRef.current = clientActionId;
    formOpenedAtRef.current = Date.now();
    void trackTelemetry({
      event_name: "baixa_form_aberto",
      client_action_id: clientActionId,
      id_saida: idSaida,
      props: { kind: "entregue" },
    });
    setError(null);
    setMissingKeys(new Set());
    setPhotos([]);
    setTipoRecebedor("Comprador");
    setNomeRecebedor(destinatarioPreenchido?.trim() || "");
    setTipoDocumento("RG");
    setNumeroDocumento("");
    setObservacao("");
    setDraftReady(false);
    loadedIdSaidaRef.current = null;
    let cancelled = false;
    void (async () => {
      if (outboxActionId) {
        const seedPhotos = (initialPhotos || []).slice(0, MAX_PHOTOS);
        setPhotos(seedPhotos.map((uri) => ({ uri })));
        setTipoRecebedor(initialEntregue?.tipo_recebedor || "Comprador");
        setNomeRecebedor(
          initialEntregue?.nome_recebedor || destinatarioPreenchido?.trim() || ""
        );
        setTipoDocumento(initialEntregue?.tipo_documento === "CPF" ? "CPF" : "RG");
        setNumeroDocumento(initialEntregue?.numero_documento || "");
        setObservacao(initialEntregue?.observacao_entrega || "");
        loadedIdSaidaRef.current = idSaida;
        setDraftReady(true);
        return;
      }
      const draft = await loadDeliveryPhotoDraftRecord("entregue", idSaida);
      if (cancelled) return;
      setPhotos((draft?.photoUris || []).slice(0, MAX_PHOTOS).map((uri) => ({ uri })));
      const fields = draft?.kind === "entregue" ? draft.fields : undefined;
      setTipoRecebedor(fields?.tipoRecebedor || "Comprador");
      setNomeRecebedor(fields?.nomeRecebedor || destinatarioPreenchido?.trim() || "");
      setTipoDocumento(fields?.tipoDocumento || "RG");
      setNumeroDocumento(fields?.numeroDocumento || "");
      setObservacao(fields?.observacao || "");
      loadedIdSaidaRef.current = idSaida;
      setDraftReady(true);
    })();
    return () => {
      cancelled = true;
      loadedIdSaidaRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset só quando abre (visible) ou troca o pedido (idSaida)
  }, [visible, idSaida, outboxActionId]);

  useEffect(() => {
    if (!visible || !draftReady) return;
    if (loadedIdSaidaRef.current !== idSaida) return;
    void saveDeliveryPhotoDraft(
      "entregue",
      idSaida,
      photos.map((p) => p.uri),
      {
        tipoRecebedor,
        nomeRecebedor,
        tipoDocumento,
        numeroDocumento,
        observacao,
      }
    );
  }, [visible, draftReady, idSaida, photos, tipoRecebedor, nomeRecebedor, tipoDocumento, numeroDocumento, observacao]);

  const fotoObrigatoria = effectiveFotoComprovanteObrigatoria(currentUser, resolvedRequiredFields);

  useEffect(() => {
    if (photos.length > 0) clearMissing("foto");
  }, [photos.length]);

  const renderLabel = (text: string, fieldKey: CampoKey, opts?: { optionalHint?: string }) => {
    const isRequired = required.has(fieldKey);
    return (
      <View style={styles.labelRow}>
        <Text style={styles.label}>{text}</Text>
        {isRequired ? (
          <View style={styles.requiredBadge}>
            <Text style={styles.requiredBadgeText}>Obrigatório</Text>
          </View>
        ) : hasRequiredRules ? (
          <Text style={styles.labelOptional}>{opts?.optionalHint ?? "(opcional)"}</Text>
        ) : null}
      </View>
    );
  };

  const handleTipoDocChange = (tipo: "RG" | "CPF") => {
    setTipoDocumento(tipo);
    const raw = tipo === "CPF" ? unmaskCPF(numeroDocumento) : unmaskRG(numeroDocumento);
    setNumeroDocumento(tipo === "CPF" ? formatCPF(raw) : formatRG(raw));
  };

  const handleNumeroDocChange = (text: string) => {
    const formatted = tipoDocumento === "CPF" ? formatCPF(text) : formatRG(text);
    setNumeroDocumento(formatted);
  };

  const attachPreparedPhoto = async (
    uri: string,
    attemptId: string,
    source: "camera" | "gallery"
  ) => {
    if (photos.length >= MAX_PHOTOS) return;
    const next = [...photos, { uri }].slice(0, MAX_PHOTOS);
    setPhotos(next);
    void trackBaixaFotoStage({
      stage: "form_attached",
      attempt_id: attemptId,
      source,
      kind: "entregue",
      id_saida: idSaida,
      client_action_id: clientActionIdRef.current,
    });
    void trackTelemetry({
      event_name: "baixa_foto_capturada",
      client_action_id: clientActionIdRef.current,
      id_saida: idSaida,
      props: { kind: "entregue", photo_count: next.length },
    });
    await saveDeliveryPhotoDraft(
      "entregue",
      idSaida,
      next.map((p) => p.uri),
      {
        tipoRecebedor,
        nomeRecebedor,
        tipoDocumento,
        numeroDocumento,
        observacao,
      }
    );
  };

  const addPhotoFromCamera = async () => {
    if (photos.length >= MAX_PHOTOS || addingPhoto || saving) return;
    const attemptId = createPhotoAttemptId();
    setAddingPhoto(true);
    try {
      await saveDeliveryPhotoDraft(
        "entregue",
        idSaida,
        photos.map((p) => p.uri),
        {
          tipoRecebedor,
          nomeRecebedor,
          tipoDocumento,
          numeroDocumento,
          observacao,
        }
      );
      const result = await takeDeliveryPhoto({
        kind: "entregue",
        idSaida,
        clientActionId: clientActionIdRef.current,
        attemptId,
      });
      if (!result.ok) {
        if (result.reason !== "cancel") {
          Alert.alert("Foto", result.message || "Não foi possível adicionar a foto.");
        }
        return;
      }
      await attachPreparedPhoto(result.photo.uri, attemptId, "camera");
    } catch (e) {
      Alert.alert("Erro", (e as Error)?.message || "Não foi possível adicionar a foto.");
    } finally {
      setAddingPhoto(false);
    }
  };

  const addPhotoFromGallery = async () => {
    if (photos.length >= MAX_PHOTOS || addingPhoto || saving) return;
    const attemptId = createPhotoAttemptId();
    setAddingPhoto(true);
    try {
      await saveDeliveryPhotoDraft(
        "entregue",
        idSaida,
        photos.map((p) => p.uri),
        {
          tipoRecebedor,
          nomeRecebedor,
          tipoDocumento,
          numeroDocumento,
          observacao,
        }
      );
      const result = await pickAndPrepareDeliveryPhoto({
        indexHint: photos.length,
        kind: "entregue",
        idSaida,
        clientActionId: clientActionIdRef.current,
        attemptId,
      });
      if (!result.ok) {
        if (result.reason !== "cancel") {
          Alert.alert("Foto", result.message || "Não foi possível adicionar a foto.");
        }
        return;
      }
      await attachPreparedPhoto(result.photo.uri, attemptId, "gallery");
    } catch (e) {
      Alert.alert("Erro", (e as Error)?.message || "Não foi possível adicionar a foto.");
    } finally {
      setAddingPhoto(false);
    }
  };

  const removePhoto = (index: number) => {
    setPhotos((prev) => prev.filter((_, i) => i !== index));
  };

  const handleConfirmar = async () => {
    setError(null);
    if (!requiredFieldsReady) {
      setError(
        requiredFieldsLoadFailed
          ? CAMPOS_REGRAS_CARREGAR_MSG
          : "Carregando regras do pedido. Aguarde um instante."
      );
      return;
    }
    const missingList = missingCamposEntregue(required, {
      photosCount: photos.length,
      nomeRecebedor,
      tipoRecebedor,
      numeroDocumento,
      observacao,
    });
    const missingSet = new Set(missingList as CampoKey[]);
    const photoCheck = canConfirmWithPhotos(photos, fotoObrigatoria);
    if (!photoCheck.ok) missingSet.add("foto");
    const net = await getNetworkState();
    const mustFillNow =
      Boolean(outboxActionId) || (net.online && !requiredFieldsLoadFailed);
    if (mustFillNow && missingSet.size) {
      setMissingKeys(missingSet);
      setError(
        missingSet.has("foto")
          ? photoCheck.reason || "Adicione pelo menos uma foto de comprovante."
          : "Preencha os campos obrigatórios destacados abaixo."
      );
      return;
    }
    setMissingKeys(new Set());
    const clientActionId = clientActionIdRef.current || createClientActionId();
    clientActionIdRef.current = clientActionId;
    void trackTelemetry({
      event_name: "baixa_confirm_tap",
      client_action_id: clientActionId,
      id_saida: idSaida,
      duration_ms: formOpenedAtRef.current
        ? Math.max(0, Date.now() - formOpenedAtRef.current)
        : null,
      props: { kind: "entregue", photo_count: photos.length },
    });
    setSaving(true);
    try {
      const body: EntregueBody = {
        tipo_recebedor: tipoRecebedor || undefined,
        nome_recebedor: nomeRecebedor.trim() || undefined,
        tipo_documento: tipoDocumento || undefined,
        numero_documento:
          numeroDocumento.trim() ? (tipoDocumento === "CPF" ? unmaskCPF(numeroDocumento) : unmaskRG(numeroDocumento)) : undefined,
        observacao_entrega: observacao.trim() || undefined,
      };
      const photoUris = photos.map((p) => p.uri);
      const requiredCampos = [...required];
      const camposPendentes = missingSet.size > 0;
      if (outboxActionId) {
        await completeOutboxCamposPendentes({
          actionId: outboxActionId,
          kind: "entregue",
          body,
          photoUris,
          requiredCampos,
        });
        await clearDeliveryPhotoDraft("entregue", idSaida);
        onClose();
        try {
          await onSuccess({ queued: true });
        } catch (uiErr) {
          console.warn("[FormEntregaConcluida] pós-sucesso falhou após marcar local", uiErr);
        }
        return;
      }
      const result = await enqueueEntregueCompletion({
        idSaidas: uploadTargets,
        body,
        photoUris,
        fotoObrigatoria,
        clientActionId,
        codigo,
        requiredCampos,
        camposPendentes,
      });
      let marcacao = result.marcacao;
      if (!marcacao && onConfirm && !result.queued) {
        marcacao = (await onConfirm(body)) ?? undefined;
      }
      await clearDeliveryPhotoDraft("entregue", idSaida);
      // Fecha o formulário antes do pós-sucesso (UI). Se o sheet da próxima falhar,
      // o pedido já está marcado localmente — não pode aparecer como erro de marcação.
      onClose();
      try {
        await onSuccess({ marcacao, queued: result.queued });
      } catch (uiErr) {
        console.warn("[FormEntregaConcluida] pós-sucesso falhou após marcar local", uiErr);
      }
    } catch (e: unknown) {
      const detail =
        e && typeof e === "object" && "response" in e
          ? (e as { response?: { data?: { detail?: string | { message?: string; campos_faltantes?: string[] } } } })
              .response?.data?.detail
          : null;
      if (detail && typeof detail === "object") {
        const code = (detail as { code?: string }).code;
        if (code === "STATUS_FINALIZADO") {
          setError(
            typeof detail.message === "string"
              ? detail.message
              : "Pedido já está finalizado."
          );
        } else {
          const faltantes = (detail.campos_faltantes || [])
            .map((f) => String(f || "").trim().toLowerCase() as CampoKey)
            .filter((f) => f in CAMPO_LABEL);
          if (faltantes.length) setMissingKeys(new Set(faltantes));
          setError(
            typeof detail.message === "string"
              ? detail.message
              : "Preencha os campos obrigatórios destacados abaixo."
          );
        }
      } else if (typeof detail === "string") {
        setError(detail);
      } else if (e instanceof Error && e.message.trim()) {
        setError(e.message);
      } else {
        setError("Erro ao marcar como entregue. Verifique a conexão e tente novamente.");
      }
    } finally {
      setSaving(false);
    }
  };

  const canAddPhoto = photos.length < MAX_PHOTOS;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <TouchableOpacity style={styles.backdrop} activeOpacity={1} onPress={onClose} />
        <View style={styles.box}>
          <View style={styles.boxHeader}>
            <Text style={styles.title}>Dados do recebedor</Text>
            {codigo ? (
              <View style={styles.packageBanner}>
                <Text style={styles.packageCodigo}>Pacote: {codigo}</Text>
                {stopLabel ? <Text style={styles.packageMeta}>{stopLabel}</Text> : null}
                {batchCount > 1 ? (
                  <Text style={styles.packageMeta}>
                    Aplicará a {batchCount} pacotes desta parada
                  </Text>
                ) : null}
              </View>
            ) : null}
            {hasRequiredRules ? (
              <View style={styles.requiredBanner}>
                <Text style={styles.requiredBannerTitle}>Campos obrigatórios neste pedido</Text>
                <Text style={styles.requiredBannerText}>{requiredLabels.join(" • ")}</Text>
              </View>
            ) : null}
          </View>
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {renderLabel("Tipo do recebedor", "tipo_recebedor")}
            <View style={[styles.opcoesRow, missingKeys.has("tipo_recebedor") && styles.sectionError]}>
              {TIPOS_RECEBEDOR.map((op) => (
                <TouchableOpacity
                  key={op}
                  style={[styles.chip, tipoRecebedor === op && styles.chipActive]}
                  onPress={() => {
                    if (tipoRecebedor !== op) {
                      setTipoRecebedor(op);
                      setNomeRecebedor("");
                    }
                    clearMissing("tipo_recebedor");
                  }}
                >
                  <Text style={[styles.chipText, tipoRecebedor === op && styles.chipTextActive]}>{op}</Text>
                </TouchableOpacity>
              ))}
            </View>
            {missingKeys.has("tipo_recebedor") ? (
              <Text style={styles.fieldHint}>Selecione o tipo do recebedor.</Text>
            ) : null}

            {renderLabel("Nome do recebedor", "recebedor")}
            <TextInput
              style={[styles.input, missingKeys.has("recebedor") && styles.inputError]}
              value={nomeRecebedor}
              onChangeText={(v) => {
                setNomeRecebedor(v);
                clearMissing("recebedor");
              }}
              placeholder="Nome de quem recebeu"
              placeholderTextColor={colors.placeholder}
            />
            {missingKeys.has("recebedor") ? (
              <Text style={styles.fieldHint}>Informe o nome de quem recebeu o pedido.</Text>
            ) : null}

            <View style={styles.labelRow}>
              <Text style={styles.label}>Tipo do documento</Text>
              {!required.has("documento") && hasRequiredRules ? (
                <Text style={styles.labelOptional}>(opcional)</Text>
              ) : null}
            </View>
            <View style={styles.opcoesRow}>
              {TIPOS_DOCUMENTO.map((op) => (
                <TouchableOpacity
                  key={op}
                  style={[styles.chip, tipoDocumento === op && styles.chipActive]}
                  onPress={() => handleTipoDocChange(op)}
                >
                  <Text style={[styles.chipText, tipoDocumento === op && styles.chipTextActive]}>{op}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {renderLabel("Número do documento", "documento")}
            <TextInput
              style={[styles.input, missingKeys.has("documento") && styles.inputError]}
              value={numeroDocumento}
              onChangeText={(text) => {
                handleNumeroDocChange(text);
                clearMissing("documento");
              }}
              placeholder={tipoDocumento === "CPF" ? "000.000.000-00" : "00.000.000-0"}
              placeholderTextColor={colors.placeholder}
              keyboardType={tipoDocumento === "CPF" ? "numeric" : "default"}
            />
            {missingKeys.has("documento") ? (
              <Text style={styles.fieldHint}>Informe o número do documento.</Text>
            ) : null}

            {renderLabel(
              fotoObrigatoria
                ? "Comprovante (1 obrigatória, até 3 opcionais)"
                : `Comprovante (até ${MAX_PHOTOS} fotos)`,
              "foto"
            )}
            <View style={[styles.photoRow, missingKeys.has("foto") && styles.sectionError]}>
              {photos.map((p, idx) => (
                <View key={idx} style={styles.photoWrap}>
                  <Image source={{ uri: p.uri }} style={styles.photoImg} resizeMode="cover" />
                  <TouchableOpacity
                    style={styles.photoRemove}
                    onPress={() => removePhoto(idx)}
                    disabled={saving}
                  >
                    <Text style={{ color: "#fff", fontSize: 12 }}>✕</Text>
                  </TouchableOpacity>
                </View>
              ))}
              {canAddPhoto && (
                <>
                  <TouchableOpacity
                    style={styles.btnAddPhoto}
                    onPress={() => void addPhotoFromCamera()}
                    disabled={saving || addingPhoto}
                  >
                    <Text style={styles.btnAddPhotoText}>+ Tirar foto</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.btnAddPhoto}
                    onPress={() => void addPhotoFromGallery()}
                    disabled={saving || addingPhoto}
                  >
                    <Text style={styles.btnAddPhotoText}>Galeria</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
            {addingPhoto ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 }}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={styles.fieldHint}>Processando foto…</Text>
              </View>
            ) : null}
            {missingKeys.has("foto") ? (
              <Text style={styles.fieldHint}>Adicione pelo menos uma foto de comprovante.</Text>
            ) : null}

            {renderLabel("Observação", "observacao")}
            <TextInput
              style={[styles.input, styles.textArea, missingKeys.has("observacao") && styles.inputError]}
              value={observacao}
              onChangeText={(v) => {
                setObservacao(v);
                clearMissing("observacao");
              }}
              placeholder="Observação da entrega"
              placeholderTextColor={colors.placeholder}
              multiline
              numberOfLines={3}
            />
            {missingKeys.has("observacao") ? (
              <Text style={styles.fieldHint}>Informe a observação da entrega.</Text>
            ) : null}

            {error ? (
              <View style={styles.errorBox}>
                <Text style={styles.error}>{error}</Text>
                {missingKeys.size > 0 ? (
                  <Text style={styles.errorList}>
                    {Array.from(missingKeys)
                      .map((k) => `• ${labelCampo(k)}`)
                      .join("\n")}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </ScrollView>
          <View style={[styles.footer, { paddingBottom: Math.max(16, insets.bottom + 12) }]}>
            <View style={styles.actions}>
              <TouchableOpacity style={styles.btnCancel} onPress={onClose} disabled={saving}>
                <Text style={styles.btnCancelText}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btnOk, (saving || !requiredFieldsReady) && styles.btnDisabled]}
                onPress={handleConfirmar}
                disabled={saving || !requiredFieldsReady}
              >
                {saving || (!requiredFieldsReady && !requiredFieldsLoadFailed) ? (
                  <ActivityIndicator color={colors.primaryContrast} size="small" />
                ) : (
                  <Text style={styles.btnOkText}>Confirmar</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
