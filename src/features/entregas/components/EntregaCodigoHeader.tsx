import React, { useMemo } from "react";
import { View, Text, Image, StyleSheet, type StyleProp, type ViewStyle } from "react-native";
import { useThemeColors } from "../../../theme/colors";
import { SERVICO_COLORS, servicoTipo } from "../utils/servico";
import { servicoCanalLogo } from "../utils/servicoCanalLogo";
import { isOcorrenciaExibicao } from "../utils/ocorrenciaLabels";
import { formatEntradaDataBadge } from "./detail/detailFormatters";

type Props = {
  codigo?: string | null;
  servico?: string | null;
  exibicao?: string | null;
  data?: string | null;
  tentativa?: number | null;
  leftAccessory?: React.ReactNode;
  codigoFallback?: string;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
  /** Logo do canal maior (ex.: card de devolução). */
  largeLogo?: boolean;
  /** Quando informado, usa cores suaves (ex.: consulta operador) em vez do mapa sólido do motoboy. */
  statusBadgeBg?: string;
  statusBadgeFg?: string;
};

function badgeColorForExibicao(exibicao: string, colors: ReturnType<typeof useThemeColors>): string {
  if (exibicao === "Pendente") return colors.warning;
  if (exibicao === "Entregue") return colors.success;
  if (isOcorrenciaExibicao(exibicao)) return colors.danger;
  if (exibicao === "Cancelado") return colors.textSecondary;
  return colors.placeholder;
}

export default function EntregaCodigoHeader({
  codigo,
  servico,
  exibicao,
  data,
  tentativa,
  leftAccessory,
  codigoFallback = "—",
  style,
  compact = false,
  largeLogo = false,
  statusBadgeBg,
  statusBadgeFg,
}: Props) {
  const colors = useThemeColors();
  const servicoLabel = servicoTipo(servico);
  const servicoColor = SERVICO_COLORS[servicoLabel] || colors.placeholder;
  const statusLabel = (exibicao || "—").trim() || "—";
  const useSoftStatus = Boolean(statusBadgeBg && statusBadgeFg);
  const statusColor = useSoftStatus ? statusBadgeBg! : badgeColorForExibicao(statusLabel, colors);
  const statusTextColor = useSoftStatus ? statusBadgeFg! : "#fff";
  const entradaLabel = formatEntradaDataBadge(data);
  const showEntradaBadge = entradaLabel !== "—";
  const badgeTextColor = servicoLabel === "Flex" ? "#6a5a00" : "#fff";
  const isAvulso = servicoLabel === "Avulso";
  /** Card de devolução: código completo (sem reticências). */
  const codigoEllipsize = largeLogo ? undefined : isAvulso ? "tail" : "middle";
  const codigoLines = largeLogo ? undefined : isAvulso && !compact ? 2 : 1;
  const showStatus = Boolean(exibicao && String(exibicao).trim());

  const logo = servicoCanalLogo(servico);
  const logoW = largeLogo ? 78 : compact ? 50 : 56;
  const logoH = largeLogo ? 32 : compact ? 20 : 22;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        row: {
          flexDirection: largeLogo ? "column" : "row",
          alignItems: largeLogo ? "stretch" : "flex-start",
          gap: largeLogo ? 10 : 8,
        },
        left: { flex: largeLogo ? undefined : 1, minWidth: 0, width: largeLogo ? "100%" : undefined },
        codigo: {
          fontSize: compact ? 15 : 17,
          fontWeight: "700",
          color: colors.text,
          marginBottom: compact ? 0 : 0,
          flexShrink: 1,
        },
        rightCol: {
          alignItems: largeLogo ? "flex-start" : "flex-end",
          maxWidth: largeLogo ? "100%" : "52%",
        },
        badgesRow: {
          flexDirection: "row",
          gap: 6,
          alignItems: "center",
          flexWrap: "wrap",
          justifyContent: largeLogo ? "flex-start" : "flex-end",
        },
        servicoBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
        servicoBadgeText: { fontSize: 11, fontWeight: "600" },
        servicoLogo: { width: logoW, height: logoH },
        statusBadge: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 },
        statusBadgeText: { fontSize: 12, color: "#fff", fontWeight: "600" },
        entradaBadge: {
          marginTop: 4,
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 6,
          backgroundColor: colors.background,
          borderWidth: 1,
          borderColor: colors.border,
        },
        entradaBadgeText: { fontSize: 11, fontWeight: "600", color: colors.textSecondary },
        tentativaBadge: { fontSize: 11, color: colors.textSecondary, marginLeft: 4 },
      }),
    [colors, compact, largeLogo, logoW, logoH]
  );

  return (
    <View style={[styles.row, style]}>
      {leftAccessory}
      <View style={styles.left}>
        <Text
          style={styles.codigo}
          {...(codigoLines != null
            ? { numberOfLines: codigoLines, ellipsizeMode: codigoEllipsize }
            : {})}
        >
          {codigo?.trim() || codigoFallback}
        </Text>
      </View>
      <View style={styles.rightCol}>
        <View style={styles.badgesRow}>
          {logo ? (
            <Image
              source={logo}
              style={styles.servicoLogo}
              resizeMode="contain"
              accessibilityLabel={servicoLabel}
            />
          ) : (
            <View style={[styles.servicoBadge, { backgroundColor: servicoColor }]}>
              <Text style={[styles.servicoBadgeText, { color: badgeTextColor }]}>{servicoLabel}</Text>
            </View>
          )}
          {showStatus ? (
            <View style={[styles.statusBadge, { backgroundColor: statusColor }]}>
              <Text style={[styles.statusBadgeText, { color: statusTextColor }]}>{statusLabel}</Text>
            </View>
          ) : null}
          {(tentativa ?? 1) >= 2 && (
            <Text style={styles.tentativaBadge}>{tentativa}ª tentativa</Text>
          )}
        </View>
        {showEntradaBadge ? (
          <View style={styles.entradaBadge}>
            <Text style={styles.entradaBadgeText}>{entradaLabel}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export { formatEntradaDataBadge };
