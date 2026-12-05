import React, { useCallback, useMemo } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  Alert,
  Pressable,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect, type NavigationProp, type ParamListBase } from "@react-navigation/native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { useAuthStore } from "../store/authStore";
import { useAvisosUnreadStore } from "../store/avisosUnreadStore";
import { usePedidosRecusadosStore } from "../store/pedidosRecusadosStore";
import NotificationBellButton from "../components/NotificationBellButton";
import { navigateToAvisos } from "../navigation/navigateToAvisos";
import MenuSection from "../components/ui/MenuSection";
import PressableMenuRow from "../components/ui/PressableMenuRow";
import { useThemeColors } from "../theme/colors";
import { useProfileTheme } from "../theme/profileTheme";
import { space } from "../theme/spacing";
import CompactStaffHeader from "../components/ui/CompactStaffHeader";
import { decodeJwtPayload } from "../utils/jwt";
import {
  effectivePodeLerColeta,
  effectivePodeRealizarEntrada,
  isAdminRole,
  isMotoboyRole,
  staffRoleLabel,
} from "../utils/role";
import { useOutboxStore } from "../store/outboxStore";
import { useColetaTransferPendingStore } from "../store/coletaTransferPendingStore";

export type MaisStackParamList = {
  MaisInicio: undefined;
  MeusDados: undefined;
  Configuracoes: undefined;
  FilaSincronizacao: undefined;
  Privacidade: undefined;
  SobreRotevo: undefined;
  CentralAjuda: undefined;
  EnviarAviso: undefined;
  MinhasEntregas: { presetPeriodoHoje?: true } | undefined;
  MinhasEntregasDia: { data: string };
  EntregaDetail: { idSaida: number };
  MeusFechamentos: undefined;
  FechamentoDetail: { idFechamento: number };
  Avisos: undefined;
  AvisoDetail: {
    avisoId: number;
    titulo?: string;
    mensagem?: string;
    prioridade?: string;
  };
};

type Props = {
  navigation: NavigationProp<ParamListBase>;
  onLogout: () => Promise<void>;
};

export default function MaisScreen({ navigation, onLogout }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const profile = useProfileTheme();
  const currentUser = useAuthStore((s) => s.currentUser);
  const token = useAuthStore((s) => s.token);
  const pendingSyncCount = useOutboxStore((s) => s.pendingCount);
  const transferPendingCount = useColetaTransferPendingStore((s) => s.items.length);
  const hydrateTransfer = useColetaTransferPendingStore((s) => s.hydrate);
  const refreshOutbox = useOutboxStore((s) => s.refresh);
  const filaBadgeCount = pendingSyncCount + transferPendingCount;

  useFocusEffect(
    useCallback(() => {
      void hydrateTransfer();
      void refreshOutbox();
    }, [hydrateTransfer, refreshOutbox])
  );
  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { paddingBottom: space.xxl + insets.bottom },
        headerGradient: {
          paddingHorizontal: space.md,
          paddingBottom: space.md,
        },
        headerRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: space.sm,
        },
        headerBell: {
          marginLeft: "auto",
        },
        avatar: {
          width: 44,
          height: 44,
          borderRadius: 22,
          backgroundColor: colors.backgroundCard,
          justifyContent: "center",
          alignItems: "center",
          borderWidth: 2,
          borderColor: profile.accentSoft,
        },
        avatarText: {
          fontSize: 18,
          lineHeight: 22,
          fontWeight: "800",
          color: profile.accent,
        },
        headerTextCol: { flex: 1, minWidth: 0 },
        nome: {
          fontSize: 17,
          lineHeight: 22,
          fontWeight: "800",
          color: colors.text,
          letterSpacing: -0.2,
        },
        meta: {
          fontSize: 13,
          lineHeight: 18,
          color: colors.textSecondary,
          fontWeight: "500",
          marginTop: 2,
        },
        verPerfil: {
          flexDirection: "row",
          alignItems: "center",
          alignSelf: "flex-start",
          marginTop: 6,
          gap: 2,
        },
        verPerfilText: {
          fontSize: 13,
          lineHeight: 18,
          fontWeight: "700",
          color: profile.accent,
        },
        body: { paddingHorizontal: space.md, marginTop: space.sm },
      }),
    [colors, insets.bottom, profile]
  );

  const nome = (currentUser?.username as string | undefined)?.trim() || "Usuário";
  const subBase = (currentUser?.sub_base as string | undefined)?.trim() || "";
  const role = currentUser?.role as number | undefined;
  const labelPerfil = staffRoleLabel(role);
  const showMotoboyMenu = isMotoboyRole(role);
  const claims = token ? decodeJwtPayload(token) : {};
  const mostrarColeta = showMotoboyMenu && effectivePodeLerColeta(currentUser);
  const mostrarEntrada = showMotoboyMenu && effectivePodeRealizarEntrada(currentUser);
  const mostrarDevolver = showMotoboyMenu && claims.devolucao_sub_base_habilitada === true;
  const mostrarEnviarAviso = !showMotoboyMenu && isAdminRole(role);
  const unreadAvisos = useAvisosUnreadStore((s) => s.unreadCount);
  const refreshUnreadAvisos = useAvisosUnreadStore((s) => s.refresh);
  const recusadosTotal = usePedidosRecusadosStore((s) => s.total);
  const bellCount = unreadAvisos + (isAdminRole(role) ? recusadosTotal : 0);

  const metaParts = [subBase || null, showMotoboyMenu ? null : labelPerfil || null].filter(
    Boolean
  ) as string[];
  const metaLine = metaParts.join(" · ");

  useFocusEffect(
    useCallback(() => {
      void refreshUnreadAvisos();
    }, [refreshUnreadAvisos])
  );

  const handleSair = () => {
    Alert.alert("Sair", "Deseja sair da sua conta?", [
      { text: "Cancelar", style: "cancel" },
      {
        text: "Sair",
        style: "destructive",
        onPress: () => {
          void onLogout();
        },
      },
    ]);
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
    >
      {showMotoboyMenu ? (
        <CompactStaffHeader gradientColors={[...profile.headerGradient]} title="Mais" />
      ) : (
        <LinearGradient
          colors={[...profile.headerGradient]}
          locations={[0, 1]}
          style={[styles.headerGradient, { paddingTop: Math.max(space.md, insets.top) }]}
        >
          <View style={styles.headerRow}>
            <View style={styles.avatar}>
              <Text style={styles.avatarText}>{nome.charAt(0).toUpperCase()}</Text>
            </View>
            <View style={styles.headerTextCol}>
              <Text style={styles.nome} numberOfLines={1}>
                {nome}
              </Text>
              {metaLine ? (
                <Text style={styles.meta} numberOfLines={1}>
                  {metaLine}
                </Text>
              ) : null}
              <Pressable
                style={styles.verPerfil}
                onPress={() => navigation.navigate("MeusDados")}
                accessibilityRole="button"
                accessibilityLabel="Ver meu perfil"
              >
                <Text style={styles.verPerfilText}>Ver meu perfil</Text>
                <Ionicons name="chevron-forward" size={14} color={profile.accent} />
              </Pressable>
            </View>
            <View style={styles.headerBell}>
              <NotificationBellButton unreadCount={bellCount} onPress={navigateToAvisos} />
            </View>
          </View>
        </LinearGradient>
      )}

      <View style={styles.body}>
        <MenuSection label="Conta">
          <PressableMenuRow
            icon="person-outline"
            title="Meu perfil"
            subtitle="Dados pessoais e acesso"
            onPress={() => navigation.navigate("MeusDados")}
            iconColor={profile.accent}
            iconSoftBg={profile.accentSoft}
            isLast={!subBase}
          />
          {subBase ? (
            <PressableMenuRow
              icon="business-outline"
              title="Base atual"
              subtitle={subBase}
              onPress={() => undefined}
              iconColor={profile.accent}
              iconSoftBg={profile.accentSoft}
              showChevron={false}
              disabled
              isLast
            />
          ) : null}
        </MenuSection>

        {mostrarEnviarAviso ? (
          <MenuSection label="Comunicação">
            <PressableMenuRow
              icon="notifications-outline"
              title="Enviar aviso"
              subtitle="Comunicar motoboys da base"
              onPress={() => navigation.navigate("EnviarAviso")}
              iconColor={profile.accent}
              iconSoftBg={profile.accentSoft}
              isLast
            />
          </MenuSection>
        ) : null}

        <MenuSection label="Aplicativo">
          <PressableMenuRow
            icon="settings-outline"
            title="Preferências"
            subtitle="Configurações do aplicativo"
            onPress={() => navigation.navigate("Configuracoes")}
            iconColor={profile.accent}
            iconSoftBg={profile.accentSoft}
          />
          <PressableMenuRow
            icon="cloud-upload-outline"
            title="Fila de sincronização"
            subtitle="Envios pendentes e com erro"
            onPress={() => navigation.navigate("FilaSincronizacao")}
            iconColor={profile.accent}
            iconSoftBg={profile.accentSoft}
            badgeCount={filaBadgeCount}
          />
          <PressableMenuRow
            icon="play-circle-outline"
            title="Central de Ajuda"
            subtitle="Tutoriais do ROTEVO Ensina"
            onPress={() => navigation.navigate("CentralAjuda")}
            iconColor={profile.accent}
            iconSoftBg={profile.accentSoft}
          />
          <PressableMenuRow
            icon="information-circle-outline"
            title="Sobre o ROTEVO"
            subtitle="Versão e privacidade"
            onPress={() => navigation.navigate("SobreRotevo")}
            iconColor={profile.accent}
            iconSoftBg={profile.accentSoft}
            isLast
          />
        </MenuSection>

        {showMotoboyMenu ? (
          <MenuSection label="Operação">
            <PressableMenuRow
              icon="list-outline"
              title="Minhas entregas"
              subtitle="Extrato e histórico"
              onPress={() => navigation.navigate("MinhasEntregas")}
              iconColor={profile.accent}
              iconSoftBg={profile.accentSoft}
            />
            {mostrarColeta ? (
              <PressableMenuRow
                icon="list-outline"
                title="Consultar coletas"
                subtitle="Pendentes e andamento"
                onPress={() => navigation.navigate("ConsultarColetas")}
                iconColor={profile.accent}
                iconSoftBg={profile.accentSoft}
              />
            ) : null}
            {mostrarEntrada ? (
              <PressableMenuRow
                icon="log-in-outline"
                title="Registrar entrada"
                subtitle="Entrada na base"
                onPress={() => navigation.navigate("LeituraEntradas")}
                iconColor={profile.accent}
                iconSoftBg={profile.accentSoft}
              />
            ) : null}
            {mostrarDevolver ? (
              <PressableMenuRow
                icon="return-down-back-outline"
                title="Devolver pacotes"
                onPress={() => navigation.navigate("DevolverPacotes")}
                iconColor={profile.accent}
                iconSoftBg={profile.accentSoft}
              />
            ) : null}
            <PressableMenuRow
              icon="document-text-outline"
              title="Meus fechamentos"
              onPress={() => navigation.navigate("MeusFechamentos")}
              iconColor={profile.accent}
              iconSoftBg={profile.accentSoft}
            />
            <PressableMenuRow
              icon="notifications-outline"
              title="Avisos"
              onPress={() => navigation.navigate("Avisos")}
              iconColor={profile.accent}
              iconSoftBg={profile.accentSoft}
              badgeCount={bellCount}
              isLast
            />
          </MenuSection>
        ) : null}

        <MenuSection label="Sessão">
          <PressableMenuRow
            icon="log-out-outline"
            title="Sair da conta"
            onPress={handleSair}
            danger
            showChevron={false}
            isLast
          />
        </MenuSection>
      </View>
    </ScrollView>
  );
}
