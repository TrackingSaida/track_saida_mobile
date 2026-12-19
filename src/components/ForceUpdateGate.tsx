import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  BackHandler,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useAuthStore } from "../store/authStore";
import { useThemeStore } from "../store/themeStore";
import { getColors } from "../theme/colors";
import {
  getCredentialLoginSeq,
  subscribeCredentialLogin,
} from "../services/appUpdate/credentialLoginSignal";
import {
  fetchAppVersionPolicy,
  installedAppVersion,
  openPlayStore,
  shouldEnforceAppUpdate,
} from "../services/appUpdate/fetchAppVersionPolicy";
import {
  shouldShowUpdatePrompt,
  updatePromptUserKey,
} from "../services/appUpdate/updatePromptPostpone";
import {
  loadPostponedUserKey,
  savePostponedUserKey,
} from "../services/appUpdate/updatePromptPostponeStore";
import { isUpdateRequired, type AppVersionPolicy } from "../services/appUpdate/versionPolicy";

const UPDATE_TITLE = "Atualização disponível";
const UPDATE_MESSAGE =
  "Há uma nova versão do ROTEVO. Você pode atualizar agora ou continuar e atualizar depois.";

/**
 * Avisa quando a versão instalada está abaixo do piso publicado no backend.
 * Mais tarde libera o uso da versão atual. A pergunta volta no próximo login com credenciais.
 * Sem rede, o uso continua. A última política recebida segue valendo.
 */
export default function ForceUpdateGate() {
  const role = useAuthStore((s) => s.currentUser?.role);
  const currentUser = useAuthStore((s) => s.currentUser);
  const token = useAuthStore((s) => s.token);
  const isLoading = useAuthStore((s) => s.isLoading);
  const theme = useThemeStore((s) => s.theme);
  const colors = getColors(theme);
  const [policy, setPolicy] = useState<AppVersionPolicy | null>(null);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState(false);
  const [postponeReady, setPostponeReady] = useState(false);
  const [postponedAnonymous, setPostponedAnonymous] = useState(false);
  const [postponedUserKey, setPostponedUserKey] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!shouldEnforceAppUpdate()) return;
    const next = await fetchAppVersionPolicy();
    if (next) setPolicy(next);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  useEffect(() => {
    let active = true;
    const seq = getCredentialLoginSeq();
    void loadPostponedUserKey().then((key) => {
      if (!active) return;
      if (getCredentialLoginSeq() === seq) setPostponedUserKey(key);
      setPostponeReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return subscribeCredentialLogin(() => {
      setPostponedAnonymous(false);
      setPostponedUserKey(null);
      void savePostponedUserKey(null);
    });
  }, []);

  useEffect(() => {
    if (isLoading || token) return;
    setPostponedUserKey(null);
    void savePostponedUserKey(null);
  }, [isLoading, token]);

  const installed = installedAppVersion();
  const loggedInUserKey = token ? updatePromptUserKey(currentUser) || "sessao" : null;
  const updateRequired = policy != null && isUpdateRequired(installed, policy, role);
  const visible =
    postponeReady &&
    !isLoading &&
    shouldShowUpdatePrompt({
      updateRequired,
      loggedInUserKey,
      postponedAnonymous,
      postponedUserKey,
    });

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => true);
    return () => sub.remove();
  }, [visible]);

  const onUpdate = async () => {
    setOpening(true);
    setOpenError(false);
    try {
      await openPlayStore(policy?.storeUrl);
    } catch {
      setOpenError(true);
    } finally {
      setOpening(false);
    }
  };

  const onLater = () => {
    if (loggedInUserKey) {
      setPostponedUserKey(loggedInUserKey);
      void savePostponedUserKey(loggedInUserKey);
      return;
    }
    setPostponedAnonymous(true);
  };

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={() => {}} statusBarTranslucent>
      <SafeAreaView
        style={[styles.screen, { backgroundColor: colors.loginGradientStart }]}
        edges={["top", "bottom"]}
      >
        <View style={styles.content}>
          <Text style={styles.title}>{UPDATE_TITLE}</Text>
          <Text style={styles.body}>{UPDATE_MESSAGE}</Text>
          {installed ? <Text style={styles.version}>Versão instalada: {installed}</Text> : null}
          <TouchableOpacity
            style={[styles.button, { backgroundColor: colors.primary }]}
            onPress={() => void onUpdate()}
            disabled={opening}
            accessibilityRole="button"
          >
            {opening ? (
              <ActivityIndicator color={colors.primaryContrast} />
            ) : (
              <Text style={[styles.buttonText, { color: colors.primaryContrast }]}>Atualizar agora</Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.laterButton}
            onPress={onLater}
            disabled={opening}
            accessibilityRole="button"
          >
            <Text style={styles.laterButtonText}>Mais tarde</Text>
          </TouchableOpacity>
          {openError ? (
            <Text style={styles.error}>Não foi possível abrir a loja. Tente de novo.</Text>
          ) : null}
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  title: {
    color: "#fff",
    fontSize: 26,
    fontWeight: "700",
    marginBottom: 12,
  },
  body: {
    color: "rgba(255,255,255,0.92)",
    fontSize: 17,
    lineHeight: 24,
    marginBottom: 12,
  },
  version: {
    color: "rgba(255,255,255,0.7)",
    fontSize: 14,
    marginBottom: 28,
  },
  button: {
    borderRadius: 10,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  buttonText: { fontSize: 17, fontWeight: "700" },
  laterButton: {
    marginTop: 12,
    borderRadius: 10,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.45)",
  },
  laterButtonText: {
    color: "#fff",
    fontSize: 17,
    fontWeight: "700",
  },
  error: {
    color: "#ffd0d0",
    fontSize: 14,
    marginTop: 14,
  },
});
