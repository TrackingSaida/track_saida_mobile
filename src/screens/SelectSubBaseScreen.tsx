import React, { useMemo, useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  FlatList,
} from "react-native";
import { motoboySelectSubBase, normalizeAuthError, rootSelectSubBase } from "../api/auth";
import { useAuthStore } from "../store/authStore";
import { useThemeColors } from "../theme/colors";
import { HeaderBackButton } from "../components/ScreenHeaderBar";
import { offerBiometricAfterLogin } from "../utils/biometricOffer";
import { setRootLastSubBase } from "../services/rootSubBase";
import { saveOrClearCredentials } from "../services/savedCredentials";
import { markCredentialLogin } from "../services/appUpdate/credentialLoginSignal";

type SelectMode = "motoboy" | "root";

type Props = {
  identifier: string;
  password: string;
  subBases: string[];
  mode?: SelectMode;
  onSuccess: () => void;
  onMustChangePassword?: () => void;
  onBack?: () => void;
};

export default function SelectSubBaseScreen({
  identifier,
  password,
  subBases,
  mode = "motoboy",
  onSuccess,
  onMustChangePassword,
  onBack,
}: Props) {
  const setTokens = useAuthStore((s) => s.setTokens);
  const setBiometricEnabled = useAuthStore((s) => s.setBiometricEnabled);
  const colors = useThemeColors();
  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, padding: 24, backgroundColor: colors.background },
        title: { fontSize: 22, fontWeight: "700", marginBottom: 8, color: colors.text },
        subtitle: { fontSize: 14, color: colors.textSecondary, marginBottom: 24 },
        loader: { marginTop: 48 },
        item: {
          backgroundColor: colors.backgroundCard,
          padding: 16,
          borderRadius: 8,
          marginBottom: 12,
          shadowColor: colors.shadowColor,
          shadowOffset: { width: 0, height: 1 },
          shadowOpacity: 0.05,
          shadowRadius: 4,
          elevation: 2,
        },
        itemText: { fontSize: 16, color: colors.text },
      }),
    [colors]
  );
  const [loading, setLoading] = useState(false);

  const handleSelect = async (subBase: string) => {
    setLoading(true);
    try {
      if (mode === "root") {
        const res = await rootSelectSubBase(identifier, password, subBase, true);
        if (res.access_token) {
          await setRootLastSubBase(subBase);
          await saveOrClearCredentials(identifier, password, true);
          await setTokens(res.access_token, null);
          markCredentialLogin();
          if (res.must_change_password && onMustChangePassword) {
            onMustChangePassword();
            return;
          }
          await offerBiometricAfterLogin(setBiometricEnabled, onSuccess);
          return;
        }
        Alert.alert("Erro", "Resposta inválida ao selecionar a base. Tente novamente.");
        return;
      }

      const res = await motoboySelectSubBase(identifier, password, subBase);
      if (res.access_token) {
        await setTokens(res.access_token, res.refresh_token);
        markCredentialLogin();
        if (res.must_change_password && onMustChangePassword) {
          onMustChangePassword();
          return;
        }
        await offerBiometricAfterLogin(setBiometricEnabled, onSuccess);
        return;
      }
      Alert.alert("Erro", "Resposta inválida ao selecionar a base. Tente novamente.");
    } catch (err: unknown) {
      const authErr = normalizeAuthError(err, "Não foi possível selecionar a base. Tente novamente.");
      Alert.alert("Erro", authErr.message || "Não foi possível selecionar a base. Tente novamente.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      {onBack ? (
        <View style={{ marginBottom: 16 }}>
          <HeaderBackButton onPress={onBack} />
        </View>
      ) : null}
      <Text style={styles.title}>Selecione a base</Text>
      <Text style={styles.subtitle}>
        Você possui acesso a mais de uma base. Escolha uma para continuar.
      </Text>
      {loading ? (
        <ActivityIndicator size="large" style={styles.loader} />
      ) : (
        <FlatList
          data={subBases}
          keyExtractor={(item) => item}
          renderItem={({ item }) => (
            <TouchableOpacity
              style={styles.item}
              onPress={() => handleSelect(item)}
              disabled={loading}
            >
              <Text style={styles.itemText}>{item}</Text>
            </TouchableOpacity>
          )}
        />
      )}
    </View>
  );
}
