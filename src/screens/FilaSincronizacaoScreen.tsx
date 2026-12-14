import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  RefreshControl,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import ScreenHeaderBar from "../components/ScreenHeaderBar";
import { useThemeColors } from "../theme/colors";
import { space } from "../theme/spacing";
import type { MaisStackParamList } from "./MaisScreen";
import { useOutboxStore, getAllOutboxActions } from "../store/outboxStore";
import {
  useColetaTransferPendingStore,
  type ColetaTransferPending,
} from "../store/coletaTransferPendingStore";
import {
  discardOutboxAction,
  processOutboxQueue,
  retryAllFailedOutboxActions,
  retryOutboxAction,
  discardAllFailedOutboxActions,
} from "../services/outbox/syncEngine";
import {
  isCamposPendentesOutbox,
  isColetaOutboxKind,
  type OutboxActionKind,
  type OutboxDeliveryAction,
} from "../services/outbox/types";
import { transferirBaseColeta } from "../features/operacao/coletasApi";
import { isOnline } from "../services/outbox/networkStatus";
import { formatApiError } from "../utils/formatApiError";
import { friendlyOutboxActionError } from "../services/outbox/friendlyOutboxError";
import FormEntregaConcluida from "../features/entregas/components/FormEntregaConcluida";
import FormAusenteModal from "../features/entregas/components/FormAusenteModal";

type Props = NativeStackScreenProps<MaisStackParamList, "FilaSincronizacao">;

const ACTIVE = new Set(["pending", "syncing", "failed"]);

function labelKind(kind: OutboxActionKind): string {
  switch (kind) {
    case "coleta_leitura":
      return "Coleta · leitura";
    case "coleta_avulso":
      return "Coleta · avulso";
    case "coleta_quantidades":
      return "Coleta · quantidades";
    case "coleta_finalizar":
      return "Coleta · finalizar";
    case "entregue":
      return "Entrega";
    case "ausente":
      return "Ausente";
    case "devolucao":
      return "Devolução";
    default:
      return kind;
  }
}

function labelState(action: OutboxDeliveryAction): string {
  if (action.camposPendentes) return "Falta comprovante";
  if (action.state === "pending") return "Pendente";
  if (action.state === "syncing") return "Enviando";
  if (action.state === "failed") return "Com erro";
  return action.state;
}

function titleForAction(action: OutboxDeliveryAction): string {
  if (action.kind === "coleta_leitura" && action.item?.codigo) {
    return action.item.codigo;
  }
  if (action.kind === "coleta_avulso") {
    const id = (action.avulsoIdentificacao || "").trim();
    const qtd = Math.max(1, Math.floor(Number(action.avulsoQuantidade) || 1));
    return id ? `Avulso · ${id} (x${qtd})` : `Avulso (x${qtd})`;
  }
  if (action.kind === "coleta_quantidades") {
    const q = action.quantidades;
    if (q?.sem_volume) return "Informar quantidades · sem volume";
    return "Informar quantidades";
  }
  if (action.kind === "coleta_finalizar") {
    return action.finalizarModo === "sem_volume" ? "Finalizar · sem volume" : "Finalizar coleta";
  }
  if (action.codigo?.trim()) {
    return action.codigo.trim();
  }
  if (action.idSaidas?.length) {
    return action.idSaidas.length === 1
      ? `Pedido #${action.idSaidas[0]}`
      : `${action.idSaidas.length} pedidos`;
  }
  return labelKind(action.kind);
}

export default function FilaSincronizacaoScreen({ navigation }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const refreshOutbox = useOutboxStore((s) => s.refresh);
  const isSyncing = useOutboxStore((s) => s.isSyncing);
  const storeActions = useOutboxStore((s) => s.actions);
  const transferItems = useColetaTransferPendingStore((s) => s.items);
  const hydrateTransfer = useColetaTransferPendingStore((s) => s.hydrate);
  const removeTransfer = useColetaTransferPendingStore((s) => s.remove);
  const [actions, setActions] = useState<OutboxDeliveryAction[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [formAction, setFormAction] = useState<OutboxDeliveryAction | null>(null);

  const load = useCallback(async () => {
    await hydrateTransfer();
    await refreshOutbox();
    const all = await getAllOutboxActions();
    setActions(all.filter((a) => ACTIVE.has(a.state)));
  }, [hydrateTransfer, refreshOutbox]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  useEffect(() => {
    setActions(storeActions.filter((a) => ACTIVE.has(a.state)));
  }, [storeActions]);

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        body: { paddingHorizontal: space.md, paddingBottom: space.xxl + insets.bottom },
        hint: {
          fontSize: 13,
          lineHeight: 18,
          color: colors.textSecondary,
          marginTop: space.sm,
          marginBottom: space.md,
        },
        toolbar: { flexDirection: "row", gap: 8, marginBottom: space.md, flexWrap: "wrap" },
        toolBtn: {
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 10,
          backgroundColor: colors.primary,
        },
        toolBtnDanger: {
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 10,
          backgroundColor: colors.danger,
        },
        toolBtnText: { fontSize: 13, fontWeight: "700", color: colors.primaryContrast },
        toolBtnTextDanger: { fontSize: 13, fontWeight: "700", color: colors.primaryContrast },
        sectionTitle: {
          fontSize: 13,
          fontWeight: "700",
          color: colors.textSecondary,
          textTransform: "uppercase",
          letterSpacing: 0.4,
          marginBottom: 8,
          marginTop: 8,
        },
        card: {
          backgroundColor: colors.backgroundCard,
          borderRadius: 12,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.separator,
          padding: 14,
          marginBottom: 10,
          gap: 6,
        },
        cardTitle: { fontSize: 16, fontWeight: "800", color: colors.text },
        cardMeta: { fontSize: 12, color: colors.textSecondary, lineHeight: 17 },
        errorText: { fontSize: 12, color: colors.danger, lineHeight: 17, marginTop: 2 },
        rowActions: { flexDirection: "row", gap: 8, marginTop: 10, flexWrap: "wrap" },
        actionBtn: {
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 10,
          backgroundColor: colors.primary,
          minWidth: 120,
          alignItems: "center",
        },
        actionBtnDanger: {
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 10,
          backgroundColor: colors.danger,
          minWidth: 110,
          alignItems: "center",
        },
        actionBtnText: { fontSize: 13, fontWeight: "700", color: colors.primaryContrast },
        actionBtnTextDanger: { fontSize: 13, fontWeight: "700", color: colors.primaryContrast },
        empty: {
          fontSize: 14,
          color: colors.textSecondary,
          textAlign: "center",
          marginTop: space.xl,
          lineHeight: 20,
        },
      }),
    [colors, insets.bottom]
  );

  const failedCount = actions.filter(
    (a) => a.state === "failed" && !isCamposPendentesOutbox(a)
  ).length;

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const confirmDiscardAction = (action: OutboxDeliveryAction) => {
    const isColeta = isColetaOutboxKind(action.kind);
    const isFinalizar = action.kind === "coleta_finalizar";
    Alert.alert(
      "Descartar item da fila?",
      isFinalizar
        ? "Remove só o finalizar deste aparelho. Leituras já enviadas ou na fila de pacotes não são apagadas. O servidor não é alterado."
        : isColeta
          ? "Remove este envio do aparelho. O servidor não é alterado. Se ainda não gravou, será preciso repetir a leitura."
          : "Remove este envio do aparelho. O servidor não é alterado. Se a baixa ainda não gravou, será preciso baixar de novo.",
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Descartar",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusyId(action.actionId);
              try {
                await discardOutboxAction(action.actionId);
                await load();
              } catch (e) {
                Alert.alert("Erro", formatApiError(e, "Não foi possível descartar."));
              } finally {
                setBusyId(null);
              }
            })();
          },
        },
      ]
    );
  };

  const onRetry = async (actionId: string) => {
    setBusyId(actionId);
    try {
      await retryOutboxAction(actionId);
      await load();
    } catch (e) {
      Alert.alert("Erro", formatApiError(e, "Não foi possível tentar de novo."));
    } finally {
      setBusyId(null);
    }
  };

  const onTransfer = async (item: ColetaTransferPending) => {
    if (!(await isOnline())) {
      Alert.alert("Sem conexão", "Conecte-se à internet para transferir a coleta.");
      return;
    }
    setBusyId(item.actionId);
    try {
      await transferirBaseColeta({
        idsSaida: [item.id_saida],
        baseDestino: item.baseDestino,
      });
      await removeTransfer(item.actionId);
      Alert.alert("Transferência", `Pacote transferido para ${item.baseDestino}.`);
      await load();
    } catch (e) {
      Alert.alert("Não foi possível transferir", formatApiError(e, "Tente novamente."));
    } finally {
      setBusyId(null);
    }
  };

  const confirmDiscardTransfer = (item: ColetaTransferPending) => {
    Alert.alert(
      "Descartar pendência?",
      `O pacote ${item.codigo} permanece na base ${item.baseOrigem}. A pendência de transferência será removida deste aparelho.`,
      [
        { text: "Cancelar", style: "cancel" },
        {
          text: "Descartar",
          style: "destructive",
          onPress: () => {
            void (async () => {
              setBusyId(item.actionId);
              try {
                await removeTransfer(item.actionId);
                await load();
              } finally {
                setBusyId(null);
              }
            })();
          },
        },
      ]
    );
  };

  const empty = actions.length === 0 && transferItems.length === 0;

  return (
    <View style={styles.container}>
      <ScreenHeaderBar
        title="Fila de sincronização"
        onBack={() => navigation.goBack()}
        paddingTop={Math.max(12, insets.top)}
      />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />
        }
      >
        <Text style={styles.hint}>
          Itens pendentes, com erro ou aguardando transferência neste aparelho. Você pode tentar de
          novo ou descartar.
        </Text>

        <View style={styles.toolbar}>
          <TouchableOpacity
            style={styles.toolBtn}
            disabled={isSyncing || busyId != null}
            onPress={() => {
              void (async () => {
                setBusyId("__sync__");
                try {
                  if (failedCount > 0) await retryAllFailedOutboxActions();
                  else await processOutboxQueue();
                  await load();
                } finally {
                  setBusyId(null);
                }
              })();
            }}
          >
            <Text style={styles.toolBtnText}>
              {isSyncing ? "Enviando…" : failedCount > 0 ? "Tentar todos" : "Sincronizar"}
            </Text>
          </TouchableOpacity>
          {failedCount > 0 ? (
            <TouchableOpacity
              style={styles.toolBtnDanger}
              disabled={busyId != null}
              onPress={() => {
                Alert.alert(
                  "Descartar envios com erro?",
                  `Remove ${failedCount} item(ns) com erro deste aparelho. O servidor não é alterado.`,
                  [
                    { text: "Cancelar", style: "cancel" },
                    {
                      text: "Descartar",
                      style: "destructive",
                      onPress: () => {
                        void (async () => {
                          setBusyId("__discard_all__");
                          try {
                            await discardAllFailedOutboxActions();
                            await load();
                          } finally {
                            setBusyId(null);
                          }
                        })();
                      },
                    },
                  ]
                );
              }}
            >
              <Text style={styles.toolBtnTextDanger}>Descartar falhos</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {empty ? (
          <Text style={styles.empty}>Nenhum item na fila. Tudo sincronizado neste aparelho.</Text>
        ) : null}

        {transferItems.length > 0 ? (
          <>
            <Text style={styles.sectionTitle}>Transferências pendentes</Text>
            {transferItems.map((item) => (
              <View key={item.actionId} style={styles.card}>
                <Text style={styles.cardTitle}>{item.codigo}</Text>
                <Text style={styles.cardMeta}>
                  De {item.baseOrigem} → {item.baseDestino}
                  {item.servico ? ` · ${item.servico}` : ""}
                </Text>
                <Text style={styles.cardMeta}>Aguardando confirmação de transferência</Text>
                <View style={styles.rowActions}>
                  <TouchableOpacity
                    style={styles.actionBtn}
                    disabled={busyId != null}
                    onPress={() => void onTransfer(item)}
                  >
                    {busyId === item.actionId ? (
                      <ActivityIndicator color={colors.primaryContrast} size="small" />
                    ) : (
                      <Text style={styles.actionBtnText}>Transferir</Text>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.actionBtnDanger}
                    disabled={busyId != null}
                    onPress={() => confirmDiscardTransfer(item)}
                  >
                    <Text style={styles.actionBtnTextDanger}>Descartar</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </>
        ) : null}

        {actions.length > 0 ? (
          <>
            <Text style={styles.sectionTitle}>Fila de envio</Text>
            {actions.map((action) => {
              const canDiscard =
                action.state !== "syncing" &&
                !isCamposPendentesOutbox(action) &&
                (isColetaOutboxKind(action.kind) || action.state === "failed");
              return (
              <View key={action.actionId} style={styles.card}>
                <TouchableOpacity
                  onPress={() => {
                    if (action.camposPendentes && (action.kind === "entregue" || action.kind === "ausente")) {
                      setFormAction(action);
                    }
                  }}
                  disabled={!action.camposPendentes}
                >
                  <Text style={styles.cardTitle}>{titleForAction(action)}</Text>
                </TouchableOpacity>
                <Text style={styles.cardMeta}>
                  {labelKind(action.kind)}
                  {action.baseNome ? ` · ${action.baseNome}` : ""}
                  {` · ${labelState(action)}`}
                  {action.attempts > 0 ? ` · tentativas ${action.attempts}` : ""}
                </Text>
                {action.lastError ? (
                  <Text style={styles.errorText}>
                    {friendlyOutboxActionError({
                      lastError: action.lastError,
                      codigo: action.item?.codigo,
                      baseNome: action.baseNome,
                    })}
                  </Text>
                ) : null}
                <View style={styles.rowActions}>
                  <TouchableOpacity
                    style={styles.actionBtn}
                    disabled={busyId != null || isSyncing || action.state === "syncing"}
                    onPress={() => {
                      if (
                        action.camposPendentes &&
                        (action.kind === "entregue" || action.kind === "ausente")
                      ) {
                        setFormAction(action);
                        return;
                      }
                      void onRetry(action.actionId);
                    }}
                  >
                    {busyId === action.actionId ? (
                      <ActivityIndicator color={colors.primaryContrast} size="small" />
                    ) : (
                      <Text style={styles.actionBtnText}>
                        {action.camposPendentes ? "Completar comprovante" : "Tentar de novo"}
                      </Text>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionBtnDanger, !canDiscard ? { opacity: 0.45 } : null]}
                    disabled={busyId != null || !canDiscard}
                    onPress={() => {
                      if (action.state === "syncing") {
                        Alert.alert(
                          "Aguarde",
                          "Este item ainda está sendo enviado. Aguarde o envio terminar antes de descartar."
                        );
                        return;
                      }
                      if (!canDiscard) {
                        Alert.alert(
                          "Descartar indisponível",
                          isCamposPendentesOutbox(action)
                            ? "Este item precisa do comprovante. Complete os dados da baixa em vez de descartar."
                            : "Para entregas, só é possível descartar itens com erro."
                        );
                        return;
                      }
                      confirmDiscardAction(action);
                    }}
                  >
                    <Text style={styles.actionBtnTextDanger}>Descartar</Text>
                  </TouchableOpacity>
                </View>
              </View>
              );
            })}
          </>
        ) : null}
      </ScrollView>
      <FormEntregaConcluida
        visible={formAction?.kind === "entregue"}
        idSaida={formAction?.idSaidas?.[0] ?? 0}
        extraIdSaidas={(formAction?.idSaidas || []).slice(1)}
        codigo={formAction?.codigo}
        requiredFields={formAction?.requiredCampos || []}
        outboxActionId={formAction?.kind === "entregue" ? formAction.actionId : undefined}
        initialPhotos={(formAction?.photos || []).map((p) => p.localUri).filter(Boolean)}
        initialEntregue={formAction?.entregueBody}
        onClose={() => setFormAction(null)}
        onSuccess={async () => {
          setFormAction(null);
          await load();
        }}
      />
      <FormAusenteModal
        visible={formAction?.kind === "ausente"}
        idSaidas={formAction?.idSaidas || []}
        codigo={formAction?.codigo}
        requiredFields={formAction?.requiredCampos || []}
        outboxActionId={formAction?.kind === "ausente" ? formAction.actionId : undefined}
        initialPhotos={(formAction?.photos || []).map((p) => p.localUri).filter(Boolean)}
        initialMotivoId={formAction?.motivoId}
        initialObservacao={formAction?.observacao}
        onClose={() => setFormAction(null)}
        onSuccess={async () => {
          setFormAction(null);
          await load();
        }}
      />
    </View>
  );
}
