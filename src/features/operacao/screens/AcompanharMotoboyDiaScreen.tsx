import React, { useCallback, useMemo, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  TouchableOpacity,
  RefreshControl,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import AppText from "../../../components/ui/AppText";
import OperacaoEmptyState from "../components/OperacaoEmptyState";
import KpiCard from "../components/KpiCard";
import SegmentedProgressBar from "../components/SegmentedProgressBar";
import StatusBadge from "../components/StatusBadge";
import ServiceCard from "../components/ServiceCard";
import { useThemeColors } from "../../../theme/colors";
import { radius, space } from "../../../theme/spacing";
import { useSemanticTones, type SemanticKey } from "../../../theme/semantic";
import type { StaffStackParamList } from "../../../navigation/staffStackTypes";
import {
  getAcompanhamentoDia,
  getAcompanhamentoSaidasDia,
  type AcompanhamentoItem,
  type AcompanhamentoServicoBreakdown,
} from "../acompanhamentoApi";
import {
  abrirConsultaAcompanhamento,
  deriveStatus,
  fmtSLA,
  fmtUltimaEntrega,
  rotaStatusKey,
  rotaStatusLabel,
  type MotoboyStatusKey,
} from "../utils/acompanhamentoOperational";
import { formatInteger, formatPercent, ratioPercentOrZero } from "../utils/dashboardFormat";
import { formatDateLabel } from "../utils/periodoConsulta";

type Props = NativeStackScreenProps<StaffStackParamList, "AcompanharMotoboyDia">;

const STATUS_SEMANTIC: Record<MotoboyStatusKey, SemanticKey> = {
  sem_entrega: "route",
  finalizado: "success",
  com_ocorrencia: "danger",
  quase_concluido: "warning",
  em_andamento: "primary",
  critico: "danger",
};

const EMPTY_BREAKDOWN: AcompanhamentoServicoBreakdown = {
  total: 0,
  pendentes: 0,
  entregues: 0,
  ausentes: 0,
};

export default function AcompanharMotoboyDiaScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const tones = useSemanticTones();
  const {
    motoboyId,
    motoboyNome,
    data,
    pedidos: pedidosParam,
    entregues: entreguesParam,
    emRota: emRotaParam,
    ocorrencias: ocorrenciasParam,
    sla: slaParam,
    rotaStatus,
    cepPredominante,
    ultimaEntrega,
    entreguesD0,
    entreguesD1,
    pctD0,
    pctD1,
    estadoD1,
    sumShopee,
    sumMercado,
    sumAvulso,
  } = route.params;

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [item, setItem] = useState<AcompanhamentoItem | null>(null);
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof getAcompanhamentoSaidasDia>> | null>(
    null
  );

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
        nameRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
        summaryName: { flex: 1, fontSize: 18, fontWeight: "800", color: colors.text },
        summaryMeta: { fontSize: 13, color: colors.textSecondary },
        motivo: { fontSize: 13, fontWeight: "600", color: tones.warning.fg },
        kpiGrid: {
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: space.md,
        },
        progressWrap: { marginTop: 4, gap: 8 },
        progressMeta: { fontSize: 13, color: colors.textSecondary },
        prazoRow: { flexDirection: "row", gap: 8, marginBottom: space.md },
        prazoBlock: {
          flex: 1,
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.md,
          padding: space.sm,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
        },
        prazoLabel: { fontSize: 12, fontWeight: "700", color: colors.textSecondary },
        prazoValue: { fontSize: 20, fontWeight: "900", color: colors.text, marginTop: 4 },
        prazoFoot: { fontSize: 11, color: colors.textSecondary, marginTop: 4 },
        contextoCard: {
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.md,
          padding: space.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          marginBottom: space.md,
          gap: 8,
        },
        contextoLine: { fontSize: 13, color: colors.text, lineHeight: 19 },
        resumoText: { fontSize: 14, color: colors.text, lineHeight: 21 },
        retryBtn: {
          marginTop: 12,
          alignSelf: "center",
          paddingVertical: 10,
          paddingHorizontal: 16,
        },
        retryText: { color: colors.primary, fontWeight: "700" },
      }),
    [colors, tones]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [diaRes, saidasRes] = await Promise.all([
        getAcompanhamentoDia(data, { motoboyId, agrupar: "motoboy" }),
        getAcompanhamentoSaidasDia(motoboyId, { data, modo: "saidas" }),
      ]);
      const found =
        diaRes.items.find((r) => r.motoboy_id === motoboyId) ||
        diaRes.items[0] ||
        null;
      setItem(found);
      setDetail(saidasRes);
    } catch {
      setError("Não foi possível carregar o detalhe do motoboy.");
    } finally {
      setLoading(false);
    }
  }, [data, motoboyId]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const effective: AcompanhamentoItem = item || {
    data,
    motoboy_id: motoboyId,
    motoboy_nome: motoboyNome,
    pedidos: pedidosParam ?? 0,
    entregues: entreguesParam ?? 0,
    em_rota: emRotaParam ?? 0,
    ausente_ou_ocorrencias: ocorrenciasParam ?? 0,
    sla: slaParam ?? null,
    rota_status: rotaStatus,
    cep_predominante: cepPredominante,
    ultima_entrega: ultimaEntrega,
    entregues_d0: entreguesD0,
    entregues_d1: entreguesD1,
    pct_d0: pctD0 ?? undefined,
    pct_d1: pctD1 ?? undefined,
    estado_d1: estadoD1 ?? undefined,
    sum_shopee: sumShopee,
    sum_mercado: sumMercado,
    sum_avulso: sumAvulso,
  };

  const status = deriveStatus(effective);
  const ultima = fmtUltimaEntrega(effective.ultima_entrega);
  const rotaKey = rotaStatusKey(effective);
  const pedidos = effective.pedidos;
  const entregues = effective.entregues;
  const emRota = effective.em_rota;
  const ocorrencias = effective.ausente_ou_ocorrencias;
  const progressPct = ratioPercentOrZero(entregues, pedidos);
  const sla = effective.sla ?? slaParam ?? null;

  const por = detail?.por_servico;
  const shopeeBd = por?.shopee ?? EMPTY_BREAKDOWN;
  const mlBd = por?.mercado_livre ?? EMPTY_BREAKDOWN;
  const avulsoBd = por?.avulso ?? EMPTY_BREAKDOWN;

  const totalHoje = detail?.total_hoje ?? detail?.pendentes_hoje ?? pedidos;
  const pendentesHoje = detail?.pendentes_hoje ?? Math.max(0, pedidos - entregues - ocorrencias);
  const entreguesHoje = detail?.entregues_hoje ?? entregues;
  const ausentesHoje = detail?.ausentes_hoje ?? ocorrencias;

  const d0 = effective.entregues_d0 ?? entreguesD0 ?? 0;
  const d1 = effective.entregues_d1 ?? entreguesD1 ?? 0;
  const d0Pct = effective.pct_d0 ?? pctD0;
  const d1Pct = effective.pct_d1 ?? pctD1;
  const d1Estado = effective.estado_d1 ?? estadoD1;

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Detalhe do dia"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
      />

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
      >
        <View style={styles.summaryCard}>
          <View style={styles.nameRow}>
            <AppText style={styles.summaryName}>{motoboyNome}</AppText>
            <StatusBadge label={status.label} semantic={STATUS_SEMANTIC[status.key]} />
          </View>
          <AppText style={styles.summaryMeta}>Data: {formatDateLabel(data)}</AppText>
          {status.motivo?.phrase ? (
            <AppText style={styles.motivo}>{status.motivo.phrase}</AppText>
          ) : null}
          <View style={styles.progressWrap}>
            <SegmentedProgressBar
              total={pedidos}
              segments={[
                { value: entregues, color: tones.success.bar },
                { value: emRota, color: tones.route.bar },
                { value: ocorrencias, color: tones.danger.bar },
              ]}
            />
            <AppText style={styles.progressMeta}>
              Progresso {formatPercent(progressPct)} · SLA {fmtSLA(sla)}
            </AppText>
          </View>
        </View>

        {loading && !item && !detail ? (
          <ActivityIndicator size="large" color={colors.primary} style={{ marginVertical: 24 }} />
        ) : error ? (
          <>
            <OperacaoEmptyState message={error} icon="cloud-offline-outline" />
            <TouchableOpacity style={styles.retryBtn} onPress={() => void load()} accessibilityRole="button">
              <AppText style={styles.retryText}>Tentar novamente</AppText>
            </TouchableOpacity>
          </>
        ) : (
          <>
            <View style={styles.kpiGrid}>
              <KpiCard
                title="Pedidos"
                value={pedidos}
                icon="cube-outline"
                semantic="primary"
                variant="tonal"
                microLabel="Ver pedidos →"
                onPress={() =>
                  abrirConsultaAcompanhamento(navigation, {
                    data,
                    motoboyNome,
                  })
                }
              />
              <KpiCard
                title="Entregues"
                value={entregues}
                icon="checkmark-circle-outline"
                semantic="success"
                variant="tonal"
                progress={progressPct}
                microLabel="Ver pedidos →"
                onPress={() =>
                  abrirConsultaAcompanhamento(navigation, {
                    data,
                    status: "entregue",
                    motoboyNome,
                  })
                }
              />
              <KpiCard
                title="Em rota"
                value={emRota}
                icon="navigate-outline"
                semantic="route"
                variant="tonal"
                microLabel="Ver pedidos →"
                onPress={() =>
                  abrirConsultaAcompanhamento(navigation, {
                    data,
                    status: "saiu",
                    motoboyNome,
                  })
                }
              />
              <KpiCard
                title="Ocorrências"
                value={ocorrencias}
                icon="alert-circle-outline"
                semantic="danger"
                variant="tonal"
                microLabel="Ver pedidos →"
                onPress={() =>
                  abrirConsultaAcompanhamento(navigation, {
                    data,
                    status: "ausente",
                    motoboyNome,
                  })
                }
              />
            </View>

            <AppText style={styles.sectionTitle}>Prazo</AppText>
            <View style={styles.prazoRow}>
              <View style={styles.prazoBlock}>
                <AppText style={styles.prazoLabel}>D+0 · Mesmo dia</AppText>
                <AppText style={styles.prazoValue}>{formatInteger(d0)} entregues</AppText>
                <AppText style={styles.prazoFoot}>
                  {d0Pct != null ? `${formatPercent(d0Pct)} das saídas` : "—"}
                </AppText>
              </View>
              <View style={styles.prazoBlock}>
                <AppText style={styles.prazoLabel}>D+1 · Dia seguinte</AppText>
                <AppText style={styles.prazoValue}>{formatInteger(d1)} entregues</AppText>
                <AppText style={styles.prazoFoot}>
                  {d1Estado === "em_aberto"
                    ? "Em aberto"
                    : d1Estado === "em_andamento"
                      ? `${d1Pct != null ? formatPercent(d1Pct) : "—"} · em andamento`
                      : d1Pct != null
                        ? `${formatPercent(d1Pct)} das saídas`
                        : "—"}
                </AppText>
              </View>
            </View>

            <AppText style={styles.sectionTitle}>Volumes por serviço</AppText>
            <ServiceCard
              name="Shopee"
              icon="bag-handle-outline"
              semantic="marketplaceShopee"
              metrics={[
                { label: "Total", value: por ? shopeeBd.total : sumShopee ?? detail?.sum_shopee ?? 0 },
                { label: "Pendentes", value: shopeeBd.pendentes },
                { label: "Entregues", value: shopeeBd.entregues },
                { label: "Ocorrências", value: shopeeBd.ausentes },
              ]}
            />
            <ServiceCard
              name="Mercado Livre"
              icon="cart-outline"
              semantic="marketplaceML"
              metrics={[
                { label: "Total", value: por ? mlBd.total : sumMercado ?? detail?.sum_mercado ?? 0 },
                { label: "Pendentes", value: mlBd.pendentes },
                { label: "Entregues", value: mlBd.entregues },
                { label: "Ocorrências", value: mlBd.ausentes },
              ]}
            />
            <ServiceCard
              name="Avulso"
              icon="cube-outline"
              semantic="marketplaceAvulso"
              metrics={[
                { label: "Total", value: por ? avulsoBd.total : sumAvulso ?? detail?.sum_avulso ?? 0 },
                { label: "Pendentes", value: avulsoBd.pendentes },
                { label: "Entregues", value: avulsoBd.entregues },
                { label: "Ocorrências", value: avulsoBd.ausentes },
              ]}
            />

            <AppText style={styles.sectionTitle}>Contexto</AppText>
            <View style={styles.contextoCard}>
              <AppText style={styles.contextoLine}>Rota: {rotaStatusLabel(rotaKey)}</AppText>
              <AppText style={styles.contextoLine}>
                Região predominante: {effective.cep_predominante || cepPredominante || "Sem CEP"}
              </AppText>
              <AppText style={styles.contextoLine}>{ultima.text}</AppText>
            </View>

            <AppText style={styles.sectionTitle}>Resumo operacional</AppText>
            <View style={styles.summaryCard}>
              <AppText style={styles.resumoText}>
                {totalHoje} pedido{totalHoje !== 1 ? "s" : ""} neste dia: {pendentesHoje} pendente
                {pendentesHoje !== 1 ? "s" : ""}, {entreguesHoje} entregue
                {entreguesHoje !== 1 ? "s" : ""}, {ausentesHoje} ocorrência
                {ausentesHoje !== 1 ? "s" : ""}.
              </AppText>
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}
