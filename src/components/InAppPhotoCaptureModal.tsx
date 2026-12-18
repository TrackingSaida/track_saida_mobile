import React, { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  CAMERA_HARDWARE_RELEASE_MS,
  PHOTO_PIPELINE_TIMEOUT_MS,
  PICTURE_SIZE_DISCOVERY_TIMEOUT_MS,
  createPhotoAttemptId,
  normalizePictureSize,
  pickComprovantePictureSize,
  pictureSizeMaxEdge,
} from "../services/photoFlowUtils";
import {
  loadCachedPictureSize,
  saveCachedPictureSize,
} from "../services/comprovantePictureSizeCache";
import {
  persistCapturedPhoto,
  preparePhoto,
} from "../services/deliveryPhotoService";
import { savePendingCaptureUri } from "../services/deliveryPhotoDraft";
import { setRouteTrackingProfile } from "../services/location/locationService";
import { trackBaixaFotoStage } from "../services/telemetry/photoPipelineTelemetry";
import { usePhotoCaptureStore } from "../store/photoCaptureStore";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default function InAppPhotoCaptureModal() {
  const insets = useSafeAreaInsets();
  const active = usePhotoCaptureStore((s) => s.modalVisible);
  const processing = usePhotoCaptureStore((s) => s.processing);
  const complete = usePhotoCaptureStore((s) => s.complete);
  const setProcessing = usePhotoCaptureStore((s) => s.setProcessing);
  const [permission, requestPermission] = useCameraPermissions();
  /** Hardware liberado e CameraView montável. */
  const [mountCamera, setMountCamera] = useState(false);
  /** Disparo liberado: pictureSize aplicado (ou fallback) + onCameraReady. */
  const [shutterReady, setShutterReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [pictureSize, setPictureSizeState] = useState<string | undefined>(undefined);
  const cameraRef = useRef<CameraView>(null);
  const busyRef = useRef(false);
  /** Espelho do pictureSize para onCameraReady (evita closure velha). */
  const pictureSizeRef = useRef<string | undefined>(undefined);
  /** Tamanho recém-aplicado; espera o próximo onCameraReady do rebind. */
  const pendingSizeRef = useRef<string | null>(null);
  const discoveringRef = useRef(false);
  const shutterReadyRef = useRef(false);
  /** pictureSize confirmado por onCameraReady após bind/rebind. */
  const sizeTrustedRef = useRef(false);
  /** Timeout abandonou a espera do rebind — não aplicar pictureSize nesta sessão. */
  const discoveryAbandonedRef = useRef(false);

  const setPictureSize = (size: string | undefined) => {
    pictureSizeRef.current = size;
    setPictureSizeState(size);
  };

  const armShutter = () => {
    if (shutterReadyRef.current) return;
    shutterReadyRef.current = true;
    setShutterReady(true);
  };

  const abandonSizeDiscovery = () => {
    discoveryAbandonedRef.current = true;
    pendingSizeRef.current = null;
    discoveringRef.current = false;
    sizeTrustedRef.current = false;
  };

  useEffect(() => {
    if (!active) {
      setMountCamera(false);
      setShutterReady(false);
      setCapturing(false);
      setPictureSize(undefined);
      busyRef.current = false;
      pendingSizeRef.current = null;
      discoveringRef.current = false;
      shutterReadyRef.current = false;
      sizeTrustedRef.current = false;
      discoveryAbandonedRef.current = false;
      void setRouteTrackingProfile("route");
      return;
    }

    void setRouteTrackingProfile("photo");
    let cancelled = false;

    const boot = async () => {
      const cached = await loadCachedPictureSize();
      if (cancelled) return;
      if (cached) {
        setPictureSize(cached);
      }
      await sleep(CAMERA_HARDWARE_RELEASE_MS);
      if (cancelled) return;
      setMountCamera(true);
    };

    void boot();

    return () => {
      cancelled = true;
      void setRouteTrackingProfile("route");
    };
  }, [active]);

  useEffect(() => {
    if (!active || !mountCamera) return;
    const timer = setTimeout(() => {
      if (shutterReadyRef.current) return;
      // Não espera mais o rebind: libera sem confiar na largura nesta captura.
      abandonSizeDiscovery();
      armShutter();
    }, PICTURE_SIZE_DISCOVERY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [active, mountCamera]);

  useEffect(() => {
    if (!active) return;
    if (permission && !permission.granted && permission.canAskAgain) {
      void requestPermission();
    }
  }, [active, permission, requestPermission]);

  const handleCameraReady = async () => {
    const camera = cameraRef.current;
    if (!camera) return;

    // Rebind após setar pictureSize: tamanho confirmado.
    if (pendingSizeRef.current) {
      if (discoveryAbandonedRef.current) {
        pendingSizeRef.current = null;
        discoveringRef.current = false;
        return;
      }
      pendingSizeRef.current = null;
      discoveringRef.current = false;
      sizeTrustedRef.current = true;
      armShutter();
      return;
    }

    if (discoveryAbandonedRef.current) {
      armShutter();
      return;
    }

    if (discoveringRef.current) return;
    discoveringRef.current = true;

    try {
      const sizes = await camera.getAvailablePictureSizesAsync();
      const chosen = pickComprovantePictureSize(sizes);
      const normalized = chosen ? normalizePictureSize(chosen) : null;

      if (discoveryAbandonedRef.current || shutterReadyRef.current) {
        // Timeout já liberou: só grava cache para a próxima abertura (sem rebind agora).
        if (normalized) void saveCachedPictureSize(normalized);
        discoveringRef.current = false;
        return;
      }

      if (normalized) {
        void saveCachedPictureSize(normalized);
        const applied = pictureSizeRef.current;
        if (applied && applied === normalized) {
          // Cache (ou bind) bate com a lista nativa — confiar e liberar.
          sizeTrustedRef.current = true;
          discoveringRef.current = false;
          armShutter();
          return;
        }
        // Aplicar tamanho validado e esperar o próximo onCameraReady.
        pendingSizeRef.current = normalized;
        setPictureSize(normalized);
        return;
      }
    } catch (e) {
      console.warn("[InAppPhotoCapture] pictureSize indisponível", e);
    }

    discoveringRef.current = false;
    sizeTrustedRef.current = false;
    armShutter();
  };

  const handleCancel = () => {
    if (busyRef.current || processing) return;
    const scope = usePhotoCaptureStore.getState().getCaptureScope();
    const attemptId = scope?.attemptId || createPhotoAttemptId();
    void trackBaixaFotoStage({
      stage: "pipeline_abort",
      attempt_id: attemptId,
      source: "camera",
      kind: scope?.kind,
      id_saida: scope?.idSaida ?? null,
      client_action_id: scope?.clientActionId ?? null,
      flushNow: true,
    });
    complete({ ok: false, reason: "cancel" });
  };

  const handleShutter = async () => {
    if (busyRef.current || capturing || processing || !shutterReady) return;
    const camera = cameraRef.current;
    if (!camera) return;

    const scope = usePhotoCaptureStore.getState().getCaptureScope();
    const attemptId = scope?.attemptId || createPhotoAttemptId();
    const kind = scope?.kind ?? null;
    const idSaida = scope?.idSaida ?? null;
    const clientActionId = scope?.clientActionId ?? null;
    const sizeTrusted = sizeTrustedRef.current;
    const captureMaxEdge = sizeTrusted ? pictureSizeMaxEdge(pictureSizeRef.current) : null;
    const pipelineStarted = Date.now();

    busyRef.current = true;
    setCapturing(true);
    setProcessing(true);

    void trackBaixaFotoStage({
      stage: "shutter_start",
      attempt_id: attemptId,
      source: "camera",
      kind,
      id_saida: idSaida,
      client_action_id: clientActionId,
    });

    const failTimeout = () => {
      void trackBaixaFotoStage({
        stage: "pipeline_timeout",
        attempt_id: attemptId,
        source: "camera",
        kind,
        id_saida: idSaida,
        client_action_id: clientActionId,
        duration_ms: Date.now() - pipelineStarted,
        error_code: "TIMEOUT",
        flushNow: true,
      });
      complete({
        ok: false,
        reason: "timeout",
        message:
          "O processamento da foto demorou mais que o esperado.\nTente novamente.",
        errorCode: "TIMEOUT",
      });
    };

    try {
      const picture = await Promise.race([
        camera.takePictureAsync({
          quality: 0.55,
          exif: false,
          base64: false,
          shutterSound: false,
        }),
        sleep(PHOTO_PIPELINE_TIMEOUT_MS).then(() => {
          throw Object.assign(new Error("timeout"), { name: "PhotoPipelineTimeout" });
        }),
      ]);

      if (!picture?.uri) {
        void trackBaixaFotoStage({
          stage: "capture_fail",
          attempt_id: attemptId,
          source: "camera",
          kind,
          id_saida: idSaida,
          client_action_id: clientActionId,
          duration_ms: Date.now() - pipelineStarted,
          error_code: "EMPTY_URI",
          flushNow: true,
        });
        complete({
          ok: false,
          reason: "error",
          message: "Não foi possível capturar a foto. Tente novamente.",
          errorCode: "EMPTY_URI",
        });
        return;
      }

      const persisted = await persistCapturedPhoto(picture.uri);
      await savePendingCaptureUri(persisted.uri, scope);

      void trackBaixaFotoStage({
        stage: "capture_done",
        attempt_id: attemptId,
        source: "camera",
        kind,
        id_saida: idSaida,
        client_action_id: clientActionId,
        duration_ms: Date.now() - pipelineStarted,
      });

      const remaining = Math.max(
        1_000,
        PHOTO_PIPELINE_TIMEOUT_MS - (Date.now() - pipelineStarted)
      );
      const prepared = await Promise.race([
        preparePhoto(persisted.uri, undefined, {
          attemptId,
          clientActionId,
          kind,
          idSaida,
          source: "camera",
          trackStages: true,
          captureMaxEdge,
          sizeTrusted,
        }),
        sleep(remaining).then(() => {
          throw Object.assign(new Error("timeout"), { name: "PhotoPipelineTimeout" });
        }),
      ]);

      if (prepared.uri !== persisted.uri) {
        await savePendingCaptureUri(prepared.uri, scope);
      }

      complete({ ok: true, photo: prepared });
    } catch (e) {
      if (e instanceof Error && e.name === "PhotoPipelineTimeout") {
        failTimeout();
        return;
      }
      console.warn("[InAppPhotoCapture] falha ao capturar/processar", e);
      void trackBaixaFotoStage({
        stage: "capture_fail",
        attempt_id: attemptId,
        source: "camera",
        kind,
        id_saida: idSaida,
        client_action_id: clientActionId,
        duration_ms: Date.now() - pipelineStarted,
        error_code: "CAPTURE_FAIL",
        flushNow: true,
      });
      complete({
        ok: false,
        reason: "error",
        message: "Não foi possível processar a foto. Tente novamente.",
        errorCode: "CAPTURE_FAIL",
      });
    } finally {
      busyRef.current = false;
      setCapturing(false);
      setProcessing(false);
    }
  };

  const permissionDenied = permission && !permission.granted;
  const busy = capturing || processing;
  const preparingCamera = mountCamera && !shutterReady && !permissionDenied;

  return (
    <Modal
      visible={active}
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={handleCancel}
    >
      <View style={styles.root}>
        {mountCamera && !permissionDenied ? (
          <CameraView
            ref={cameraRef}
            style={StyleSheet.absoluteFill}
            facing="back"
            pictureSize={pictureSize}
            onCameraReady={() => {
              void handleCameraReady();
            }}
          />
        ) : (
          <View style={[StyleSheet.absoluteFill, styles.placeholder]} />
        )}

        <View style={[styles.topBar, { paddingTop: Math.max(12, insets.top) }]}>
          <TouchableOpacity onPress={handleCancel} disabled={busy} style={styles.topBtn}>
            <Text style={styles.topBtnText}>Cancelar</Text>
          </TouchableOpacity>
          <Text style={styles.title}>Foto do comprovante</Text>
          <View style={styles.topBtn} />
        </View>

        {permissionDenied ? (
          <View style={styles.permissionBox}>
            <Text style={styles.permissionText}>Permita o uso da câmera para tirar a foto.</Text>
            <TouchableOpacity style={styles.permissionBtn} onPress={() => void requestPermission()}>
              <Text style={styles.permissionBtnText}>Permitir câmera</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        <View style={[styles.bottomBar, { paddingBottom: Math.max(24, insets.bottom + 12) }]}>
          <Text style={styles.hint}>
            {preparingCamera
              ? "Preparando câmera…"
              : "Aponte para o comprovante e toque no botão"}
          </Text>
          <TouchableOpacity
            style={[styles.shutter, (busy || !shutterReady) && styles.shutterDisabled]}
            onPress={() => void handleShutter()}
            disabled={busy || !shutterReady || !!permissionDenied}
            accessibilityLabel="Tirar foto"
          >
            {busy || preparingCamera ? (
              <ActivityIndicator color="#111" />
            ) : (
              <View style={styles.shutterInner} />
            )}
          </TouchableOpacity>
        </View>

        {processing ? (
          <View style={styles.processingOverlay} pointerEvents="auto">
            <ActivityIndicator size="large" color="#fff" />
            <Text style={styles.processingText}>Processando foto…</Text>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#000" },
  placeholder: { backgroundColor: "#000" },
  topBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  topBtn: { minWidth: 88 },
  topBtnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  title: { color: "#fff", fontSize: 16, fontWeight: "700" },
  permissionBox: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
    zIndex: 3,
  },
  permissionText: { color: "#fff", fontSize: 16, textAlign: "center", marginBottom: 16 },
  permissionBtn: {
    backgroundColor: "#0d6efd",
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 10,
  },
  permissionBtnText: { color: "#fff", fontWeight: "700", fontSize: 16 },
  bottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2,
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.35)",
    paddingTop: 16,
  },
  hint: { color: "#fff", fontSize: 14, marginBottom: 16, textAlign: "center" },
  shutter: {
    width: 74,
    height: 74,
    borderRadius: 37,
    borderWidth: 4,
    borderColor: "#fff",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255,255,255,0.2)",
  },
  shutterDisabled: { opacity: 0.7 },
  shutterInner: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "#fff",
  },
  processingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 10,
    backgroundColor: "rgba(0,0,0,0.72)",
    alignItems: "center",
    justifyContent: "center",
    gap: 14,
  },
  processingText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "700",
  },
});
