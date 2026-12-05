import React, { useCallback, useMemo, useState } from "react";
import {
  View,
  StyleSheet,
  ScrollView,
  RefreshControl,
  ActivityIndicator,
  Platform,
  Pressable,
} from "react-native";
import { type DateTimePickerEvent } from "@react-native-community/datetimepicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import AppText from "../../../components/ui/AppText";
import OperacaoEmptyState from "../components/OperacaoEmptyState";
import OperacaoFilterButton from "../components/OperacaoFilterButton";
import { OperacaoPeriodoFilterSheet } from "../components/OperacaoFilterSheet";
import KpiCard from "../components/KpiCard";
import ServiceCard from "../components/ServiceCard";
import BaseByDayCard from "../components/BaseByDayCard";
import { useThemeColors } from "../../../theme/colors";
import { radius, space } from "../../../theme/spacing";
import { serviceSemanticKey } from "../../../theme/semantic";
import { useAuthStore } from "../../../store/authStore";
import type { StaffStackParamList } from "../../../navigation/staffStackTypes";
import {
  effectiveEntradaObrigatoria,
  effectivePodeLerColeta,
  isAdminRole,
} from "../../../utils/role";
import { formatApiError } from "../../../utils/formatApiError";
import {
  getDashboardColetasPeriodo,
  getDashboardSaidasPeriodo,
  type DashboardMarketplaceItem,
} from "../indicadoresApi";
import {
  buildPeriodo,
  formatYmd,
  labelPeriodo,
  periodoFiltroAtivoCount,
  type PeriodoConsulta,
  type PeriodoPreset,
} from "../utils/periodoConsulta";
import {
  subtituloVolumeQueEntrou,
  volumeQueEntrouAprox,
} from "../utils/volumeQueEntrou";
import { abrirConsultaIndicadores } from "../utils/acompanhamentoOperational";
import { formatInteger } from "../utils/dashboardFormat";

type Props = NativeStackScreenProps<StaffStackParamList, "IndicadoresOperacao">;

const SERVICE_ICONS = {
  Shopee: "bag-handle-outline",
  "Mercado Livre": "storefront-outline",
  Avulso: "cube-outline",
} as const;

function findMp(items: DashboardMarketplaceItem[] | undefined, nome: string): DashboardMarketplaceItem | null {
  if (!items?.length) return null;
  return items.find((x) => x.nome === nome) || null;
}

export default function IndicadoresOperacaoScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const currentUser = useAuthStore((s) => s.currentUser);
  const role = currentUser?.role as number | undefined;
  const mostrarEntrada = effectiveEntradaObrigatoria(currentUser);
  const mostrarColeta = effectivePodeLerColeta(currentUser);

  const [periodo, setPeriodo] = useState<PeriodoConsulta>(() => buildPeriodo("hoje"));
  const [draftPeriodo, setDraftPeriodo] = useState<PeriodoConsulta>(() => buildPeriodo("hoje"));
  const [filterSheetVisible, setFilterSheetVisible] = useState(false);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [totalSaidas, setTotalSaidas] = useState(0);
  const [totalEntradas, setTotalEntradas] = useState(0);
  const [aindaNaBase, setAindaNaBase] = useState(0);
  const [aindaNaBaseDetalhe, setAindaNaBaseDetalhe] = useState<Array<{ date: string; qty: number }>>([]);
  const [totalColetas, setTotalColetas] = useState(0);
  const [volumeQueEntrou, setVolumeQueEntrou] = useState(0);
  const [coletasSemEntrada, setColetasSemEntrada] = useState<number | null>(null);
  const [mpVolumeEntrou, setMpVolumeEntrou] = useState<DashboardMarketplaceItem[] | null>(null);
  const [mpSaidas, setMpSaidas] = useState<DashboardMarketplaceItem[]>([]);
  const [mpEntradas, setMpEntradas] = useState<DashboardMarketplaceItem[]>([]);
  const [mpNaBase, setMpNaBase] = useState<DashboardMarketplaceItem[]>([]);
  const [mpCancelados, setMpCancelados] = useState<DashboardMarketplaceItem[]>([]);
  const [mpColetas, setMpColetas] = useState<DashboardMarketplaceItem[]>([]);
  const [gapEntradaSaida, setGapEntradaSaida] = useState(0);
  const [canceladosAposEntrada, setCanceladosAposEntrada] = useState(0);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        content: { padding: space.md, paddingBottom: 40 },
        periodoMeta: { fontSize: 13, color: colors.textSecondary, marginBottom: space.md },
        grid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10 },
        sectionTitle: {
          fontSize: 15,
          fontWeight: "800",
          color: colors.text,
          marginTop: space.lg,
          marginBottom: 10,
        },
        center: { paddingVertical: 40, alignItems: "center" },
        errorText: { color: colors.danger, textAlign: "center", marginTop: 12 },
        errorBox: {
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.md,
          padding: space.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
        },
        conciliaCard: {
          marginTop: space.md,
          backgroundColor: colors.backgroundCard,
          borderRadius: radius.lg,
          padding: space.md,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.border,
        },
        conciliaTitle: {
          fontSize: 13,
          fontWeight: "800",
          color: colors.text,
          marginBottom: 8,
        },
        conciliaRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 8,
        },
        conciliaChip: {
          paddingVertical: 6,
          paddingHorizontal: 10,
          borderRadius: radius.sm,
          backgroundColor: colors.inputBackground,
          borderWidth: 1,
          borderColor: colors.border,
        },
        conciliaChipLink: {
          borderColor: colors.primary,
          backgroundColor: colors.primarySoft,
        },
        conciliaChipLabel: { fontSize: 11, color: colors.textSecondary, fontWeight: "600" },
        conciliaChipValue: { fontSize: 14, fontWeight: "800", color: colors.text, marginTop: 2 },
        conciliaChipValueLink: { color: colors.primary },
        conciliaNote: {
          fontSize: 12,
          color: colors.textSecondary,
          lineHeight: 17,
        },
      }),
    [colors]
  );

  const load = useCallback(
    async (isRefresh = false) => {
      if (!isAdminRole(role)) {
        setError("Indicadores disponíveis apenas para admin.");
        setLoading(false);
        return;
      }
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const saidas = await getDashboardSaidasPeriodo(periodo.dataInicio, periodo.dataFim);
        setTotalSaidas(Number(saidas?.cards?.total_saidas || 0));
        setMpSaidas(saidas?.por_marketplace || []);

        if (mostrarEntrada && saidas?.entrada_habilitada && saidas.entrada) {
          setTotalEntradas(Number(saidas.entrada.total_entradas || 0));
          setAindaNaBase(Number(saidas.entrada.ainda_na_base || 0));
          setAindaNaBaseDetalhe(saidas.entrada.ainda_na_base_detalhe || []);
          setMpEntradas(saidas.entrada.por_marketplace || []);
          setMpNaBase(saidas.entrada.ainda_na_base_por_marketplace || []);
          setMpCancelados(saidas.entrada.cancelados_apos_entrada_por_marketplace || []);
          setGapEntradaSaida(
            saidas.entrada.gap_entrada_saida != null
              ? Number(saidas.entrada.gap_entrada_saida)
              : Math.max(
                  0,
                  Number(saidas.entrada.volume_que_entrou || 0) - Number(saidas.entrada.total_saidas || 0)
                )
          );
          setCanceladosAposEntrada(Number(saidas.entrada.cancelados_apos_entrada || 0));
          if (saidas.entrada.volume_que_entrou != null) {
            setVolumeQueEntrou(Number(saidas.entrada.volume_que_entrou || 0));
          }
          if (saidas.entrada.total_coletas != null && !mostrarColeta) {
            setTotalColetas(Number(saidas.entrada.total_coletas || 0));
          }
          setColetasSemEntrada(
            saidas.entrada.coletas_sem_entrada != null ? Number(saidas.entrada.coletas_sem_entrada || 0) : null
          );
          setMpVolumeEntrou(saidas.entrada.volume_que_entrou_por_marketplace ?? null);
        } else {
          setColetasSemEntrada(null);
          setMpVolumeEntrou(null);
          setTotalEntradas(0);
          setAindaNaBase(0);
          setAindaNaBaseDetalhe([]);
          setMpEntradas([]);
          setMpNaBase([]);
          setMpCancelados([]);
          setGapEntradaSaida(0);
          setCanceladosAposEntrada(0);
          if (!mostrarColeta) setVolumeQueEntrou(0);
        }

        if (mostrarColeta) {
          try {
            const coletas = await getDashboardColetasPeriodo(periodo.dataInicio, periodo.dataFim);
            const coletasTotal = Number(coletas?.cards?.total_coletas || 0);
            setTotalColetas(coletasTotal);
            const fromCards: DashboardMarketplaceItem[] = [
              { nome: "Shopee", qty: Number(coletas?.cards?.shopee || 0) },
              { nome: "Mercado Livre", qty: Number(coletas?.cards?.mercado_livre || 0) },
              { nome: "Avulso", qty: Number(coletas?.cards?.avulso || 0) },
            ];
            setMpColetas(coletas?.por_marketplace?.length ? coletas.por_marketplace : fromCards);
            const entradasTotal =
              mostrarEntrada && saidas?.entrada_habilitada && saidas.entrada
                ? Number(saidas.entrada.total_entradas || 0)
                : 0;
            if (saidas?.entrada?.volume_que_entrou != null) {
              setVolumeQueEntrou(Number(saidas.entrada.volume_que_entrou || 0));
            } else {
              setVolumeQueEntrou(volumeQueEntrouAprox(coletasTotal, entradasTotal));
            }
          } catch {
            setTotalColetas(0);
            setMpColetas([]);
            if (!mostrarEntrada) setVolumeQueEntrou(0);
          }
        } else {
          setMpColetas([]);
          if (mostrarEntrada && saidas?.entrada?.volume_que_entrou == null) {
            setVolumeQueEntrou(Number(saidas?.entrada?.total_entradas || 0));
          }
          if (!mostrarEntrada) {
            setTotalColetas(0);
            setVolumeQueEntrou(0);
          }
        }
      } catch (err) {
        setError(formatApiError(err, "Não foi possível carregar os indicadores."));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [mostrarColeta, mostrarEntrada, periodo.dataFim, periodo.dataInicio, role]
  );

  useFocusEffect(
    useCallback(() => {
      void load(false);
    }, [load])
  );

  const onSelectDraftPreset = (key: PeriodoPreset) => {
    if (key === "outro") {
      setShowDatePicker(true);
      return;
    }
    setDraftPeriodo(buildPeriodo(key));
  };

  const onChangeDate = (event: DateTimePickerEvent, selectedDate?: Date) => {
    if (Platform.OS === "android") setShowDatePicker(false);
    if (event.type === "dismissed") {
      if (Platform.OS === "ios") setShowDatePicker(false);
      return;
    }
    if (!selectedDate) return;
    setDraftPeriodo(buildPeriodo("outro", formatYmd(selectedDate)));
    if (Platform.OS === "ios") setShowDatePicker(false);
  };

  if (!isAdminRole(role)) {
    return (
      <View style={styles.container}>
        <ScreenHeaderBar
          title="Indicadores"
          onBack={() => navigation.goBack()}
          paddingTop={Math.max(12, insets.top)}
        />
        <OperacaoEmptyState message="Indicadores disponíveis apenas para admin." />
      </View>
    );
  }

  const servicos = ["Shopee", "Mercado Livre", "Avulso"] as const;
  const hintPeriodo = periodo.dataInicio === periodo.dataFim ? "No dia" : "No período";
  const mostrarVolumeEntrou = mostrarColeta || mostrarEntrada;
  const subVolume =
    mostrarColeta && mostrarEntrada
      ? subtituloVolumeQueEntrou(coletasSemEntrada ?? totalColetas, totalEntradas)
      : hintPeriodo;

  const abrirConsultaNaBase = (de: string, ate: string) => {
    abrirConsultaIndicadores(navigation, { de, ate, status: "ainda_na_base" });
  };

  const abrirConsultaSaidas = (servico?: string) => {
    abrirConsultaIndicadores(navigation, {
      de: periodo.dataInicio,
      ate: periodo.dataFim,
      status: "saidas",
      servico,
    });
  };

  const abrirConsultaCancelados = (servico?: string) => {
    abrirConsultaIndicadores(navigation, {
      de: periodo.dataInicio,
      ate: periodo.dataFim,
      status: "cancelado",
      servico,
    });
  };

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Indicadores"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
        rightElement={
          <OperacaoFilterButton
            activeCount={periodoFiltroAtivoCount(periodo)}
            onPress={() => {
              setDraftPeriodo(periodo);
              setFilterSheetVisible(true);
            }}
          />
        }
      />
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
        keyboardShouldPersistTaps="handled"
      >
        <AppText style={styles.periodoMeta}>{labelPeriodo(periodo)}</AppText>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : error ? (
          <View style={styles.errorBox}>
            <AppText style={styles.errorText}>{error}</AppText>
          </View>
        ) : (
          <>
            <View style={styles.grid}>
              <KpiCard
                title="Saídas"
                value={totalSaidas}
                subtitle={hintPeriodo}
                icon="arrow-up-circle-outline"
                semantic="primary"
                variant="filledSoft"
                microLabel={totalSaidas > 0 ? "Ver pedidos →" : undefined}
                onPress={totalSaidas > 0 ? () => abrirConsultaSaidas() : undefined}
              />
              {mostrarVolumeEntrou ? (
                <KpiCard
                  title="Total que entrou"
                  value={volumeQueEntrou}
                  subtitle={subVolume}
                  icon="download-outline"
                  semantic="collection"
                  variant="filledSoft"
                />
              ) : null}
              {mostrarEntrada ? (
                <KpiCard
                  title="Ainda na base"
                  value={aindaNaBase}
                  subtitle="Na base + coletado"
                  icon="cube-outline"
                  semantic="route"
                  variant="filledSoft"
                  microLabel={aindaNaBase > 0 ? "Ver pedidos →" : undefined}
                  onPress={
                    aindaNaBase > 0
                      ? () => abrirConsultaNaBase(periodo.dataInicio, periodo.dataFim)
                      : undefined
                  }
                />
              ) : null}
            </View>

            {mostrarEntrada ? (
              <View style={styles.conciliaCard}>
                <AppText style={styles.conciliaTitle}>Conciliação do período</AppText>
                <View style={styles.conciliaRow}>
                  <View style={styles.conciliaChip}>
                    <AppText style={styles.conciliaChipLabel}>Entrou</AppText>
                    <AppText style={styles.conciliaChipValue}>{formatInteger(volumeQueEntrou)}</AppText>
                  </View>
                  <Pressable
                    style={[styles.conciliaChip, totalSaidas > 0 && styles.conciliaChipLink]}
                    onPress={totalSaidas > 0 ? () => abrirConsultaSaidas() : undefined}
                    disabled={totalSaidas <= 0}
                    accessibilityRole={totalSaidas > 0 ? "button" : undefined}
                  >
                    <AppText style={styles.conciliaChipLabel}>Saídas</AppText>
                    <AppText
                      style={[styles.conciliaChipValue, totalSaidas > 0 && styles.conciliaChipValueLink]}
                    >
                      {formatInteger(totalSaidas)}
                    </AppText>
                  </Pressable>
                  <View style={styles.conciliaChip}>
                    <AppText style={styles.conciliaChipLabel}>Faltam sair</AppText>
                    <AppText style={styles.conciliaChipValue}>{formatInteger(gapEntradaSaida)}</AppText>
                  </View>
                  <Pressable
                    style={[styles.conciliaChip, aindaNaBase > 0 && styles.conciliaChipLink]}
                    onPress={
                      aindaNaBase > 0
                        ? () => abrirConsultaNaBase(periodo.dataInicio, periodo.dataFim)
                        : undefined
                    }
                    disabled={aindaNaBase <= 0}
                    accessibilityRole={aindaNaBase > 0 ? "button" : undefined}
                  >
                    <AppText style={styles.conciliaChipLabel}>Ainda na base</AppText>
                    <AppText
                      style={[styles.conciliaChipValue, aindaNaBase > 0 && styles.conciliaChipValueLink]}
                    >
                      {formatInteger(aindaNaBase)}
                    </AppText>
                  </Pressable>
                  <Pressable
                    style={[styles.conciliaChip, canceladosAposEntrada > 0 && styles.conciliaChipLink]}
                    onPress={
                      canceladosAposEntrada > 0 ? () => abrirConsultaCancelados() : undefined
                    }
                    disabled={canceladosAposEntrada <= 0}
                    accessibilityRole={canceladosAposEntrada > 0 ? "button" : undefined}
                  >
                    <AppText style={styles.conciliaChipLabel}>Cancelados</AppText>
                    <AppText
                      style={[
                        styles.conciliaChipValue,
                        canceladosAposEntrada > 0 && styles.conciliaChipValueLink,
                      ]}
                    >
                      {formatInteger(canceladosAposEntrada)}
                    </AppText>
                  </Pressable>
                </View>
                <AppText style={styles.conciliaNote}>
                  Ainda na base não é Entrou − Saídas: usa o estoque do dia (na base/coletado). O gap
                  “Faltam sair” usa o volume que entrou no período.
                </AppText>
              </View>
            ) : null}

            {mostrarEntrada && aindaNaBaseDetalhe.length > 0 ? (
              <BaseByDayCard
                items={aindaNaBaseDetalhe}
                onPressDay={(date) => abrirConsultaNaBase(date, date)}
              />
            ) : null}

            <AppText style={styles.sectionTitle}>Por serviço</AppText>
            {servicos.map((nome) => {
              const s = findMp(mpSaidas, nome);
              const e = findMp(mpEntradas, nome);
              const c = findMp(mpColetas, nome);
              const n = findMp(mpNaBase, nome);
              const canc = findMp(mpCancelados, nome);
              const coletasQty = mostrarColeta ? c?.qty ?? 0 : 0;
              const entradasQty = mostrarEntrada ? e?.qty ?? 0 : 0;
              const entrouQty = mpVolumeEntrou
                ? findMp(mpVolumeEntrou, nome)?.qty ?? 0
                : volumeQueEntrouAprox(coletasQty, entradasQty);
              const saidasQty = s?.qty ?? 0;
              const naBaseQty = n?.qty ?? 0;
              const cancQty = canc?.qty ?? 0;
              const metrics = [
                ...(mostrarVolumeEntrou ? [{ label: "Entrou", value: entrouQty }] : []),
                {
                  label: "Saídas",
                  value: saidasQty,
                  onPress: saidasQty > 0 ? () => abrirConsultaSaidas(nome) : undefined,
                },
                ...(mostrarEntrada
                  ? [
                      {
                        label: "Na base",
                        value: naBaseQty,
                        onPress:
                          naBaseQty > 0
                            ? () =>
                                abrirConsultaIndicadores(navigation, {
                                  de: periodo.dataInicio,
                                  ate: periodo.dataFim,
                                  status: "ainda_na_base",
                                  servico: nome,
                                })
                            : undefined,
                      },
                    ]
                  : []),
                ...(mostrarEntrada
                  ? [
                      {
                        label: "Cancelados",
                        value: cancQty,
                        onPress: cancQty > 0 ? () => abrirConsultaCancelados(nome) : undefined,
                      },
                    ]
                  : []),
              ];
              return (
                <ServiceCard
                  key={nome}
                  name={nome}
                  icon={SERVICE_ICONS[nome]}
                  semantic={serviceSemanticKey(nome)}
                  metrics={metrics}
                  saidas={saidasQty}
                  entradas={entrouQty}
                  showTaxa={mostrarVolumeEntrou}
                />
              );
            })}
          </>
        )}
      </ScrollView>

      <OperacaoPeriodoFilterSheet
        visible={filterSheetVisible}
        draft={draftPeriodo}
        showDatePicker={showDatePicker}
        onClose={() => {
          setFilterSheetVisible(false);
          setShowDatePicker(false);
        }}
        onClear={() => setDraftPeriodo(buildPeriodo("hoje"))}
        onApply={() => {
          setPeriodo(draftPeriodo);
          setFilterSheetVisible(false);
          setShowDatePicker(false);
        }}
        onSelectPreset={onSelectDraftPreset}
        onDateChange={onChangeDate}
      />
    </View>
  );
}
