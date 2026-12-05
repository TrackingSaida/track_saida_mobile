import React, { useMemo } from "react";
import { Image, StyleSheet, TouchableOpacity, View } from "react-native";
import { useThemeColors } from "../../../theme/colors";
import { radius, space } from "../../../theme/spacing";
import { useSemanticTones, type SemanticKey } from "../../../theme/semantic";
import AppText from "../../../components/ui/AppText";
import { formatPersonName, personInitials } from "../../../utils/personName";
import { formatInteger } from "../utils/dashboardFormat";
import type { AcompanhamentoItem } from "../acompanhamentoApi";
import {
  deriveStatus,
  fmtUltimaEntrega,
  rotaStatusKey,
  rotaStatusLabel,
  type MotoboyStatusKey,
} from "../utils/acompanhamentoOperational";
import SegmentedProgressBar from "./SegmentedProgressBar";
import StatusBadge from "./StatusBadge";

const STATUS_SEMANTIC: Record<MotoboyStatusKey, SemanticKey> = {
  sem_entrega: "route",
  finalizado: "success",
  com_ocorrencia: "danger",
  quase_concluido: "warning",
  em_andamento: "primary",
  critico: "danger",
};

const LOGO_CANAL = {
  "Mercado Livre": require("../../../../assets/canais/mercado-livre.png"),
  Shopee: require("../../../../assets/canais/shopee.png"),
} as const;

type Props = {
  row: AcompanhamentoItem;
  onPress: () => void;
};

export default function MotoboyProgressCard({ row, onPress }: Props) {
  const colors = useThemeColors();
  const tones = useSemanticTones();
  const status = deriveStatus(row);
  const ultima = fmtUltimaEntrega(row.ultima_entrega);
  const name = formatPersonName(row.motoboy_nome || "");
  const initials = personInitials(name);
  const shopee = row.sum_shopee ?? 0;
  const ml = row.sum_mercado ?? 0;
  const avulso = row.sum_avulso ?? 0;
  const hasServicos = shopee + ml + avulso > 0;
  const entreguesLabel = `${formatInteger(row.entregues)} / ${formatInteger(row.pedidos)} entregues`;
  const subLabel = `${formatInteger(row.em_rota)} em rota · ${formatInteger(row.ausente_ou_ocorrencias)} ocorrências`;
  const cep = row.cep_predominante || row.regiao;
  const rotaKey = rotaStatusKey(row);
  const rotaLabel = rotaStatusLabel(rotaKey);
  const motivo = status.motivo?.phrase;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        card: {
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.md,
          padding: space.md,
          marginBottom: space.sm,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
        },
        top: {
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 10,
          marginBottom: 8,
        },
        avatar: {
          width: 40,
          height: 40,
          borderRadius: 12,
          backgroundColor: tones.primary.iconBg,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        },
        initials: {
          fontSize: 13,
          fontWeight: "800",
          color: tones.primary.fg,
        },
        identity: {
          flex: 1,
          minWidth: 0,
        },
        nameRow: {
          flexDirection: "row",
          alignItems: "flex-start",
          gap: 8,
        },
        name: {
          flex: 1,
          minWidth: 0,
          fontSize: 15,
          fontWeight: "800",
          color: colors.text,
        },
        meta: {
          fontSize: 14,
          fontWeight: "700",
          color: colors.text,
          marginTop: 4,
        },
        sub: {
          fontSize: 12,
          color: colors.textSecondary,
          marginTop: 2,
        },
        contexto: {
          fontSize: 12,
          color: colors.textSecondary,
          marginTop: 2,
        },
        motivo: {
          fontSize: 12,
          fontWeight: "600",
          color: tones.warning.fg,
          marginTop: 4,
        },
        ultima: {
          fontSize: 12,
          color: colors.textSecondary,
          marginTop: 2,
        },
        bar: { marginTop: 10, marginBottom: 8 },
        servicos: {
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 10,
        },
        servicoItem: {
          flexDirection: "row",
          alignItems: "center",
          gap: 5,
        },
        logo: {
          width: 22,
          height: 22,
          borderRadius: 5,
        },
        servicoCount: {
          fontSize: 13,
          fontWeight: "800",
          color: colors.text,
        },
        avulsoChip: {
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: radius.full,
          backgroundColor: tones.marketplaceAvulso.bg,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: tones.marketplaceAvulso.border,
        },
        avulsoText: {
          fontSize: 11,
          fontWeight: "700",
          color: tones.marketplaceAvulso.fg,
        },
      }),
    [colors, tones]
  );

  return (
    <TouchableOpacity
      style={styles.card}
      activeOpacity={0.85}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${name}, ${status.label}, ${entreguesLabel}, ${subLabel}`}
    >
      <View style={styles.top}>
        <View style={styles.avatar} accessible={false}>
          <AppText style={styles.initials}>{initials}</AppText>
        </View>
        <View style={styles.identity}>
          <View style={styles.nameRow}>
            <AppText style={styles.name} numberOfLines={2}>
              {name}
            </AppText>
            <StatusBadge label={status.label} semantic={STATUS_SEMANTIC[status.key]} />
          </View>
          <AppText style={styles.meta} numberOfLines={1}>
            {entreguesLabel}
          </AppText>
          <AppText style={styles.sub} numberOfLines={1}>
            {subLabel}
          </AppText>
          <AppText style={styles.contexto} numberOfLines={1}>
            {cep ? `CEP ${cep}` : "Sem CEP"} · {rotaLabel}
          </AppText>
          {motivo ? (
            <AppText style={styles.motivo} numberOfLines={2}>
              {motivo}
            </AppText>
          ) : null}
          {ultima.text ? (
            <AppText style={styles.ultima} numberOfLines={1}>
              {ultima.text}
            </AppText>
          ) : null}
        </View>
      </View>
      <View style={styles.bar}>
        <SegmentedProgressBar
          total={row.pedidos}
          segments={[
            { value: row.entregues, color: tones.success.bar },
            { value: row.em_rota, color: tones.route.bar },
            { value: row.ausente_ou_ocorrencias, color: tones.danger.bar },
          ]}
        />
      </View>
      {hasServicos ? (
        <View style={styles.servicos}>
          {ml > 0 ? (
            <View
              style={styles.servicoItem}
              accessibilityLabel={`Mercado Livre ${formatInteger(ml)}`}
            >
              <Image source={LOGO_CANAL["Mercado Livre"]} style={styles.logo} />
              <AppText style={styles.servicoCount}>{formatInteger(ml)}</AppText>
            </View>
          ) : null}
          {shopee > 0 ? (
            <View style={styles.servicoItem} accessibilityLabel={`Shopee ${formatInteger(shopee)}`}>
              <Image source={LOGO_CANAL.Shopee} style={styles.logo} />
              <AppText style={styles.servicoCount}>{formatInteger(shopee)}</AppText>
            </View>
          ) : null}
          {avulso > 0 ? (
            <View style={styles.avulsoChip} accessibilityLabel={`Avulso ${formatInteger(avulso)}`}>
              <AppText style={styles.avulsoText}>Avulso {formatInteger(avulso)}</AppText>
            </View>
          ) : null}
        </View>
      ) : null}
    </TouchableOpacity>
  );
}
