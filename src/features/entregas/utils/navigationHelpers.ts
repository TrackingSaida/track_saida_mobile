import { CommonActions } from "@react-navigation/native";
import type { NavigationProp, ParamListBase } from "@react-navigation/native";
import { useAuthStore } from "../../../store/authStore";
import { isMotoboyRole } from "../../../utils/role";

function isMotoboyNav(): boolean {
  return isMotoboyRole(useAuthStore.getState().currentUser?.role as number | undefined);
}

function getTabNavigator(navigation: NavigationProp<ParamListBase>) {
  let nav: NavigationProp<ParamListBase> | undefined = navigation;
  for (let i = 0; i < 4 && nav; i++) {
    const parent = nav.getParent?.();
    if (!parent) break;
    nav = parent as NavigationProp<ParamListBase>;
  }
  return nav;
}

function staffEntregasTabName(
  navigation: NavigationProp<ParamListBase>
): "Inicio" | "Operacao" {
  let nav: NavigationProp<ParamListBase> | undefined = navigation;
  for (let i = 0; i < 6 && nav; i++) {
    const state = nav.getState?.();
    const names = state?.routeNames ?? [];
    if (names.includes("Inicio") && names.includes("Operacao")) {
      const current = state?.routes?.[state.index ?? 0]?.name;
      if (current === "Operacao") return "Operacao";
      return "Inicio";
    }
    const tabsRoute = state?.routes?.find((r) => r.name === "StaffTabs");
    const tabState = (tabsRoute as { state?: { index?: number; routes?: { name: string }[] } } | undefined)
      ?.state;
    if (tabState?.routes?.length) {
      const current = tabState.routes[tabState.index ?? 0]?.name;
      if (current === "Operacao") return "Operacao";
      if (current === "Inicio" || current === "Gestao" || current === "Mais") return "Inicio";
    }
    nav = nav.getParent?.() as NavigationProp<ParamListBase> | undefined;
  }
  return "Inicio";
}

function dispatchToEntregasList(navigation: NavigationProp<ParamListBase>): void {
  if (isMotoboyNav()) {
    navigation.navigate("Tabs", {
      screen: "Entregas",
      params: { initialTab: "pendente" },
    });
    return;
  }

  const tab: "Inicio" | "Operacao" = staffEntregasTabName(navigation);
  const listParams = { initialTab: "pendente" as const };
  const names = navigation.getState?.()?.routeNames ?? [];
  if (names.includes("EntregasList") && !names.includes("StaffTabs")) {
    navigation.navigate("EntregasList", listParams);
    return;
  }

  const tabNav = getTabNavigator(navigation);
  if (tabNav?.navigate && (tabNav.getState?.()?.routeNames ?? []).includes("Inicio")) {
    tabNav.navigate(tab, { screen: "EntregasList", params: listParams });
    return;
  }

  navigation.navigate("StaffTabs", {
    screen: tab,
    params: { screen: "EntregasList", params: listParams },
  });
}

/** Lista de entregas após bipagem / Começar entrega. */
export function navigateToEntregasList(navigation: NavigationProp<ParamListBase>): void {
  dispatchToEntregasList(navigation);
}

/**
 * Após confirmar entrega/ausência: fecha o detalhe e vai para a lista geral
 * (Pendentes | Ocorrências | Finalizadas), mesmo com sync ainda em andamento.
 */
export function navigateToEntregasPendentes(navigation: NavigationProp<ParamListBase>): void {
  requestAnimationFrame(() => {
    try {
      dispatchToEntregasList(navigation);
    } catch {
      if (navigation.canGoBack()) navigation.goBack();
    }
  });
}

/** Volta à Home / Início. */
export function navigateToHomeInicio(navigation: NavigationProp<ParamListBase>): void {
  if (isMotoboyNav()) {
    navigation.navigate("Tabs", { screen: "Inicio" });
    return;
  }
  const tabNav = getTabNavigator(navigation);
  if (tabNav?.navigate) {
    tabNav.navigate("Inicio", { screen: "StaffInicio" });
    return;
  }
  navigation.dispatch(
    CommonActions.reset({
      index: 0,
      routes: [{ name: "Inicio" }],
    })
  );
}

/** Abre Minhas Entregas (extrato) com período filtrado para hoje. */
export function navigateToMinhasEntregasHoje(navigation: NavigationProp<ParamListBase>): void {
  if (isMotoboyNav()) {
    navigation.navigate("MinhasEntregas", { presetPeriodoHoje: true });
    return;
  }
  const tabNav = getTabNavigator(navigation);
  if (tabNav?.navigate) {
    tabNav.navigate("Mais", {
      screen: "MinhasEntregas",
      params: { presetPeriodoHoje: true },
    });
    return;
  }
  navigation.navigate("MinhasEntregas", { presetPeriodoHoje: true });
}

/** Abre Minhas Entregas (extrato). */
export function navigateToMinhasEntregas(navigation: NavigationProp<ParamListBase>): void {
  if (isMotoboyNav()) {
    navigation.navigate("MinhasEntregas");
    return;
  }
  const tabNav = getTabNavigator(navigation);
  if (tabNav?.navigate) {
    tabNav.navigate("Mais", { screen: "MinhasEntregas" });
    return;
  }
  navigation.navigate("MinhasEntregas");
}

/** Abre Preferências. */
export function navigateToConfiguracoes(navigation: NavigationProp<ParamListBase>): void {
  if (isMotoboyNav()) {
    navigation.navigate("Configuracoes");
    return;
  }
  const tabNav = getTabNavigator(navigation);
  if (tabNav?.navigate) {
    tabNav.navigate("Mais", { screen: "Configuracoes" });
    return;
  }
  navigation.navigate("Configuracoes");
}
