import React, { useMemo } from "react";
import { StyleSheet, TouchableOpacity, View } from "react-native";
import { useThemeColors } from "../../../theme/colors";
import { radius, space } from "../../../theme/spacing";
import { useSemanticTones, type SemanticKey } from "../../../theme/semantic";
import AppText from "../../../components/ui/AppText";
import { formatInteger } from "../utils/dashboardFormat";
import type { AcompanhamentoItem } from "../acompanhamentoApi";
import { deriveRegiaoStatus, type MotoboyStatusKey } from "../utils/acompanhamentoOperational";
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

type Props = {
  row: AcompanhamentoItem;
  onPress: () => void;
};

export default function RegiaoProgressCard({ row, onPress }: Props) {
  const colors = useThemeColors();
  const tones = useSemanticTones();
  const status = deriveRegiaoStatus(row);
  const regiao = row.regiao === "SEM_CEP" ? "Sem CEP" : row.regiao || "—";
  const responsaveis = row.responsaveis ?? row.responsaveis_resumo?.length ?? 0;
  const resumo = (row.responsaveis_resumo || [])
    .slice(0, 2)
    .map((r) => r.motoboy_nome)
    .join(" · ");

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
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 10,
          marginBottom: 8,
        },
        title: { fontSize: 17, fontWeight: "800", color: colors.text, flex: 1 },
        meta: { fontSize: 14, fontWeight: "700", color: colors.text, marginTop: 4 },
        sub: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
        bar: { marginTop: 10 },
      }),
    [colors]
  );

  return (
    <TouchableOpacity
      style={styles.card}
      activeOpacity={0.85}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Região ${regiao}, ${status.label}, ${formatInteger(row.pedidos)} pacotes`}
    >
      <View style={styles.top}>
        <AppText style={styles.title} numberOfLines={1}>
          {regiao}
        </AppText>
        <StatusBadge label={status.label} semantic={STATUS_SEMANTIC[status.key]} />
      </View>
      <AppText style={styles.meta}>
        {formatInteger(row.entregues)} / {formatInteger(row.pedidos)} entregues
      </AppText>
      <AppText style={styles.sub}>
        {formatInteger(row.em_rota)} em rota · {formatInteger(row.ausente_ou_ocorrencias)} ocorrências
        {responsaveis ? ` · ${responsaveis} responsável${responsaveis === 1 ? "" : "eis"}` : ""}
      </AppText>
      {resumo ? (
        <AppText style={styles.sub} numberOfLines={1}>
          {resumo}
        </AppText>
      ) : null}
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
    </TouchableOpacity>
  );
}
