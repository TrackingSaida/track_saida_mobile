import type { OperationalIconKey } from "../../../theme/operationalIcons";

export type PrepPrimaryAction =
  | "scan"
  | "add_address"
  | "generate_route"
  | "separate_packages"
  | "start_route";

export type PrepSecondaryAction =
  | "scan_more"
  | "edit_ordering"
  | "locate_package"
  | "locate_pins"
  | "open_route_builder"
  | "generate_partial_route"
  | "rebuild_route";

export type PrepStatusChip =
  | "empty"
  | "missing_addresses"
  | "missing_pins"
  | "ready"
  | "route_ready"
  | "route_active";

export type PrepFlowInput = {
  totalPedidos: number;
  comEndereco: number;
  semEndereco: number;
  withCoordsCount: number;
  /** Endereço informado, mas sem latitude/longitude. */
  semPinCount?: number;
  routeOrderLength: number;
  /** Pedidos ainda pendentes na rota ativa (exclui entregues/ausentes). */
  routePendingCount?: number;
  activeRouteId: string | null;
  separationViewed: boolean;
  apiRouteStatus?: "sem_rota" | "rota_pronta" | "em_entrega";
};

export type PrepSecondaryItem = {
  action: PrepSecondaryAction;
  label: string;
  subtitle?: string;
  iconKey: OperationalIconKey;
};

export type PrepFlowView = {
  primaryAction: PrepPrimaryAction;
  primaryLabel: string;
  primaryIconKey: OperationalIconKey;
  secondaryActions: PrepSecondaryItem[];
  statusChip: PrepStatusChip;
  statusChipLabel: string;
  statusHint: string | null;
  prontosParaRota: number;
  precisamEndereco: number;
  precisamPin: number;
  hideAddAddressButton: boolean;
  addressCompleteMessage: string | null;
  canGenerateRoute: boolean;
  canGeneratePartialRoute: boolean;
  canRebuildActiveRoute: boolean;
};

const SCAN_ADDRESS_BY_QR_LABEL = "Adicionar endereço por QR Code";
const SCAN_ADDRESS_BY_QR_SUBTITLE = "Leia o QR Code do pacote para preencher o endereço";

function scanLabel(totalPedidos: number): string {
  return totalPedidos === 0 ? "Escanear pacote" : "+ Escanear mais pacote";
}

function missingAddressChipLabel(count: number): string {
  return `${count} pacote${count !== 1 ? "s" : ""} sem endereço`;
}

function missingPinChipLabel(count: number): string {
  return `${count} pacote${count !== 1 ? "s" : ""} sem pin no mapa`;
}

function missingPinHint(count: number): string {
  return `${count} pacote${count !== 1 ? "s" : ""} sem pin no mapa. Você pode tentar localizar antes de gerar a rota.`;
}

/** Rota ativa + pacotes sem endereço ou quantidade preparada diferente da rota. */
export function canRebuildActiveRoute(input: PrepFlowInput): boolean {
  const routeActive =
    input.activeRouteId != null || input.apiRouteStatus === "em_entrega";
  if (!routeActive) return false;
  if (input.semEndereco > 0) return true;
  if (input.comEndereco <= 0) return false;
  const pendentesNaRota = input.routePendingCount ?? input.routeOrderLength;
  return input.comEndereco !== pendentesNaRota;
}

function buildSecondaries(
  input: PrepFlowInput,
  primary: PrepPrimaryAction,
  canGeneratePartialRoute: boolean,
  rebuildActive: boolean,
  semPinCount: number
): PrepSecondaryItem[] {
  const items: PrepSecondaryItem[] = [];

  if (rebuildActive) {
    items.push({
      action: "rebuild_route",
      label: "Refazer rota",
      subtitle: "Cancela a atual e monta com todos os pendentes",
      iconKey: "prepGenerateRoute",
    });
  }

  if (
    semPinCount > 0 &&
    input.routeOrderLength === 0 &&
    input.activeRouteId == null &&
    input.apiRouteStatus !== "rota_pronta" &&
    input.apiRouteStatus !== "em_entrega"
  ) {
    items.push({
      action: "locate_pins",
      label: "Tentar localizar no mapa",
      subtitle: `${semPinCount} sem pin`,
      iconKey: "prepLocatePins",
    });
  }

  if (
    canGeneratePartialRoute &&
    primary !== "generate_route" &&
    input.activeRouteId == null &&
    input.routeOrderLength === 0
  ) {
    items.push({
      action: "generate_partial_route",
      label: "Gerar rota parcial",
      subtitle: `${input.comEndereco} com endereço · ${input.withCoordsCount} com pin`,
      iconKey: "prepGenerateRoute",
    });
  }

  if (primary !== "scan" && input.totalPedidos > 0 && input.semEndereco > 0) {
    items.push({
      action: "scan_more",
      label: SCAN_ADDRESS_BY_QR_LABEL,
      subtitle: SCAN_ADDRESS_BY_QR_SUBTITLE,
      iconKey: "prepScan",
    });
  }

  if (
    input.semEndereco === 0 &&
    input.routeOrderLength === 0 &&
    input.activeRouteId == null &&
    input.totalPedidos > 0
  ) {
    items.push({
      action: "edit_ordering",
      label: "Editar ordenação",
      iconKey: "prepEditOrder",
    });
  }

  if (input.routeOrderLength > 0 && input.activeRouteId == null && primary !== "separate_packages") {
    items.push({
      action: "open_route_builder",
      label: "Ver rota no mapa",
      iconKey: "prepGenerateRoute",
    });
  }

  return items.slice(0, 3);
}

export function derivePrepFlowView(input: PrepFlowInput): PrepFlowView {
  const {
    totalPedidos,
    comEndereco,
    semEndereco,
    withCoordsCount,
    routeOrderLength,
    activeRouteId,
    separationViewed,
    apiRouteStatus,
  } = input;
  const semPinCount = Math.max(0, Number(input.semPinCount || 0));

  const hideAddAddressButton = semEndereco === 0;
  const addressCompleteMessage =
    semEndereco === 0 && totalPedidos > 0
      ? semPinCount > 0
        ? "Endereços informados — faltam pins no mapa"
        : "Todos os endereços foram informados"
      : null;
  const hasServerRoute =
    apiRouteStatus === "rota_pronta" ||
    apiRouteStatus === "em_entrega" ||
    activeRouteId != null ||
    routeOrderLength > 0;
  const canGenerateRoute =
    withCoordsCount >= 2 && semEndereco === 0 && routeOrderLength === 0 && !hasServerRoute;
  const canGeneratePartialRoute =
    withCoordsCount >= 2 &&
    semEndereco > 0 &&
    routeOrderLength === 0 &&
    activeRouteId == null &&
    apiRouteStatus !== "rota_pronta" &&
    apiRouteStatus !== "em_entrega";
  const rebuildActive = canRebuildActiveRoute(input);

  let statusChip: PrepStatusChip = "empty";
  let statusChipLabel = "";
  let statusHint: string | null = null;

  if (activeRouteId != null || apiRouteStatus === "em_entrega") {
    statusChip = "route_active";
    statusChipLabel = "Rota em andamento";
    if (rebuildActive) {
      statusHint =
        semEndereco > 0
          ? "Há pacotes sem endereço ou fora da rota. Você pode refazer a rota."
          : "Há pacotes preparados que não estão nesta rota. Você pode refazer a rota.";
    }
  } else if (routeOrderLength > 0 || apiRouteStatus === "rota_pronta") {
    statusChip = "route_ready";
    statusChipLabel = separationViewed ? "Pronto para iniciar" : "Rota gerada — separe os pacotes";
  } else if (totalPedidos === 0) {
    statusChip = "empty";
    statusChipLabel = "Escaneie o primeiro pacote";
  } else if (semEndereco > 0) {
    statusChip = "missing_addresses";
    statusChipLabel = missingAddressChipLabel(semEndereco);
    const parts: string[] = [];
    if (canGeneratePartialRoute) {
      parts.push(
        `${semEndereco} pacote${semEndereco !== 1 ? "s" : ""} sem endereço ficarão de fora se gerar rota parcial.`
      );
    }
    if (semPinCount > 0) {
      parts.push(missingPinHint(semPinCount));
    }
    statusHint = parts.length ? parts.join(" ") : null;
  } else if (semPinCount > 0) {
    statusChip = "missing_pins";
    statusChipLabel = missingPinChipLabel(semPinCount);
    statusHint = missingPinHint(semPinCount);
  } else {
    statusChip = "ready";
    statusChipLabel = "Pronto para gerar rota";
  }

  let primaryAction: PrepPrimaryAction;
  let primaryLabel: string;
  let primaryIconKey: OperationalIconKey;

  if (activeRouteId != null || apiRouteStatus === "em_entrega") {
    primaryAction = "start_route";
    primaryLabel = "Continuar entrega";
    primaryIconKey = "prepStartRoute";
  } else if (totalPedidos === 0) {
    primaryAction = "scan";
    primaryLabel = "Escanear pacote";
    primaryIconKey = "prepScan";
  } else if (semEndereco > 0) {
    primaryAction = "add_address";
    primaryLabel = "Adicionar endereço pendente";
    primaryIconKey = "prepAddAddress";
  } else if ((routeOrderLength > 0 || apiRouteStatus === "rota_pronta") && !separationViewed) {
    primaryAction = "separate_packages";
    primaryLabel = "Separar pacotes";
    primaryIconKey = "prepSeparate";
  } else if (routeOrderLength > 0 || apiRouteStatus === "rota_pronta") {
    primaryAction = "start_route";
    primaryLabel = "Continuar rota pronta";
    primaryIconKey = "prepStartRoute";
  } else if (canGenerateRoute) {
    primaryAction = "generate_route";
    primaryLabel = "Gerar rota";
    primaryIconKey = "prepGenerateRoute";
  } else {
    primaryAction = "scan";
    primaryLabel = scanLabel(totalPedidos);
    primaryIconKey = "prepScan";
  }

  const secondaryActions = buildSecondaries(
    input,
    primaryAction,
    canGeneratePartialRoute,
    rebuildActive,
    semPinCount
  );

  return {
    primaryAction,
    primaryLabel,
    primaryIconKey,
    secondaryActions,
    statusChip,
    statusChipLabel,
    statusHint,
    prontosParaRota: comEndereco,
    precisamEndereco: semEndereco,
    precisamPin: semPinCount,
    hideAddAddressButton,
    addressCompleteMessage,
    canGenerateRoute,
    canGeneratePartialRoute,
    canRebuildActiveRoute: rebuildActive,
  };
}
