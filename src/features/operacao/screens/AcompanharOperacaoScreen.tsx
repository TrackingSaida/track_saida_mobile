import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  Platform,
} from "react-native";
import DateTimePicker, { type DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import * as SecureStore from "expo-secure-store";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import AppText from "../../../components/ui/AppText";
import OperacaoFilterButton from "../components/OperacaoFilterButton";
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
import { formatDateLabel, formatYmd, parseYmd } from "../utils/periodoConsulta";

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

  const [dataRef, setDataRef] = useState(today);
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
  const [draftDate, setDraftDate] = useState(today);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [filtroBusca, setFiltroBusca] = useState("");
  const loadSeq = useRef(0);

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
        triagemCard: {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          padding: space.sm + 2,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.backgroundCard,
          marginBottom: 8,
        },
        triagemIcon: {
          width: 34,
          height: 34,
          borderRadius: 10,
          alignItems: "center",
          justifyContent: "center",
        },
        triagemBody: { flex: 1, minWidth: 0 },
        triagemTitle: { fontSize: 13, fontWeight: "800", color: colors.text },
        triagemSub: { fontSize: 11, color: colors.textSecondary, marginTop: 2 },
        triagemAction: { fontSize: 12, fontWeight: "700", color: colors.primary },
        note: {
          backgroundColor: tones.primary.bg,
          borderRadius: radius.sm,
          padding: space.sm,
          marginBottom: space.md,
        },
        noteText: { fontSize: 11, color: tones.primary.fgMuted, lineHeight: 16 },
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
        toggleRow: {
          flexDirection: "row",
          backgroundColor: colors.inputBackground,
          borderRadius: radius.sm,
          padding: 4,
          marginBottom: space.sm,
        },
        toggleBtn: {
          flex: 1,
          minHeight: 40,
          borderRadius: radius.sm - 2,
          alignItems: "center",
          justifyContent: "center",
        },
        toggleBtnOn: { backgroundColor: colors.backgroundCard },
        toggleText: { fontSize: 13, fontWeight: "700", color: colors.textSecondary },
        toggleTextOn: { color: colors.text },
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
        sheetOverlay: { flex: 1, backgroundColor: colors.overlay, justifyContent: "flex-end" },
        sheet: {
          backgroundColor: colors.backgroundCard,
          borderTopLeftRadius: radius.lg,
          borderTopRightRadius: radius.lg,
          padding: space.lg,
          paddingBottom: 28,
        },
        sheetTitle: { fontSize: 18, fontWeight: "800", color: colors.text, marginBottom: space.md },
        sheetLabel: { fontSize: 13, color: colors.textSecondary, marginBottom: 8 },
        dateBtn: {
          minHeight: 44,
          paddingVertical: 12,
          paddingHorizontal: 14,
          borderRadius: radius.sm,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.inputBackground,
          marginBottom: 10,
          justifyContent: "center",
        },
        dateBtnActive: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
        dateBtnText: { fontSize: 15, fontWeight: "600", color: colors.text },
        sheetActions: { flexDirection: "row", gap: 10, marginTop: 12 },
        btnPrimary: {
          flex: 1,
          minHeight: 48,
          paddingVertical: 14,
          borderRadius: radius.md,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
        },
        btnPrimaryText: { color: colors.primaryContrast, fontWeight: "700" },
        btnSecondary: {
          minHeight: 48,
          paddingVertical: 14,
          paddingHorizontal: 16,
          borderRadius: radius.md,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          justifyContent: "center",
        },
        btnSecondaryText: { fontWeight: "600", color: colors.text },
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

  const saidas = totais.saidas ?? totais.pedidos;
  const entreguesPct = useMemo(() => ratioPercentOrZero(totais.entregues, saidas), [totais.entregues, saidas]);
  const emRotaPct = useMemo(() => ratioPercentOrZero(totais.em_rota, saidas), [totais.em_rota, saidas]);
  const ocorrenciasPct = useMemo(
    () => ratioPercentOrZero(totais.ausente_ou_ocorrencias, saidas),
    [totais.ausente_ou_ocorrencias, saidas]
  );
  const fluxoPct = useMemo(
    () => barPercent(totais.saidas ?? 0, totais.entradas ?? 0),
    [totais.entradas, totais.saidas]
  );

  const filterActiveCount =
    (dataRef !== today ? 1 : 0) +
    (prazoFilter ? 1 : 0) +
    (quickFilter !== "todos" ? 1 : 0) +
    (agrupar === "regiao" ? 1 : 0);
  const resumoTitle = dataRef === today ? "Resumo de hoje" : "Resumo do dia";
  const yesterday = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return formatYmd(d);
  }, []);

  const prazo = totais.prazo;
  const prazoServico = totais.prazo_por_servico;

  const onChangeDate = (event: DateTimePickerEvent, selectedDate?: Date) => {
    if (Platform.OS === "android") setShowDatePicker(false);
    if (event.type === "dismissed") {
      if (Platform.OS === "ios") setShowDatePicker(false);
      return;
    }
    if (!selectedDate) return;
    setDraftDate(formatYmd(selectedDate));
    if (Platform.OS === "ios") setShowDatePicker(false);
  };

  const applyTriagem = (filter: QuickFilterKey | "regiao") => {
    if (filter === "regiao") {
      persistAgrupar("regiao");
      setSortKey("volume");
      setQuickFilter("todos");
      setFilterSheetVisible(false);
      return;
    }
    if (agrupar !== "motoboy") persistAgrupar("motoboy");
    setQuickFilter(filter);
    setFilterSheetVisible(false);
  };

  const progressoPct = useMemo(
    () => ratioPercentOrZero(totais.entregues, totais.pedidos),
    [totais.entregues, totais.pedidos]
  );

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
              setDraftDate(dataRef);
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
                subtitle={`${formatInteger(totais.entregues)} de ${formatInteger(saidas)} expedidos`}
                icon="checkmark-circle-outline"
                semantic="success"
                variant="filledSoft"
                progress={entreguesPct}
              />
              <KpiCard
                title="Em rota"
                value={totais.em_rota}
                subtitle={`${formatPercent(emRotaPct)} dos expedidos`}
                icon="navigate-outline"
                semantic="route"
                variant="tonal"
                progress={emRotaPct}
              />
              <KpiCard
                title="Ocorrências"
                value={totais.ausente_ou_ocorrencias}
                subtitle={`${formatPercent(ocorrenciasPct)} dos expedidos`}
                icon="alert-circle-outline"
                semantic="danger"
                variant="tonal"
                progress={ocorrenciasPct}
              />
              {totais.entrada_habilitada ? (
                <KpiCard
                  title="Entradas"
                  value={totais.entradas ?? 0}
                  subtitle="Registradas no dia"
                  icon="download-outline"
                  semantic="primary"
                  variant="tonal"
                />
              ) : null}
              {totais.entrada_habilitada ? (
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

            {(prazo || prazoServico) && (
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
                      {formatInteger(prazo?.entregues_d0 ?? totais.entregues_d0 ?? 0)}
                    </AppText>
                    <AppText style={styles.prazoFoot}>
                      {formatPercent(prazo?.pct_d0 ?? totais.pct_d0 ?? 0)} das saídas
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
                      {formatInteger(prazo?.entregues_d1 ?? totais.entregues_d1 ?? 0)}
                    </AppText>
                    <AppText style={styles.prazoFoot}>
                      {(prazo?.estado_d1 ?? totais.estado_d1) === "em_aberto"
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

            {totais.entrada_habilitada ? (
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

            {totais.entrada_habilitada ? (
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
                total={totais.pedidos}
                segments={[
                  { value: totais.entregues, color: tones.success.bar },
                  { value: totais.em_rota, color: tones.route.bar },
                  { value: totais.ausente_ou_ocorrencias, color: tones.danger.bar },
                ]}
                accessibilityLabel={`Progresso: ${formatInteger(totais.entregues)} de ${formatInteger(totais.pedidos)} entregues`}
              />
              <AppText style={styles.progressMeta}>
                {formatInteger(totais.entregues)} / {formatInteger(totais.pedidos)} entregues ·{" "}
                {formatPercent(progressoPct)} concluído
              </AppText>
            </View>

            <View style={styles.toggleRow}>
              <Pressable
                style={[styles.toggleBtn, agrupar === "motoboy" && styles.toggleBtnOn]}
                onPress={() => persistAgrupar("motoboy")}
                accessibilityRole="button"
                accessibilityState={{ selected: agrupar === "motoboy" }}
              >
                <AppText style={[styles.toggleText, agrupar === "motoboy" && styles.toggleTextOn]}>
                  Por motoboy
                </AppText>
              </Pressable>
              <Pressable
                style={[styles.toggleBtn, agrupar === "regiao" && styles.toggleBtnOn]}
                onPress={() => persistAgrupar("regiao")}
                accessibilityRole="button"
                accessibilityState={{ selected: agrupar === "regiao" }}
              >
                <AppText style={[styles.toggleText, agrupar === "regiao" && styles.toggleTextOn]}>
                  Por região (CEP)
                </AppText>
              </Pressable>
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
            <View style={styles.chipsRow}>
              {QUICK_FILTERS.map((f) => (
                <FilterChip
                  key={f.key}
                  label={f.label}
                  selected={quickFilter === f.key}
                  onPress={() => setQuickFilter(f.key)}
                />
              ))}
            </View>
            <View style={styles.sortRow}>
              {SORT_OPTIONS.map((s) => (
                <FilterChip
                  key={s.key}
                  label={s.label}
                  selected={sortKey === s.key}
                  onPress={() => setSortKey(s.key)}
                />
              ))}
            </View>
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

      <Modal visible={filterSheetVisible} transparent animationType="slide">
        <Pressable style={styles.sheetOverlay} onPress={() => setFilterSheetVisible(false)}>
          <Pressable style={[styles.sheet, { maxHeight: "88%" }]} onPress={(e) => e.stopPropagation()}>
            <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            <AppText style={styles.sheetTitle}>Filtros</AppText>
            <AppText style={styles.sheetLabel}>Data</AppText>
            {[today, yesterday].map((d) => (
              <TouchableOpacity
                key={d}
                style={[styles.dateBtn, draftDate === d && styles.dateBtnActive]}
                onPress={() => setDraftDate(d)}
                accessibilityRole="button"
                accessibilityState={{ selected: draftDate === d }}
              >
                <AppText style={styles.dateBtnText}>
                  {d === today ? "Hoje" : "Ontem"} ({formatDateLabel(d)})
                </AppText>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={[
                styles.dateBtn,
                draftDate !== today && draftDate !== yesterday && styles.dateBtnActive,
              ]}
              onPress={() => setShowDatePicker(true)}
              accessibilityRole="button"
              accessibilityLabel="Escolher outra data"
            >
              <AppText style={styles.dateBtnText}>
                Outra data ({formatDateLabel(draftDate)})
              </AppText>
            </TouchableOpacity>
            {showDatePicker ? (
              <DateTimePicker
                value={parseYmd(draftDate) || new Date()}
                mode="date"
                display={Platform.OS === "ios" ? "spinner" : "default"}
                onChange={onChangeDate}
              />
            ) : null}

            <AppText style={[styles.sheetLabel, { marginTop: 8 }]}>Triagem</AppText>
            <Pressable
              style={[styles.triagemCard, quickFilter === "sem_entrega" && styles.dateBtnActive]}
              onPress={() => applyTriagem("sem_entrega")}
            >
              <View style={styles.triagemBody}>
                <AppText style={styles.triagemTitle}>
                  Sem entrega{triagem.sem_entrega ? ` (${triagem.sem_entrega})` : ""}
                </AppText>
                <AppText style={styles.triagemSub}>Saiu e ainda não entregou</AppText>
              </View>
            </Pressable>
            <Pressable
              style={[styles.triagemCard, quickFilter === "sem_rota" && styles.dateBtnActive]}
              onPress={() => applyTriagem("sem_rota")}
            >
              <View style={styles.triagemBody}>
                <AppText style={styles.triagemTitle}>
                  Sem rota no Rotevo{triagem.sem_rota ? ` (${triagem.sem_rota})` : ""}
                </AppText>
                <AppText style={styles.triagemSub}>Não preparou rota</AppText>
              </View>
            </Pressable>
            <Pressable
              style={[styles.triagemCard, quickFilter === "com_ocorrencia" && styles.dateBtnActive]}
              onPress={() => applyTriagem("com_ocorrencia")}
            >
              <View style={styles.triagemBody}>
                <AppText style={styles.triagemTitle}>
                  Encerrado c/ ocorrência
                  {triagem.com_ocorrencia ? ` (${triagem.com_ocorrencia})` : ""}
                </AppText>
                <AppText style={styles.triagemSub}>Dia fechado com ocorrência</AppText>
              </View>
            </Pressable>
            <Pressable
              style={[styles.triagemCard, quickFilter === "carga_alta" && styles.dateBtnActive]}
              onPress={() => applyTriagem("carga_alta")}
            >
              <View style={styles.triagemBody}>
                <AppText style={styles.triagemTitle}>
                  Carga elevada{triagem.carga_alta ? ` (${triagem.carga_alta})` : ""}
                </AppText>
                <AppText style={styles.triagemSub}>Mais de 50 pacotes em rota</AppText>
              </View>
            </Pressable>
            <Pressable
              style={[styles.triagemCard, agrupar === "regiao" && styles.dateBtnActive]}
              onPress={() => applyTriagem("regiao")}
            >
              <View style={styles.triagemBody}>
                <AppText style={styles.triagemTitle}>Concentração regional</AppText>
                <AppText style={styles.triagemSub}>Agrupar por prefixo de CEP</AppText>
              </View>
            </Pressable>

            <View style={styles.sheetActions}>
              <TouchableOpacity
                style={styles.btnSecondary}
                onPress={() => {
                  setDraftDate(today);
                  setPrazoFilter("");
                  setQuickFilter("todos");
                  persistAgrupar("motoboy");
                }}
                accessibilityRole="button"
                accessibilityLabel="Limpar filtros"
              >
                <AppText style={styles.btnSecondaryText}>Limpar</AppText>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.btnPrimary}
                onPress={() => {
                  setDataRef(draftDate);
                  setFilterSheetVisible(false);
                  setShowDatePicker(false);
                }}
                accessibilityRole="button"
                accessibilityLabel="Aplicar filtros"
              >
                <AppText style={styles.btnPrimaryText}>Aplicar</AppText>
              </TouchableOpacity>
            </View>
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}
