import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Pressable,
  RefreshControl,
} from "react-native";
import type { DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { Ionicons } from "@expo/vector-icons";
import * as SecureStore from "expo-secure-store";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import AppText from "../../../components/ui/AppText";
import OperacaoFilterButton from "../components/OperacaoFilterButton";
import { OperacaoPeriodoFilterSheet } from "../components/OperacaoFilterSheet";
import OperacaoEmptyState from "../components/OperacaoEmptyState";
import FilterChip from "../components/FilterChip";
import KpiCard from "../components/KpiCard";
import MetricTrioCard from "../components/MetricTrioCard";
import MotoboyProgressCard from "../components/MotoboyProgressCard";
import RegiaoProgressCard from "../components/RegiaoProgressCard";
import SearchField from "../components/SearchField";
import SegmentedProgressBar from "../components/SegmentedProgressBar";
import { useThemeColors } from "../../../theme/colors";
import { radius, space } from "../../../theme/spacing";
import { useSemanticTones } from "../../../theme/semantic";
import type { StaffStackParamList } from "../../../navigation/staffStackTypes";
import {
  getAcompanhamentoDia,
  type AgruparModo,
  type AcompanhamentoItem,
  type AcompanhamentoTotais,
} from "../acompanhamentoApi";
import {
  abrirConsultaAcompanhamento,
  applyQuickFilterForAgrupar,
  computeTriagemCounts,
  emptyMessageForFilter,
  matchesPrazoFilter,
  sortAcompanhamentoItems,
  type PrazoFilterKey,
  type QuickFilterKey,
  type SortKey,
} from "../utils/acompanhamentoOperational";
import { formatPersonName } from "../../../utils/personName";
import { formatInteger, formatPercent, ratioPercentOrZero, barPercent } from "../utils/dashboardFormat";
import {
  buildPeriodo,
  formatDateLabel,
  formatYmd,
  type PeriodoConsulta,
  type PeriodoPreset,
} from "../utils/periodoConsulta";

const DIA_PRESETS: { key: PeriodoPreset; label: string; icon?: "calendar-outline" }[] = [
  { key: "hoje", label: "Hoje" },
  { key: "ontem", label: "Ontem" },
  { key: "outro", label: "Outro dia", icon: "calendar-outline" },
];

type FilterSectionKey = "situacao" | "ordenacao" | "visao";

function sumOperacional(list: AcompanhamentoItem[]) {
  return list.reduce(
    (acc, r) => ({
      pedidos: acc.pedidos + (r.pedidos || 0),
      entregues: acc.entregues + (r.entregues || 0),
      em_rota: acc.em_rota + (r.em_rota || 0),
      ausente_ou_ocorrencias: acc.ausente_ou_ocorrencias + (r.ausente_ou_ocorrencias || 0),
      entregues_d0: acc.entregues_d0 + (r.entregues_d0 || 0),
      entregues_d1: acc.entregues_d1 + (r.entregues_d1 || 0),
    }),
    { pedidos: 0, entregues: 0, em_rota: 0, ausente_ou_ocorrencias: 0, entregues_d0: 0, entregues_d1: 0 }
  );
}

type Props = NativeStackScreenProps<StaffStackParamList, "AcompanharOperacao">;

const AGRUPAR_KEY = "acompanhamentoAgrupar";

const QUICK_FILTERS: { key: QuickFilterKey; label: string }[] = [
  { key: "todos", label: "Todos" },
  { key: "criticos", label: "Críticos" },
  { key: "sem_entrega", label: "Sem entrega" },
  { key: "sem_rota", label: "Sem rota" },
  { key: "com_ocorrencia", label: "Encerrado c/ ocorrência" },
  { key: "carga_alta", label: "Carga elevada" },
  { key: "em_andamento", label: "Em andamento" },
  { key: "finalizados", label: "Finalizados" },
];

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: "alerta", label: "Mais críticos" },
  { key: "volume", label: "Maior volume" },
  { key: "sucesso", label: "Melhor desempenho" },
];

const EMPTY_TOTAIS: AcompanhamentoTotais = {
  pedidos: 0,
  entregues: 0,
  em_rota: 0,
  ausente_ou_ocorrencias: 0,
  sla: null,
  entrada_habilitada: false,
  entradas: null,
  saidas: null,
  pct_saida_sobre_entrada: null,
  aguardando_saida: null,
};

export default function AcompanharOperacaoScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const tones = useSemanticTones();
  const today = useMemo(() => formatYmd(new Date()), []);

  const [periodo, setPeriodo] = useState<PeriodoConsulta>(() => buildPeriodo("hoje"));
  const [agrupar, setAgrupar] = useState<AgruparModo>("motoboy");
  const [quickFilter, setQuickFilter] = useState<QuickFilterKey>("todos");
  const [prazoFilter, setPrazoFilter] = useState<PrazoFilterKey>("");
  const [sortKey, setSortKey] = useState<SortKey>("alerta");
  const [items, setItems] = useState<AcompanhamentoItem[]>([]);
  const [triagemItems, setTriagemItems] = useState<AcompanhamentoItem[]>([]);
  const [totais, setTotais] = useState<AcompanhamentoTotais>(EMPTY_TOTAIS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filterSheetVisible, setFilterSheetVisible] = useState(false);
  const [draftPeriodo, setDraftPeriodo] = useState<PeriodoConsulta>(() => buildPeriodo("hoje"));
  const [draftQuickFilter, setDraftQuickFilter] = useState<QuickFilterKey>("todos");
  const [draftSortKey, setDraftSortKey] = useState<SortKey>("alerta");
  const [draftAgrupar, setDraftAgrupar] = useState<AgruparModo>("motoboy");
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [openSections, setOpenSections] = useState<Record<FilterSectionKey, boolean>>({
    situacao: false,
    ordenacao: false,
    visao: false,
  });
  const [filtroBusca, setFiltroBusca] = useState("");
  const loadSeq = useRef(0);
  const dataRef = periodo.dataInicio;

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { padding: space.md, paddingBottom: 40 },
        sectionTitle: { fontSize: 16, fontWeight: "800", color: colors.text, marginBottom: 6 },
        sectionHint: { fontSize: 13, color: colors.textSecondary, marginBottom: 12 },
        eyebrow: {
          fontSize: 11,
          fontWeight: "700",
          color: colors.textSecondary,
          textTransform: "uppercase",
          letterSpacing: 0.6,
          marginBottom: 4,
        },
        kpiGrid: {
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: space.md,
        },
        flowCard: {
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.lg,
          padding: space.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          marginBottom: space.md,
        },
        flowTop: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 8,
          marginBottom: 10,
        },
        flowTitle: { fontSize: 15, fontWeight: "800", color: colors.text },
        flowMeta: { fontSize: 12, color: colors.textSecondary, flexShrink: 1, textAlign: "right" },
        flowTrack: {
          height: 10,
          borderRadius: radius.full,
          backgroundColor: colors.inputBackground,
          overflow: "hidden",
          marginBottom: 10,
        },
        flowFill: {
          height: "100%",
          borderRadius: radius.full,
          backgroundColor: tones.primary.bar,
        },
        flowLabels: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
        flowLabel: { fontSize: 11, color: colors.textSecondary, fontWeight: "600" },
        prazoRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 8 },
        prazoCard: {
          flexGrow: 1,
          flexBasis: "46%",
          minWidth: 140,
          padding: space.sm,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.backgroundCard,
        },
        prazoCardOn: {
          borderColor: colors.primary,
          backgroundColor: colors.primarySoft,
        },
        prazoLabel: { fontSize: 12, fontWeight: "700", color: colors.textSecondary },
        prazoValue: { fontSize: 22, fontWeight: "900", color: colors.text, marginTop: 4 },
        prazoFoot: { fontSize: 11, color: colors.textSecondary, marginTop: 4 },
        servicoPrazo: { fontSize: 12, color: colors.textSecondary, marginBottom: space.md },
        progressWrap: {
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.lg,
          padding: space.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
          marginBottom: space.md,
        },
        progressTitle: { fontSize: 15, fontWeight: "800", color: colors.text, marginBottom: 10 },
        progressLegend: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginBottom: 8 },
        legendItem: { flexDirection: "row", alignItems: "center", gap: 6 },
        legendDot: { width: 8, height: 8, borderRadius: 999 },
        legendText: { fontSize: 12, color: colors.textSecondary },
        progressMeta: { fontSize: 13, color: colors.textSecondary, marginTop: 8 },
        chipsRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: space.sm },
        sortRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: space.md },
        banner: {
          backgroundColor: tones.warning.bg,
          borderRadius: radius.sm,
          borderWidth: 1,
          borderColor: tones.warning.border,
          padding: space.sm,
          marginBottom: space.sm,
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        },
        bannerText: { flex: 1, fontSize: 12, fontWeight: "600", color: tones.warning.fg },
        bannerClear: { fontSize: 12, fontWeight: "800", color: tones.warning.fg },
        filterSection: {
          borderWidth: 1,
          borderColor: colors.border,
          borderRadius: radius.md,
          backgroundColor: colors.backgroundCard,
          marginBottom: 8,
          overflow: "hidden",
        },
        filterSectionHeader: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 12,
          minHeight: 48,
        },
        filterSectionTitleWrap: { flex: 1, minWidth: 0 },
        filterSectionTitle: { fontSize: 14, fontWeight: "800", color: colors.text },
        filterSectionSummary: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
        filterSectionBody: { paddingHorizontal: 12, paddingBottom: 12 },
        visaoBtn: {
          minHeight: 44,
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: radius.sm,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.inputBackground,
          marginBottom: 8,
          justifyContent: "center",
        },
        visaoBtnOn: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
        visaoBtnText: { fontSize: 14, fontWeight: "700", color: colors.text },
        visaoBtnSub: { fontSize: 11, color: colors.textSecondary, marginTop: 2 },
        retryBtn: {
          marginTop: 12,
          alignSelf: "center",
          paddingVertical: 10,
          paddingHorizontal: 16,
          minHeight: 44,
          justifyContent: "center",
        },
        retryText: { color: colors.primary, fontWeight: "700" },
      }),
    [colors, tones]
  );

  useEffect(() => {
    void SecureStore.getItemAsync(AGRUPAR_KEY)
      .then((v) => {
        if (v === "motoboy" || v === "regiao") setAgrupar(v);
      })
      .catch(() => undefined);
  }, []);

  // Evita tap em linha antiga com data/agrupar já trocados.
  useEffect(() => {
    setItems([]);
    setTriagemItems([]);
    setTotais(EMPTY_TOTAIS);
  }, [agrupar, dataRef]);

  const persistAgrupar = useCallback((modo: AgruparModo) => {
    setAgrupar(modo);
    void SecureStore.setItemAsync(AGRUPAR_KEY, modo).catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await getAcompanhamentoDia(dataRef, { agrupar });
      if (seq !== loadSeq.current) return;
      setItems(res.items);
      setTotais(res.totais ?? EMPTY_TOTAIS);
      if (agrupar === "regiao") {
        try {
          const motoboyRes = await getAcompanhamentoDia(dataRef, { agrupar: "motoboy" });
          if (seq !== loadSeq.current) return;
          setTriagemItems(motoboyRes.items);
        } catch {
          if (seq !== loadSeq.current) return;
          setTriagemItems([]);
        }
      } else {
        setTriagemItems(res.items);
      }
    } catch {
      if (seq !== loadSeq.current) return;
      setError("Não foi possível carregar o acompanhamento.");
      setItems([]);
      setTriagemItems([]);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [agrupar, dataRef]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const filteredItems = useMemo(() => {
    let list = applyQuickFilterForAgrupar(items, quickFilter, agrupar);
    list = list.filter((row) => matchesPrazoFilter(row, prazoFilter));
    const q = filtroBusca.trim().toLocaleLowerCase("pt-BR");
    if (q) {
      list = list.filter((row) => {
        const nome = (row.motoboy_nome || "").toLocaleLowerCase("pt-BR");
        const cep = (row.cep_predominante || row.regiao || "").toLocaleLowerCase("pt-BR");
        return nome.includes(q) || cep.includes(q);
      });
    }
    return sortAcompanhamentoItems(list, sortKey);
  }, [agrupar, filtroBusca, items, prazoFilter, quickFilter, sortKey]);

  const triagem = useMemo(() => computeTriagemCounts(triagemItems), [triagemItems]);

  const listFilterActive =
    quickFilter !== "todos" || Boolean(prazoFilter) || Boolean(filtroBusca.trim());

  const kpiOps = useMemo(() => {
    if (listFilterActive) return sumOperacional(filteredItems);
    return {
      pedidos: totais.pedidos,
      entregues: totais.entregues,
      em_rota: totais.em_rota,
      ausente_ou_ocorrencias: totais.ausente_ou_ocorrencias,
      entregues_d0: totais.entregues_d0 ?? totais.prazo?.entregues_d0 ?? 0,
      entregues_d1: totais.entregues_d1 ?? totais.prazo?.entregues_d1 ?? 0,
    };
  }, [filteredItems, listFilterActive, totais]);

  const saidasBase = listFilterActive ? kpiOps.pedidos : totais.saidas ?? totais.pedidos;
  const entreguesPct = useMemo(
    () => ratioPercentOrZero(kpiOps.entregues, saidasBase),
    [kpiOps.entregues, saidasBase]
  );
  const emRotaPct = useMemo(
    () => ratioPercentOrZero(kpiOps.em_rota, saidasBase),
    [kpiOps.em_rota, saidasBase]
  );
  const ocorrenciasPct = useMemo(
    () => ratioPercentOrZero(kpiOps.ausente_ou_ocorrencias, saidasBase),
    [kpiOps.ausente_ou_ocorrencias, saidasBase]
  );
  const fluxoPct = useMemo(
    () => barPercent(totais.saidas ?? 0, totais.entradas ?? 0),
    [totais.entradas, totais.saidas]
  );
  const progressoPct = useMemo(
    () => ratioPercentOrZero(kpiOps.entregues, kpiOps.pedidos),
    [kpiOps.entregues, kpiOps.pedidos]
  );

  const filterActiveCount =
    (periodo.preset !== "hoje" ? 1 : 0) +
    (prazoFilter ? 1 : 0) +
    (quickFilter !== "todos" ? 1 : 0) +
    (sortKey !== "alerta" ? 1 : 0) +
    (agrupar === "regiao" ? 1 : 0);
  const resumoTitle = dataRef === today ? "Resumo de hoje" : "Resumo do dia";

  const prazo = totais.prazo;
  const prazoServico = listFilterActive ? null : totais.prazo_por_servico;

  const toggleSection = (key: FilterSectionKey) => {
    setOpenSections((atual) => ({ ...atual, [key]: !atual[key] }));
  };

  const onSelectDraftPreset = (key: PeriodoPreset) => {
    if (key === "outro") {
      setDraftPeriodo((atual) => ({ ...atual, preset: "outro" }));
      setShowDatePicker(true);
      return;
    }
    setShowDatePicker(false);
    setDraftPeriodo(buildPeriodo(key));
  };

  const onChangeDate = (event: DateTimePickerEvent, selectedDate?: Date) => {
    if (event.type === "dismissed") {
      setShowDatePicker(false);
      return;
    }
    if (!selectedDate) return;
    setDraftPeriodo(buildPeriodo("outro", formatYmd(selectedDate)));
    setShowDatePicker(false);
  };

  const openMotoboy = (row: AcompanhamentoItem) => {
    if (row.motoboy_id == null) return;
    navigation.navigate("AcompanharMotoboyDia", {
      motoboyId: row.motoboy_id,
      motoboyNome: formatPersonName(row.motoboy_nome || ""),
      data: dataRef,
      pedidos: row.pedidos,
      entregues: row.entregues,
      emRota: row.em_rota,
      ocorrencias: row.ausente_ou_ocorrencias,
      sla: row.sla ?? null,
      rotaStatus: row.rota_status ?? null,
      cepPredominante: row.cep_predominante ?? row.regiao ?? null,
      ultimaEntrega: row.ultima_entrega ?? null,
      entreguesD0: row.entregues_d0 ?? 0,
      entreguesD1: row.entregues_d1 ?? 0,
      pctD0: row.pct_d0 ?? null,
      pctD1: row.pct_d1 ?? null,
      estadoD1: row.estado_d1 ?? null,
      sumShopee: row.sum_shopee ?? 0,
      sumMercado: row.sum_mercado ?? 0,
      sumAvulso: row.sum_avulso ?? 0,
    });
  };

  const openRegiao = (row: AcompanhamentoItem) => {
    navigation.navigate("AcompanharRegiaoDia", {
      regiao: row.regiao || "SEM_CEP",
      data: dataRef,
      pedidos: row.pedidos,
      entregues: row.entregues,
      emRota: row.em_rota,
      ocorrencias: row.ausente_ou_ocorrencias,
      responsaveis: row.responsaveis_resumo ?? [],
    });
  };

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Acompanhamento"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
        rightElement={
          <OperacaoFilterButton
            activeCount={filterActiveCount}
            onPress={() => {
              setDraftPeriodo(periodo);
              setDraftQuickFilter(quickFilter);
              setDraftSortKey(sortKey);
              setDraftAgrupar(agrupar);
              setOpenSections({ situacao: false, ordenacao: false, visao: false });
              setShowDatePicker(false);
              setFilterSheetVisible(true);
            }}
          />
        }
      />

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load()} />}
        keyboardShouldPersistTaps="handled"
      >
        <AppText style={styles.sectionTitle}>{resumoTitle}</AppText>
        <AppText style={styles.sectionHint}>Data: {formatDateLabel(dataRef)}</AppText>

        {loading && items.length === 0 ? (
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
                title="Entregues"
                value={Math.round(entreguesPct)}
                valueSuffix="%"
                subtitle={`${formatInteger(kpiOps.entregues)} de ${formatInteger(saidasBase)} expedidos`}
                icon="checkmark-circle-outline"
                semantic="success"
                variant="filledSoft"
                progress={entreguesPct}
                microLabel="Ver pedidos →"
                onPress={() =>
                  abrirConsultaAcompanhamento(navigation, { data: dataRef, status: "entregue" })
                }
              />
              <KpiCard
                title="Em rota"
                value={kpiOps.em_rota}
                subtitle={`${formatPercent(emRotaPct)} dos expedidos`}
                icon="navigate-outline"
                semantic="route"
                variant="tonal"
                progress={emRotaPct}
                microLabel="Ver pedidos →"
                onPress={() =>
                  abrirConsultaAcompanhamento(navigation, { data: dataRef, status: "saiu" })
                }
              />
              <KpiCard
                title="Ocorrências"
                value={kpiOps.ausente_ou_ocorrencias}
                subtitle={`${formatPercent(ocorrenciasPct)} dos expedidos`}
                icon="alert-circle-outline"
                semantic="danger"
                variant="tonal"
                progress={ocorrenciasPct}
                microLabel="Ver pedidos →"
                onPress={() =>
                  abrirConsultaAcompanhamento(navigation, { data: dataRef, status: "ausente" })
                }
              />
              {!listFilterActive && totais.entrada_habilitada ? (
                <KpiCard
                  title="Entradas"
                  value={totais.entradas ?? 0}
                  subtitle="Registradas no dia"
                  icon="download-outline"
                  semantic="primary"
                  variant="tonal"
                />
              ) : null}
              {!listFilterActive && totais.entrada_habilitada ? (
                <KpiCard
                  title="Aguardando saída*"
                  value={totais.aguardando_saida ?? Math.max(0, (totais.entradas ?? 0) - (totais.saidas ?? 0))}
                  subtitle="Estimativa: entradas − saídas"
                  icon="time-outline"
                  semantic="warning"
                  variant="tonal"
                />
              ) : null}
            </View>

            {(listFilterActive || prazo || prazoServico) && (
              <>
                <AppText style={styles.eyebrow}>Prazo</AppText>
                <View style={styles.prazoRow}>
                  <Pressable
                    style={[styles.prazoCard, prazoFilter === "d0" && styles.prazoCardOn]}
                    onPress={() => setPrazoFilter((atual) => (atual === "d0" ? "" : "d0"))}
                    accessibilityRole="button"
                    accessibilityState={{ selected: prazoFilter === "d0" }}
                  >
                    <AppText style={styles.prazoLabel}>No mesmo dia (D+0)</AppText>
                    <AppText style={styles.prazoValue}>
                      {formatInteger(
                        listFilterActive
                          ? kpiOps.entregues_d0
                          : prazo?.entregues_d0 ?? totais.entregues_d0 ?? 0
                      )}
                    </AppText>
                    <AppText style={styles.prazoFoot}>
                      {formatPercent(
                        listFilterActive
                          ? ratioPercentOrZero(kpiOps.entregues_d0, saidasBase)
                          : prazo?.pct_d0 ?? totais.pct_d0 ?? 0
                      )}{" "}
                      das saídas
                    </AppText>
                  </Pressable>
                  <Pressable
                    style={[styles.prazoCard, prazoFilter === "d1" && styles.prazoCardOn]}
                    onPress={() => setPrazoFilter((atual) => (atual === "d1" ? "" : "d1"))}
                    accessibilityRole="button"
                    accessibilityState={{ selected: prazoFilter === "d1" }}
                  >
                    <AppText style={styles.prazoLabel}>No dia seguinte (D+1)</AppText>
                    <AppText style={styles.prazoValue}>
                      {formatInteger(
                        listFilterActive
                          ? kpiOps.entregues_d1
                          : prazo?.entregues_d1 ?? totais.entregues_d1 ?? 0
                      )}
                    </AppText>
                    <AppText style={styles.prazoFoot}>
                      {listFilterActive
                        ? `${formatPercent(ratioPercentOrZero(kpiOps.entregues_d1, saidasBase))} das saídas`
                        : (prazo?.estado_d1 ?? totais.estado_d1) === "em_aberto"
                          ? "Em aberto"
                          : (prazo?.estado_d1 ?? totais.estado_d1) === "em_andamento"
                            ? `${formatPercent(prazo?.pct_d1 ?? totais.pct_d1 ?? 0)} · em andamento`
                            : `${formatPercent(prazo?.pct_d1 ?? totais.pct_d1 ?? 0)} das saídas`}
                    </AppText>
                  </Pressable>
                </View>
                {prazoServico ? (
                  <AppText style={styles.servicoPrazo}>
                    Por serviço · D+0: Shopee {formatInteger(prazoServico.shopee.entregues_d0)} · ML{" "}
                    {formatInteger(prazoServico.mercado_livre.entregues_d0)} · Avulso{" "}
                    {formatInteger(prazoServico.avulso.entregues_d0)}
                  </AppText>
                ) : null}
              </>
            )}

            {!listFilterActive && totais.entrada_habilitada ? (
              <View style={styles.flowCard}>
                <View style={styles.flowTop}>
                  <AppText style={styles.flowTitle}>Fluxo da operação</AppText>
                  <AppText style={styles.flowMeta}>
                    {formatInteger(totais.saidas ?? 0)} saídas
                    {totais.entradas
                      ? ` · ${formatPercent(ratioPercentOrZero(totais.saidas ?? 0, totais.entradas))} das entradas`
                      : ""}
                  </AppText>
                </View>
                <View style={styles.flowTrack}>
                  <View style={[styles.flowFill, { width: `${fluxoPct}%` }]} />
                </View>
                <View style={styles.flowLabels}>
                  <AppText style={styles.flowLabel}>Recebidos {formatInteger(totais.entradas ?? 0)}</AppText>
                  <AppText style={styles.flowLabel}>Expedidos {formatInteger(totais.saidas ?? 0)}</AppText>
                  <AppText style={styles.flowLabel}>Em rota {formatInteger(totais.em_rota)}</AppText>
                  <AppText style={styles.flowLabel}>Entregues {formatInteger(totais.entregues)}</AppText>
                </View>
              </View>
            ) : null}

            {!listFilterActive && totais.entrada_habilitada ? (
              <MetricTrioCard
                title="Volume do dia × saídas"
                items={[
                  {
                    label: "Total que entrou",
                    value: totais.entradas ?? 0,
                    semantic: "primary",
                    icon: "download-outline",
                  },
                  {
                    label: "Saídas",
                    value: totais.saidas ?? 0,
                    semantic: "success",
                    icon: "arrow-up-circle-outline",
                  },
                  {
                    label: "% saída",
                    value: totais.pct_saida_sobre_entrada != null ? totais.pct_saida_sobre_entrada : "—",
                    semantic: "collection",
                    icon: "analytics-outline",
                    isPercent: totais.pct_saida_sobre_entrada != null,
                  },
                ]}
              />
            ) : null}

            <View style={styles.progressWrap}>
              <AppText style={styles.progressTitle}>Progresso geral</AppText>
              <View style={styles.progressLegend}>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: tones.success.bar }]} />
                  <AppText style={styles.legendText}>Entregues</AppText>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: tones.route.bar }]} />
                  <AppText style={styles.legendText}>Em rota</AppText>
                </View>
                <View style={styles.legendItem}>
                  <View style={[styles.legendDot, { backgroundColor: tones.danger.bar }]} />
                  <AppText style={styles.legendText}>Ocorrências</AppText>
                </View>
              </View>
              <SegmentedProgressBar
                total={kpiOps.pedidos}
                segments={[
                  { value: kpiOps.entregues, color: tones.success.bar },
                  { value: kpiOps.em_rota, color: tones.route.bar },
                  { value: kpiOps.ausente_ou_ocorrencias, color: tones.danger.bar },
                ]}
                accessibilityLabel={`Progresso: ${formatInteger(kpiOps.entregues)} de ${formatInteger(kpiOps.pedidos)} entregues`}
              />
              <AppText style={styles.progressMeta}>
                {formatInteger(kpiOps.entregues)} / {formatInteger(kpiOps.pedidos)} entregues ·{" "}
                {formatPercent(progressoPct)} concluído
              </AppText>
            </View>

            {prazoFilter ? (
              <View style={styles.banner}>
                <AppText style={styles.bannerText}>
                  Filtro de prazo: {prazoFilter === "d0" ? "D+0 (mesmo dia)" : "D+1 (dia seguinte)"}
                </AppText>
                <Pressable onPress={() => setPrazoFilter("")}>
                  <AppText style={styles.bannerClear}>Limpar</AppText>
                </Pressable>
              </View>
            ) : null}

            <AppText style={styles.sectionTitle}>
              {agrupar === "motoboy" ? "Motoboys" : "Regiões"}
            </AppText>
            {quickFilter !== "todos" || sortKey !== "alerta" || agrupar === "regiao" ? (
              <View style={styles.banner}>
                <AppText style={styles.bannerText}>
                  {[
                    quickFilter !== "todos"
                      ? QUICK_FILTERS.find((f) => f.key === quickFilter)?.label
                      : null,
                    sortKey !== "alerta"
                      ? `Ordenação: ${SORT_OPTIONS.find((s) => s.key === sortKey)?.label}`
                      : null,
                    agrupar === "regiao" ? "Visão: região (CEP)" : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </AppText>
                <Pressable
                  onPress={() => {
                    setQuickFilter("todos");
                    setSortKey("alerta");
                    if (agrupar === "regiao") persistAgrupar("motoboy");
                  }}
                >
                  <AppText style={styles.bannerClear}>Limpar</AppText>
                </Pressable>
              </View>
            ) : null}
            <SearchField
              value={filtroBusca}
              onChangeText={setFiltroBusca}
              placeholder={agrupar === "motoboy" ? "Filtrar por motoboy ou CEP" : "Filtrar por região/CEP"}
            />

            {items.length === 0 ? (
              <OperacaoEmptyState message="Sem dados para a data selecionada." />
            ) : filteredItems.length === 0 ? (
              <OperacaoEmptyState
                message={
                  filtroBusca.trim()
                    ? agrupar === "motoboy"
                      ? "Nenhum motoboy encontrado."
                      : "Nenhuma região encontrada."
                    : emptyMessageForFilter(quickFilter)
                }
              />
            ) : agrupar === "motoboy" ? (
              filteredItems.map((row) => (
                <MotoboyProgressCard
                  key={`m-${row.motoboy_id}-${row.data}`}
                  row={row}
                  onPress={() => {
                    if (!loading) openMotoboy(row);
                  }}
                />
              ))
            ) : (
              filteredItems.map((row) => (
                <RegiaoProgressCard
                  key={`r-${row.regiao}-${row.data}`}
                  row={row}
                  onPress={() => {
                    if (!loading) openRegiao(row);
                  }}
                />
              ))
            )}
          </>
        )}
      </ScrollView>

      <OperacaoPeriodoFilterSheet
        visible={filterSheetVisible}
        draft={draftPeriodo}
        showDatePicker={showDatePicker}
        presets={DIA_PRESETS}
        pickerDate={draftPeriodo.dataInicio}
        onClose={() => {
          setFilterSheetVisible(false);
          setShowDatePicker(false);
        }}
        onClear={() => {
          setDraftPeriodo(buildPeriodo("hoje"));
          setDraftQuickFilter("todos");
          setDraftSortKey("alerta");
          setDraftAgrupar("motoboy");
          setShowDatePicker(false);
        }}
        onApply={() => {
          setPeriodo(draftPeriodo);
          setQuickFilter(draftQuickFilter);
          setSortKey(draftSortKey);
          if (draftAgrupar !== agrupar) persistAgrupar(draftAgrupar);
          setFilterSheetVisible(false);
          setShowDatePicker(false);
        }}
        onSelectPreset={onSelectDraftPreset}
        onDateChange={onChangeDate}
        extra={
          <>
            <View style={styles.filterSection}>
              <Pressable
                style={styles.filterSectionHeader}
                onPress={() => toggleSection("situacao")}
                accessibilityRole="button"
                accessibilityState={{ expanded: openSections.situacao }}
              >
                <Ionicons
                  name={openSections.situacao ? "chevron-down" : "chevron-forward"}
                  size={18}
                  color={colors.textSecondary}
                />
                <View style={styles.filterSectionTitleWrap}>
                  <AppText style={styles.filterSectionTitle}>Situação</AppText>
                  <AppText style={styles.filterSectionSummary}>
                    {QUICK_FILTERS.find((f) => f.key === draftQuickFilter)?.label || "Todos"}
                  </AppText>
                </View>
              </Pressable>
              {openSections.situacao ? (
                <View style={styles.filterSectionBody}>
                  <View style={styles.chipsRow}>
                    {QUICK_FILTERS.map((f) => {
                      const count =
                        f.key === "sem_entrega"
                          ? triagem.sem_entrega
                          : f.key === "sem_rota"
                            ? triagem.sem_rota
                            : f.key === "com_ocorrencia"
                              ? triagem.com_ocorrencia
                              : f.key === "carga_alta"
                                ? triagem.carga_alta
                                : null;
                      return (
                        <FilterChip
                          key={f.key}
                          label={count != null && count > 0 ? `${f.label} (${count})` : f.label}
                          selected={draftQuickFilter === f.key}
                          onPress={() => setDraftQuickFilter(f.key)}
                        />
                      );
                    })}
                  </View>
                </View>
              ) : null}
            </View>

            <View style={styles.filterSection}>
              <Pressable
                style={styles.filterSectionHeader}
                onPress={() => toggleSection("ordenacao")}
                accessibilityRole="button"
                accessibilityState={{ expanded: openSections.ordenacao }}
              >
                <Ionicons
                  name={openSections.ordenacao ? "chevron-down" : "chevron-forward"}
                  size={18}
                  color={colors.textSecondary}
                />
                <View style={styles.filterSectionTitleWrap}>
                  <AppText style={styles.filterSectionTitle}>Ordenação</AppText>
                  <AppText style={styles.filterSectionSummary}>
                    {SORT_OPTIONS.find((s) => s.key === draftSortKey)?.label || "Mais críticos"}
                  </AppText>
                </View>
              </Pressable>
              {openSections.ordenacao ? (
                <View style={styles.filterSectionBody}>
                  <View style={styles.sortRow}>
                    {SORT_OPTIONS.map((s) => (
                      <FilterChip
                        key={s.key}
                        label={s.label}
                        selected={draftSortKey === s.key}
                        onPress={() => setDraftSortKey(s.key)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
            </View>

            <View style={styles.filterSection}>
              <Pressable
                style={styles.filterSectionHeader}
                onPress={() => toggleSection("visao")}
                accessibilityRole="button"
                accessibilityState={{ expanded: openSections.visao }}
              >
                <Ionicons
                  name={openSections.visao ? "chevron-down" : "chevron-forward"}
                  size={18}
                  color={colors.textSecondary}
                />
                <View style={styles.filterSectionTitleWrap}>
                  <AppText style={styles.filterSectionTitle}>Visão</AppText>
                  <AppText style={styles.filterSectionSummary}>
                    {draftAgrupar === "regiao" ? "Por região (CEP)" : "Por motoboy"}
                  </AppText>
                </View>
              </Pressable>
              {openSections.visao ? (
                <View style={styles.filterSectionBody}>
                  <Pressable
                    style={[styles.visaoBtn, draftAgrupar === "motoboy" && styles.visaoBtnOn]}
                    onPress={() => setDraftAgrupar("motoboy")}
                    accessibilityRole="button"
                    accessibilityState={{ selected: draftAgrupar === "motoboy" }}
                  >
                    <AppText style={styles.visaoBtnText}>Por motoboy</AppText>
                    <AppText style={styles.visaoBtnSub}>Lista individual com progresso</AppText>
                  </Pressable>
                  <Pressable
                    style={[styles.visaoBtn, draftAgrupar === "regiao" && styles.visaoBtnOn]}
                    onPress={() => setDraftAgrupar("regiao")}
                    accessibilityRole="button"
                    accessibilityState={{ selected: draftAgrupar === "regiao" }}
                  >
                    <AppText style={styles.visaoBtnText}>Por região (CEP)</AppText>
                    <AppText style={styles.visaoBtnSub}>Concentração regional por prefixo</AppText>
                  </Pressable>
                </View>
              ) : null}
            </View>
          </>
        }
      />
    </View>
  );
}
