import React, { useCallback, useMemo } from "react";
import { View, StyleSheet, ScrollView, TouchableOpacity } from "react-native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useAuthStore } from "../store/authStore";
import { useAvisosUnreadStore } from "../store/avisosUnreadStore";
import { usePedidosRecusadosStore } from "../store/pedidosRecusadosStore";
import { recusadosNotificacaoPendente } from "../features/operacao/pedidosRecusadosNotif";
import CompactStaffHeader from "../components/ui/CompactStaffHeader";
import AppBrandTitleLogo from "../components/AppBrandTitleLogo";
import NotificationBellButton from "../components/NotificationBellButton";
import { navigateToAvisos } from "../navigation/navigateToAvisos";
import { paramsPilhaUnicaOperacao } from "../navigation/staffOperacaoNavigation";
import MenuSection from "../components/ui/MenuSection";
import PressableMenuRow from "../components/ui/PressableMenuRow";
import OperacaoActionCard from "../features/operacao/components/OperacaoActionCard";
import { useThemeColors } from "../theme/colors";
import { space } from "../theme/spacing";
import { textStyle } from "../theme/typography";
import AppText from "../components/ui/AppText";
import {
  effectiveConferenciaSaida,
  effectiveEntradaObrigatoria,
  effectivePodeDevolverPacotes,
  effectivePodeLerColeta,
  isAdminRole,
  isStaffEntregaRole,
} from "../utils/role";
import type { InicioStackParamList, OperacaoStackParamList } from "../navigation/staffStackTypes";
import {
  openStaffEntregaScan,
  openStaffEntregasList,
} from "../features/entregas/utils/staffEntregaBootstrap";
import type { NavigationProp, ParamListBase } from "@react-navigation/native";

type Props = NativeStackScreenProps<InicioStackParamList, "StaffInicio">;

function saudacaoAgora(): string {
  const h = new Date().getHours();
  if (h < 12) return "Bom dia";
  if (h < 18) return "Boa tarde";
  return "Boa noite";
}

export default function StaffInicioScreen({ navigation }: Props) {
  const colors = useThemeColors();
  const currentUser = useAuthStore((s) => s.currentUser);
  const nome = (currentUser?.username as string | undefined)?.trim() || "Usuário";
  const subBase = (currentUser?.sub_base as string | undefined)?.trim() || "";
  const mostrarColeta = effectivePodeLerColeta(currentUser);
  const mostrarEntrada = effectiveEntradaObrigatoria(currentUser);
  const mostrarConferencia = effectiveConferenciaSaida(currentUser);
  const mostrarDevolver = effectivePodeDevolverPacotes(currentUser);
  const mostrarEntregar = isStaffEntregaRole(currentUser?.role as number | undefined);
  const unreadAvisos = useAvisosUnreadStore((s) => s.unreadCount);
  const refreshUnreadAvisos = useAvisosUnreadStore((s) => s.refresh);
  const recusadosTotal = usePedidosRecusadosStore((s) => s.total);
  const recusadosIds = usePedidosRecusadosStore((s) => s.ids);
  const recusadosDismissed = usePedidosRecusadosStore((s) => s.dismissedFingerprint);
  const refreshRecusados = usePedidosRecusadosStore((s) => s.refresh);
  const mostrarRecusados = isAdminRole(currentUser?.role as number | undefined) && recusadosTotal > 0;
  const recusadosNoSino =
    isAdminRole(currentUser?.role as number | undefined) &&
    recusadosNotificacaoPendente({
      total: recusadosTotal,
      ids: recusadosIds,
      dismissedFingerprint: recusadosDismissed,
    })
      ? recusadosTotal
      : 0;
  const bellCount = unreadAvisos + recusadosNoSino;

  useFocusEffect(
    useCallback(() => {
      void refreshUnreadAvisos();
      void refreshRecusados();
    }, [refreshUnreadAvisos, refreshRecusados])
  );

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { paddingBottom: space.xxl },
        body: { paddingHorizontal: space.md, marginTop: space.sm },
        gestaoLink: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 4,
          paddingVertical: space.sm,
          minHeight: 44,
        },
        gestaoLinkText: {
          ...textStyle("body"),
          fontWeight: "700",
          color: colors.primary,
        },
      }),
    [colors]
  );

  const goOperacao = (screen: keyof OperacaoStackParamList) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const tabNav = navigation.getParent();
    (tabNav as { navigate: (a: string, b?: object) => void } | undefined)?.navigate(
      "Operacao",
      paramsPilhaUnicaOperacao(screen)
    );
  };

  const goGestao = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    const tabNav = navigation.getParent();
    (tabNav as { navigate: (a: string) => void } | undefined)?.navigate("Gestao");
  };

  const headerGradient: readonly [string, string] = [
    colors.operatorHeaderGradientStart,
    colors.operatorHeaderGradientEnd,
  ];

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <CompactStaffHeader
        gradientColors={headerGradient}
        titleNode={<AppBrandTitleLogo size="header" />}
        subtitle={`${saudacaoAgora()}, ${nome}`}
        tertiary={subBase || undefined}
        rightElement={
          <NotificationBellButton unreadCount={bellCount} onPress={navigateToAvisos} />
        }
      />

      <View style={styles.body}>
        {mostrarRecusados ? (
          <View style={{ marginBottom: space.sm }}>
            <OperacaoActionCard
              variant="secondary"
              title={
                recusadosTotal === 1
                  ? "1 pedido recusado"
                  : `${recusadosTotal} pedidos recusados`
              }
              subtitle="Destinatário recusou. Abra para ver o pedido e cancelar na consulta."
              icon="alert-circle-outline"
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                navigation.navigate("PedidosRecusados");
              }}
            />
          </View>
        ) : null}
        <OperacaoActionCard
          variant="primary"
          title="Consultar pacote"
          subtitle="Código, etiqueta ou histórico"
          icon="search-outline"
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            navigation.navigate("ConsultaCodigos");
          }}
        />

        <MenuSection label="Ações rápidas">
          {mostrarDevolver ? (
            <PressableMenuRow
              compact
              icon="return-down-back-outline"
              title="Devolver pacotes"
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                navigation.navigate("DevolverPacotes");
              }}
              iconColor={colors.primary}
              iconSoftBg={colors.primarySoft}
            />
          ) : null}
          {mostrarColeta ? (
            <PressableMenuRow
              compact
              icon="layers-outline"
              title="Registrar coleta"
              onPress={() => goOperacao("LeituraColetas")}
              iconColor={colors.primary}
              iconSoftBg={colors.primarySoft}
            />
          ) : null}
          {mostrarColeta ? (
            <PressableMenuRow
              compact
              icon="list-outline"
              title="Consultar coletas"
              onPress={() => goOperacao("ConsultarColetas")}
              iconColor={colors.primary}
              iconSoftBg={colors.primarySoft}
            />
          ) : null}
          {mostrarEntrada ? (
            <PressableMenuRow
              compact
              icon="enter-outline"
              title="Registrar entrada"
              onPress={() => goOperacao("LeituraEntradas")}
              iconColor={colors.primary}
              iconSoftBg={colors.primarySoft}
            />
          ) : null}
          <PressableMenuRow
            compact
            icon="scan-outline"
            title="Registrar saída"
            onPress={() => goOperacao("LeituraSaidas")}
            iconColor={colors.primary}
            iconSoftBg={colors.primarySoft}
            isLast={!mostrarConferencia && !mostrarEntregar}
          />
          {mostrarConferencia ? (
            <PressableMenuRow
              compact
              icon="checkmark-done-outline"
              title="Conferir pacotes"
              onPress={() => goOperacao("ConferenciaSaida")}
              iconColor={colors.primary}
              iconSoftBg={colors.primarySoft}
              isLast={!mostrarEntregar}
            />
          ) : null}
          {mostrarEntregar ? (
            <PressableMenuRow
              compact
              icon="bicycle-outline"
              title="Escanear para entregar"
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                const root = navigation.getParent()?.getParent() as NavigationProp<ParamListBase> | undefined;
                if (root) void openStaffEntregaScan(root);
              }}
              iconColor={colors.primary}
              iconSoftBg={colors.primarySoft}
            />
          ) : null}
          {mostrarEntregar ? (
            <PressableMenuRow
              compact
              icon="list-outline"
              title="Entregas pendentes"
              onPress={() => {
                void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                void openStaffEntregasList(navigation);
              }}
              iconColor={colors.primary}
              iconSoftBg={colors.primarySoft}
              isLast
            />
          ) : null}
        </MenuSection>

        <TouchableOpacity
          style={styles.gestaoLink}
          onPress={goGestao}
          accessibilityRole="button"
          accessibilityLabel="Ver gestão"
        >
          <AppText style={styles.gestaoLinkText}>Ver gestão</AppText>
          <Ionicons name="chevron-forward" size={16} color={colors.primary} />
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}
