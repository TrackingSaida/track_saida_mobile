import React, { useMemo } from "react";
import { View, StyleSheet, ScrollView, Pressable } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import AppText from "../../../components/ui/AppText";
import KpiCard from "../components/KpiCard";
import SegmentedProgressBar from "../components/SegmentedProgressBar";
import { useThemeColors } from "../../../theme/colors";
import { radius, space } from "../../../theme/spacing";
import { useSemanticTones } from "../../../theme/semantic";
import type { StaffStackParamList } from "../../../navigation/staffStackTypes";
import { formatPersonName } from "../../../utils/personName";
import { formatInteger, formatPercent, ratioPercentOrZero } from "../utils/dashboardFormat";
import { formatDateLabel } from "../utils/periodoConsulta";

type Props = NativeStackScreenProps<StaffStackParamList, "AcompanharRegiaoDia">;

export default function AcompanharRegiaoDiaScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const tones = useSemanticTones();
  const { regiao, data, pedidos, entregues, emRota, ocorrencias, responsaveis } = route.params;
  const titulo = regiao === "SEM_CEP" ? "Sem CEP" : `Região ${regiao}`;
  const progressPct = ratioPercentOrZero(entregues, pedidos);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { padding: space.md, paddingBottom: 32 },
        sectionTitle: { fontSize: 16, fontWeight: "800", color: colors.text, marginBottom: 10 },
        summaryCard: {
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.lg,
          padding: space.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          marginBottom: space.md,
          gap: 8,
        },
        title: { fontSize: 20, fontWeight: "800", color: colors.text },
        meta: { fontSize: 13, color: colors.textSecondary },
        kpiGrid: {
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: space.md,
        },
        progressMeta: { fontSize: 13, color: colors.textSecondary, marginTop: 8 },
        row: {
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.md,
          padding: space.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          marginBottom: space.sm,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
        },
        rowName: { flex: 1, fontSize: 15, fontWeight: "700", color: colors.text },
        rowMeta: { fontSize: 13, fontWeight: "700", color: colors.primary },
        empty: { fontSize: 13, color: colors.textSecondary },
      }),
    [colors]
  );

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Detalhe da região"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
      />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.summaryCard}>
          <AppText style={styles.title}>{titulo}</AppText>
          <AppText style={styles.meta}>Data: {formatDateLabel(data)}</AppText>
          <SegmentedProgressBar
            total={pedidos}
            segments={[
              { value: entregues, color: tones.success.bar },
              { value: emRota, color: tones.route.bar },
              { value: ocorrencias, color: tones.danger.bar },
            ]}
          />
          <AppText style={styles.progressMeta}>
            {formatInteger(entregues)} / {formatInteger(pedidos)} entregues · {formatPercent(progressPct)}
          </AppText>
        </View>

        <View style={styles.kpiGrid}>
          <KpiCard title="Pacotes" value={pedidos} icon="cube-outline" semantic="primary" variant="tonal" />
          <KpiCard
            title="Entregues"
            value={entregues}
            icon="checkmark-circle-outline"
            semantic="success"
            variant="tonal"
            progress={progressPct}
          />
          <KpiCard title="Em rota" value={emRota} icon="navigate-outline" semantic="route" variant="tonal" />
          <KpiCard
            title="Ocorrências"
            value={ocorrencias}
            icon="alert-circle-outline"
            semantic="danger"
            variant="tonal"
          />
        </View>

        <AppText style={styles.sectionTitle}>Responsáveis</AppText>
        {responsaveis.length === 0 ? (
          <AppText style={styles.empty}>Nenhum motoboy identificado nesta região.</AppText>
        ) : (
          responsaveis.map((r) => (
            <Pressable
              key={r.motoboy_id}
              style={styles.row}
              onPress={() =>
                navigation.navigate("AcompanharMotoboyDia", {
                  motoboyId: r.motoboy_id,
                  motoboyNome: formatPersonName(r.motoboy_nome || ""),
                  data,
                })
              }
              accessibilityRole="button"
              accessibilityLabel={`Abrir detalhe de ${r.motoboy_nome}`}
            >
              <AppText style={styles.rowName} numberOfLines={2}>
                {formatPersonName(r.motoboy_nome || "")}
              </AppText>
              <AppText style={styles.rowMeta}>
                {formatInteger(r.pedidos)} pacote{r.pedidos === 1 ? "" : "s"}
              </AppText>
            </Pressable>
          ))
        )}
      </ScrollView>
    </View>
  );
}
