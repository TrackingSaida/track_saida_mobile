import React, { useMemo, useState, useEffect, useCallback } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
} from "react-native";
import * as LocalAuthentication from "expo-local-authentication";
import Constants from "expo-constants";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useThemeStore, type ThemeMode } from "../store/themeStore";
import { useAuthStore } from "../store/authStore";
import { useMotoboyPrefsStore } from "../store/motoboyPrefsStore";
import { useThemeColors } from "../theme/colors";
import ScreenHeaderBar from "../components/ScreenHeaderBar";
import {
  getBiometricEnabled,
  type PrepararRotaMomento,
  type RotaOrigemDestinoModo,
} from "../services/settingsService";
import SettingsSection from "../components/settings/SettingsSection";
import SettingsToggleRow from "../components/settings/SettingsToggleRow";
import SettingsValueRow from "../components/settings/SettingsValueRow";
import SettingsChoiceSheet from "../components/settings/SettingsChoiceSheet";
import { isMotoboyRole, isStaffEntregaRole, isStaffOperacaoRole } from "../utils/role";
import type { MaisStackParamList } from "./MaisScreen";
import {
  clearSearchCityCaches,
  resolveCityFromGps,
  resolveSearchCityDefaults,
} from "../features/entregas/utils/resolveSearchCityDefaults";
import { getNotifPrefs, patchNotifPrefs, type NotifPrefs } from "../services/push/pushApi";
import * as Clipboard from "expo-clipboard";
import * as Updates from "expo-updates";
import { forceOtaUpdate, otaSupportMeta } from "../services/appUpdate/forceOtaUpdate";
import { API_BASE_URL, IS_HOMOL_APP } from "../config/api";

type Props = NativeStackScreenProps<MaisStackParamList, "Configuracoes">;

const ORIGEM_DESTINO_OPTIONS: {
  value: RotaOrigemDestinoModo;
  label: string;
  description: string;
}[] = [
  {
    value: "nunca",
    label: "Nunca",
    description: "Gera a rota direto, sem origem nem destino.",
  },
  {
    value: "perguntar",
    label: "Perguntar",
    description: "Pergunta a cada vez antes de gerar a rota.",
  },
  {
    value: "sempre",
    label: "Sempre",
    description: "Abre o destino automaticamente ao gerar a rota.",
  },
];

const PREPARAR_MOMENTO_OPTIONS: {
  value: PrepararRotaMomento;
  label: string;
  description: string;
}[] = [
  {
    value: "durante_bipagem",
    label: "Durante a leitura",
    description: "Pede o endereço logo após cada bip.",
  },
  {
    value: "ao_encerrar",
    label: "Ao encerrar",
    description: "Prepara a rota depois de começar a entrega.",
  },
];

function labelOrigemDestino(mode: RotaOrigemDestinoModo): string {
  return ORIGEM_DESTINO_OPTIONS.find((o) => o.value === mode)?.label ?? "Nunca";
}

function labelPrepararMomento(mode: PrepararRotaMomento): string {
  return PREPARAR_MOMENTO_OPTIONS.find((o) => o.value === mode)?.label ?? "Ao encerrar";
}

/** Declaração em destaque (foreground) antes do prompt do sistema. Não usar o texto de BACKGROUND. */
const FOREGROUND_CITY_DISCLOSURE_TITLE = "Localização da cidade";
const FOREGROUND_CITY_DISCLOSURE_BODY =
  "O ROTEVO usa sua localização atual para detectar a cidade da busca de endereço, somente enquanto o aplicativo está aberto.\n\n" +
  "Esta função não acompanha a rota em segundo plano e esses dados não são utilizados para publicidade.";

function confirmForegroundCityDisclosure(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(FOREGROUND_CITY_DISCLOSURE_TITLE, FOREGROUND_CITY_DISCLOSURE_BODY, [
      { text: "Agora não", style: "cancel", onPress: () => resolve(false) },
      { text: "Continuar", onPress: () => resolve(true) },
    ]);
  });
}

const APP_VERSION =
  Constants.expoConfig?.version ??
  (typeof Constants.nativeAppVersion === "string" ? Constants.nativeAppVersion : null) ??
  "1.4.0";

export default function ConfiguracoesScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const theme = useThemeStore((s) => s.theme);
  const setTheme = useThemeStore((s) => s.setTheme);
  const setBiometricEnabled = useAuthStore((s) => s.setBiometricEnabled);
  const role = useAuthStore((s) => s.currentUser?.role);
  const somenteHojePendentes = useMotoboyPrefsStore((s) => s.somenteHojePendentes);
  const setSomenteHojePendentes = useMotoboyPrefsStore((s) => s.setSomenteHojePendentes);
  const roteirizacaoHabilitada = useMotoboyPrefsStore((s) => s.roteirizacaoHabilitada);
  const setRoteirizacaoHabilitada = useMotoboyPrefsStore((s) => s.setRoteirizacaoHabilitada);
  const prepararRotaMomento = useMotoboyPrefsStore((s) => s.prepararRotaMomento);
  const setPrepararRotaMomento = useMotoboyPrefsStore((s) => s.setPrepararRotaMomento);
  const rotaOrigemDestinoModo = useMotoboyPrefsStore((s) => s.rotaOrigemDestinoModo);
  const setRotaOrigemDestinoModo = useMotoboyPrefsStore((s) => s.setRotaOrigemDestinoModo);
  const cidadePadrao = useMotoboyPrefsStore((s) => s.cidadePadrao);
  const estadoPadrao = useMotoboyPrefsStore((s) => s.estadoPadrao);
  const setCidadePadrao = useMotoboyPrefsStore((s) => s.setCidadePadrao);
  const colors = useThemeColors();
  const loadForCurrentUser = useMotoboyPrefsStore((s) => s.loadForCurrentUser);
  const showOperacao = isMotoboyRole(role) || isStaffEntregaRole(role);
  const showStaffNotif = isStaffOperacaoRole(role);
  const [biometricEnabled, setBiometricEnabledLocal] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notifPrefs, setNotifPrefs] = useState<NotifPrefs | null>(null);
  const [cidadeDraft, setCidadeDraft] = useState(cidadePadrao);
  const [estadoDraft, setEstadoDraft] = useState(estadoPadrao || "SP");
  const [gpsCityLabel, setGpsCityLabel] = useState<string>("Detectando…");
  const [origemDestinoSheetOpen, setOrigemDestinoSheetOpen] = useState(false);
  const [prepararMomentoSheetOpen, setPrepararMomentoSheetOpen] = useState(false);

  useEffect(() => {
    getBiometricEnabled().then((enabled) => setBiometricEnabledLocal(enabled));
  }, []);

  useEffect(() => {
    if (!showOperacao) return;
    void loadForCurrentUser();
  }, [showOperacao, loadForCurrentUser]);

  useEffect(() => {
    void getNotifPrefs()
      .then(setNotifPrefs)
      .catch(() => setNotifPrefs(null));
  }, []);

  useEffect(() => {
    setCidadeDraft(cidadePadrao);
    setEstadoDraft(estadoPadrao || "SP");
  }, [cidadePadrao, estadoPadrao]);

  useEffect(() => {
    if (!showOperacao) return;
    let cancelled = false;
    void (async () => {
      clearSearchCityCaches();
      const gps = await resolveCityFromGps({ forceRefresh: true });
      const resolved = await resolveSearchCityDefaults({
        cidadePadrao: cidadePadrao || undefined,
        estadoPadrao: estadoPadrao || undefined,
        forceRefresh: true,
      });
      if (cancelled) return;
      if (gps?.cidade) {
        setGpsCityLabel(`${gps.cidade}${gps.estado ? `/${gps.estado}` : ""}`);
      } else {
        setGpsCityLabel("Não foi possível detectar (ative a localização)");
      }
      if (!cidadePadrao && resolved.source === "gps" && resolved.cidade) {
        // só atualiza o rótulo; não grava preferência automática
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showOperacao, cidadePadrao, estadoPadrao]);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { padding: 16, paddingBottom: 32 },
        themeOption: {
          flexDirection: "row",
          alignItems: "center",
          paddingVertical: 12,
          paddingHorizontal: 16,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.separator,
        },
        themeOptionLast: { borderBottomWidth: 0 },
        themeRadio: {
          width: 20,
          height: 20,
          borderRadius: 10,
          borderWidth: 2,
          borderColor: colors.separator,
          marginRight: 12,
          alignItems: "center",
          justifyContent: "center",
        },
        themeRadioActive: { borderColor: colors.primary },
        themeRadioDot: {
          width: 10,
          height: 10,
          borderRadius: 5,
          backgroundColor: colors.primary,
        },
        themeOptionText: { fontSize: 15, color: colors.text, fontWeight: "500", flex: 1 },
        themeOptionTextActive: { fontWeight: "700", color: colors.text },
        aboutRow: {
          paddingVertical: 12,
          paddingHorizontal: 16,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.separator,
        },
        aboutRowLast: { borderBottomWidth: 0 },
        aboutLabel: { fontSize: 13, color: colors.textSecondary, marginBottom: 2 },
        aboutValue: { fontSize: 15, fontWeight: "600", color: colors.text },
        aboutValueMono: {
          fontSize: 12,
          fontWeight: "600",
          color: colors.text,
          fontFamily: "monospace",
          lineHeight: 17,
        },
        aboutHint: { fontSize: 12, color: colors.textSecondary, marginTop: 4 },
        cityHelp: {
          fontSize: 13,
          color: colors.textSecondary,
          lineHeight: 18,
          paddingHorizontal: 16,
          paddingTop: 12,
          paddingBottom: 8,
        },
        cityGps: {
          fontSize: 13,
          color: colors.text,
          fontWeight: "600",
          paddingHorizontal: 16,
          paddingBottom: 10,
        },
        cityInputRow: {
          paddingHorizontal: 16,
          paddingBottom: 10,
          gap: 8,
        },
        cityInput: {
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.inputBackground,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          fontSize: 15,
          color: colors.text,
        },
        cityActions: {
          flexDirection: "row",
          gap: 10,
          paddingHorizontal: 16,
          paddingBottom: 14,
        },
        cityBtn: {
          flex: 1,
          borderRadius: 10,
          paddingVertical: 12,
          alignItems: "center",
          backgroundColor: colors.primary,
        },
        cityBtnSecondary: {
          backgroundColor: colors.backgroundCard,
          borderWidth: 1,
          borderColor: colors.inputBorder,
        },
        cityBtnText: { fontSize: 14, fontWeight: "700", color: colors.primaryContrast },
        cityBtnTextSecondary: { fontSize: 14, fontWeight: "700", color: colors.text },
        otaActions: {
          paddingHorizontal: 16,
          paddingBottom: 14,
          paddingTop: 4,
          gap: 8,
        },
        otaBtn: {
          borderRadius: 10,
          paddingVertical: 12,
          alignItems: "center",
          backgroundColor: colors.primary,
        },
        otaBtnText: { fontSize: 14, fontWeight: "700", color: colors.primaryContrast },
        otaMeta: { fontSize: 12, color: colors.textSecondary, lineHeight: 16 },
        savingOverlay: {
          position: "absolute",
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: colors.overlay,
          alignItems: "center",
          justifyContent: "center",
          zIndex: 20,
        },
      }),
    [colors]
  );

  const runWithSave = useCallback(async (action: () => Promise<void>) => {
    setSaving(true);
    try {
      await action();
    } catch {
      Alert.alert("Erro", "Não foi possível salvar a configuração. Tente novamente.");
    } finally {
      setSaving(false);
    }
  }, []);

  const handleSelectTheme = async (mode: ThemeMode) => {
    if (mode === theme) return;
    await runWithSave(() => setTheme(mode));
  };

  const handleBuscarAtualizacao = async () => {
    setSaving(true);
    try {
      const result = await forceOtaUpdate();
      if (result.status === "up_to_date") {
        Alert.alert("Atualização", "Você já está na versão mais recente.");
        return;
      }
      Alert.alert(
        "Atualização baixada",
        "Atualização baixada com sucesso. O app será reiniciado.",
        [
          {
            text: "OK",
            onPress: () => {
              void Updates.reloadAsync().catch(() => {
                Alert.alert(
                  "Reinício pendente",
                  "Feche e abra o app para aplicar a atualização."
                );
              });
            },
          },
        ]
      );
    } catch (e) {
      const msg =
        e instanceof Error && e.message.trim()
          ? e.message
          : "Não foi possível atualizar. Tente novamente.";
      Alert.alert("Não foi possível atualizar", msg);
    } finally {
      setSaving(false);
    }
  };

  const handleCopyOtaUpdateId = useCallback(async (updateId: string) => {
    try {
      await Clipboard.setStringAsync(updateId);
      Alert.alert("Copiado", "ID da OTA copiado.");
    } catch {
      Alert.alert("Erro", "Não foi possível copiar o ID da OTA.");
    }
  }, []);

  const formatOtaCreatedAt = useCallback((iso: string | null): string | null => {
    if (!iso) return null;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return null;
    try {
      return d.toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  }, []);

  const handleBiometricToggle = async (value: boolean) => {
    if (value) {
      const [compatible, enrolled] = await Promise.all([
        LocalAuthentication.hasHardwareAsync(),
        LocalAuthentication.isEnrolledAsync(),
      ]);
      if (!compatible || !enrolled) {
        Alert.alert(
          "Biometria indisponível",
          "Configure impressão digital ou Face ID no dispositivo para usar login por biometria."
        );
        return;
      }
    }
    await runWithSave(async () => {
      await setBiometricEnabled(value);
      setBiometricEnabledLocal(value);
    });
  };

  const handleSomenteHojeToggle = async (value: boolean) => {
    await runWithSave(() => setSomenteHojePendentes(value));
  };

  const handleRoteirizacaoToggle = async (value: boolean) => {
    if (value && !roteirizacaoHabilitada) {
      Alert.alert(
        "Preparação de Rota",
        "A Preparação de Rota permite organizar, otimizar e acompanhar a execução das entregas.\n\n" +
          "Durante uma rota ativa, o ROTEVO utiliza sua localização para manter o acompanhamento da rota, inclusive quando o aplicativo está fechado ou não está em uso.\n\n" +
          "A permissão de localização será solicitada somente quando você iniciar uma rota.",
        [
          {
            text: "Entendi",
            onPress: () => {
              void runWithSave(() => setRoteirizacaoHabilitada(true));
            },
          },
        ]
      );
      return;
    }
    await runWithSave(() => setRoteirizacaoHabilitada(value));
  };

  const handleSaveCidadeForcada = async () => {
    const cidade = cidadeDraft.trim();
    const estado = (estadoDraft.trim() || "SP").toUpperCase().slice(0, 2);
    if (!cidade) {
      Alert.alert("Cidade", "Informe a cidade ou use a localização automática.");
      return;
    }
    await runWithSave(async () => {
      await setCidadePadrao(cidade, estado);
      clearSearchCityCaches();
    });
    Alert.alert("Salvo", "A busca de endereço vai priorizar esta cidade.");
  };

  const handleUsarLocalizacao = async () => {
    const Location = await import("expo-location");
    const { status } = await Location.getForegroundPermissionsAsync();
    if (status !== "granted") {
      const accepted = await confirmForegroundCityDisclosure();
      if (!accepted) return;
    }

    await runWithSave(async () => {
      clearSearchCityCaches();
      const gps = await resolveCityFromGps({ forceRefresh: true, requestPermission: true });
      if (gps?.cidade) {
        const label = `${gps.cidade}${gps.estado ? `/${gps.estado}` : ""}`;
        await setCidadePadrao("", gps.estado || estadoPadrao || "SP");
        setGpsCityLabel(label);
        setCidadeDraft("");
        Alert.alert("Localização", `Cidade detectada: ${label}`);
      } else {
        Alert.alert(
          "Localização",
          "Não foi possível detectar a cidade. Permita o acesso à localização enquanto usa o app e tente de novo."
        );
      }
    });
  };

  const renderThemeOption = (mode: ThemeMode, label: string, isLast = false) => {
    const active = theme === mode;
    return (
      <TouchableOpacity
        key={mode}
        style={[styles.themeOption, isLast && styles.themeOptionLast]}
        onPress={() => void handleSelectTheme(mode)}
        activeOpacity={0.7}
        disabled={saving}
      >
        <View style={[styles.themeRadio, active && styles.themeRadioActive]}>
          {active ? <View style={styles.themeRadioDot} /> : null}
        </View>
        <Text style={[styles.themeOptionText, active && styles.themeOptionTextActive]}>{label}</Text>
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Configurações"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
      />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <SettingsSection title="Aparência">
          {renderThemeOption("light", "Modo Claro")}
          {renderThemeOption("dark", "Modo Escuro", true)}
        </SettingsSection>

        <SettingsSection title="Segurança">
          <SettingsToggleRow
            label="Login por biometria"
            description="Utilizar biometria para acessar o aplicativo."
            value={biometricEnabled}
            onValueChange={(value) => void handleBiometricToggle(value)}
            disabled={saving}
            isLast
          />
        </SettingsSection>

        {notifPrefs && showStaffNotif ? (
          <SettingsSection title="Notificações">
            <SettingsToggleRow
              label="Reconferência de saídas"
              description="Avisar quando um motoboy precisar de reconferência."
              value={notifPrefs.reconferir_saida}
              onValueChange={(value) =>
                void runWithSave(async () => {
                  setNotifPrefs(await patchNotifPrefs({ reconferir_saida: value }));
                })
              }
              disabled={saving}
              isLast
            />
          </SettingsSection>
        ) : null}

        {showOperacao ? (
          <>
            <SettingsSection title="Operação">
              <SettingsToggleRow
                label="Mostrar apenas pedidos de hoje"
                description="Exibir apenas entregas previstas para o dia atual."
                value={somenteHojePendentes}
                onValueChange={(value) => void handleSomenteHojeToggle(value)}
                disabled={saving}
              />
              <SettingsToggleRow
                label="Habilitar preparação de rota"
                description="Exibe recursos para organizar, agrupar e otimizar entregas em rotas."
                value={roteirizacaoHabilitada}
                onValueChange={(value) => void handleRoteirizacaoToggle(value)}
                disabled={saving}
                isLast={!roteirizacaoHabilitada}
              />
              {roteirizacaoHabilitada ? (
                <SettingsValueRow
                  label="Origem e destino"
                  description="Se a rota sai do seu local e termina na sua casa."
                  value={labelOrigemDestino(rotaOrigemDestinoModo)}
                  onPress={() => setOrigemDestinoSheetOpen(true)}
                  disabled={saving}
                />
              ) : null}
              {roteirizacaoHabilitada ? (
                <SettingsValueRow
                  label="Quando preparar"
                  description="Momento em que o app pede endereço e monta a rota."
                  value={labelPrepararMomento(prepararRotaMomento)}
                  onPress={() => setPrepararMomentoSheetOpen(true)}
                  disabled={saving}
                  isLast
                />
              ) : null}
            </SettingsSection>

            <SettingsSection title="Cidade da busca">
              <Text style={styles.cityHelp}>
                Por padrão o app usa a cidade da sua localização atual. Só force uma cidade se
                trabalhar sempre na mesma região sem GPS confiável.
              </Text>
              <Text style={styles.cityGps}>Localização atual: {gpsCityLabel}</Text>
              <View style={styles.cityInputRow}>
                <TextInput
                  style={styles.cityInput}
                  placeholder="Forçar cidade (opcional)"
                  placeholderTextColor={colors.placeholder}
                  value={cidadeDraft}
                  onChangeText={setCidadeDraft}
                  editable={!saving}
                />
                <TextInput
                  style={styles.cityInput}
                  placeholder="UF"
                  placeholderTextColor={colors.placeholder}
                  value={estadoDraft}
                  onChangeText={setEstadoDraft}
                  maxLength={2}
                  autoCapitalize="characters"
                  editable={!saving}
                />
              </View>
              <View style={styles.cityActions}>
                <TouchableOpacity
                  style={[styles.cityBtn, styles.cityBtnSecondary]}
                  onPress={() => void handleUsarLocalizacao()}
                  disabled={saving}
                >
                  <Text style={styles.cityBtnTextSecondary}>Usar localização</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.cityBtn}
                  onPress={() => void handleSaveCidadeForcada()}
                  disabled={saving}
                >
                  <Text style={styles.cityBtnText}>Forçar cidade</Text>
                </TouchableOpacity>
              </View>
            </SettingsSection>
          </>
        ) : null}

        <SettingsSection title="Sobre">
          <View style={styles.aboutRow}>
            <Text style={styles.aboutLabel}>Versão do aplicativo</Text>
            <Text style={styles.aboutValue}>Versão {APP_VERSION}</Text>
          </View>
          <View style={styles.aboutRow}>
            <Text style={styles.aboutLabel}>Ambiente</Text>
            <Text style={styles.aboutValue}>
              {__DEV__
                ? IS_HOMOL_APP || API_BASE_URL.includes("homol")
                  ? "Dev → Homol"
                  : "Dev → Produção"
                : IS_HOMOL_APP
                  ? "Homol"
                  : "Produção"}
            </Text>
          </View>
          {__DEV__ ? (
            <View style={styles.aboutRow}>
              <Text style={styles.aboutLabel}>API</Text>
              <Text style={styles.aboutValue} selectable>
                {API_BASE_URL}
              </Text>
            </View>
          ) : null}
          {(() => {
            const meta = otaSupportMeta();
            if (!meta.channel && !meta.updateId && !meta.runtimeVersion) return null;
            const createdLabel = formatOtaCreatedAt(meta.createdAt);
            const channelRuntime = [
              meta.channel ? `Canal ${meta.channel}` : null,
              meta.runtimeVersion ? `Runtime ${meta.runtimeVersion}` : null,
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <View style={styles.aboutRow}>
                <Text style={styles.aboutLabel}>Atualização OTA</Text>
                {channelRuntime ? (
                  <Text style={styles.aboutValue}>{channelRuntime}</Text>
                ) : null}
                {meta.updateId ? (
                  <TouchableOpacity
                    onPress={() => void handleCopyOtaUpdateId(meta.updateId!)}
                    onLongPress={() => void handleCopyOtaUpdateId(meta.updateId!)}
                    accessibilityRole="button"
                    accessibilityLabel="Copiar ID da atualização OTA"
                    activeOpacity={0.7}
                  >
                    <Text style={styles.aboutValueMono} selectable>
                      {meta.updateId}
                    </Text>
                    <Text style={styles.aboutHint}>Toque para copiar o ID</Text>
                  </TouchableOpacity>
                ) : null}
                {createdLabel ? (
                  <Text style={[styles.aboutHint, { marginTop: 6 }]}>
                    Aplicada em {createdLabel}
                  </Text>
                ) : null}
              </View>
            );
          })()}
          <View style={[styles.aboutRowLast, styles.otaActions]}>
            <TouchableOpacity
              style={[styles.otaBtn, __DEV__ || !Updates.isEnabled ? { opacity: 0.55 } : null]}
              onPress={() => void handleBuscarAtualizacao()}
              disabled={saving || __DEV__ || !Updates.isEnabled}
              accessibilityRole="button"
              accessibilityLabel="Buscar atualização do aplicativo"
            >
              <Text style={styles.otaBtnText}>Buscar atualização</Text>
            </TouchableOpacity>
            <Text style={styles.otaMeta}>
              {__DEV__ || !Updates.isEnabled
                ? "Atualização OTA indisponível neste ambiente (use o app instalado em homol/produção)."
                : "Verifica e baixa a versão mais recente do app neste canal. Em caso de sucesso o app reinicia."}
            </Text>
          </View>
        </SettingsSection>
      </ScrollView>

      {saving ? (
        <View style={styles.savingOverlay} pointerEvents="auto">
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      ) : null}

      <SettingsChoiceSheet
        visible={origemDestinoSheetOpen}
        title="Origem e destino"
        subtitle="Define se a rota sai do seu local atual e termina na sua casa."
        options={ORIGEM_DESTINO_OPTIONS}
        selected={rotaOrigemDestinoModo}
        onClose={() => setOrigemDestinoSheetOpen(false)}
        onSelect={(value) => {
          setOrigemDestinoSheetOpen(false);
          if (value === rotaOrigemDestinoModo) return;
          void runWithSave(() => setRotaOrigemDestinoModo(value));
        }}
      />

      <SettingsChoiceSheet
        visible={prepararMomentoSheetOpen}
        title="Quando preparar"
        subtitle="Escolha quando o app deve pedir endereço e montar a rota."
        options={PREPARAR_MOMENTO_OPTIONS}
        selected={prepararRotaMomento}
        onClose={() => setPrepararMomentoSheetOpen(false)}
        onSelect={(value) => {
          setPrepararMomentoSheetOpen(false);
          if (value === prepararRotaMomento) return;
          void runWithSave(() => setPrepararRotaMomento(value));
        }}
      />
    </View>
  );
}
