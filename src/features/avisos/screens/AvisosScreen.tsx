import React, { useCallback, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import { useThemeColors } from "../../../theme/colors";
import { space } from "../../../theme/spacing";
import type { MaisStackParamList } from "../../../screens/MaisScreen";
import {
  avisoItemKey,
  isComunicadoKind,
  kindLabel,
  limparAvisos,
  listAvisos,
  marcarItemLido,
  marcarTodosLidos,
  type AvisoItem,
} from "../api";
import { useAvisosUnreadStore } from "../../../store/avisosUnreadStore";
import { useAvisosCacheStore } from "../../../store/avisosCacheStore";
import { usePedidosRecusadosStore } from "../../../store/pedidosRecusadosStore";
import { recusadosNotificacaoPendente } from "../../../features/operacao/pedidosRecusadosNotif";
import { useAuthStore } from "../../../store/authStore";
import { isAdminRole } from "../../../utils/role";

type Props = NativeStackScreenProps<MaisStackParamList, "Avisos">;

export default function AvisosScreen({ navigation }: Props) {
  const colors = useThemeColors();
  const [items, setItems] = useState<AvisoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState(false);
  const busyActionRef = useRef(false);
  const loadGenRef = useRef(0);
  const refreshUnread = useAvisosUnreadStore((s) => s.refresh);
  const role = useAuthStore((s) => s.currentUser?.role) as number | undefined;
  const recusadosTotal = usePedidosRecusadosStore((s) => s.total);
  const recusadosIds = usePedidosRecusadosStore((s) => s.ids);
  const recusadosDismissed = usePedidosRecusadosStore((s) => s.dismissedFingerprint);
  const refreshRecusados = usePedidosRecusadosStore((s) => s.refresh);
  const dismissRecusadosNotif = usePedidosRecusadosStore((s) => s.dismissNotificacao);
  const mostrarFaixaRecusados =
    isAdminRole(role) &&
    recusadosNotificacaoPendente({
      total: recusadosTotal,
      ids: recusadosIds,
      dismissedFingerprint: recusadosDismissed,
    });

  const hasUnread = useMemo(
    () => items.some((item) => !item.lido) || mostrarFaixaRecusados,
    [items, mostrarFaixaRecusados]
  );
  const hasItems = items.length > 0 || mostrarFaixaRecusados;

  const setBusy = useCallback((value: boolean) => {
    busyActionRef.current = value;
    setBusyAction(value);
  }, []);

  const load = useCallback(async (soft = false) => {
    if (busyActionRef.current) return;
    const gen = ++loadGenRef.current;
    if (soft) setRefreshing(true);
    else setLoading(true);
    try {
      const rows = await listAvisos();
      if (gen !== loadGenRef.current || busyActionRef.current) return;
      const cached = useAvisosCacheStore.getState().list();
      const byKey = new Map<string, AvisoItem>();
      for (const row of cached) {
        // Cache de comunicado já lido não deve voltar ao feed após limpar/marcar.
        if (row.lido) continue;
        byKey.set(avisoItemKey(row), row);
      }
      for (const row of rows) {
        byKey.set(avisoItemKey(row), row);
        if (isComunicadoKind(row.kind) && (row.source || "aviso") === "aviso") {
          useAvisosCacheStore.getState().upsert(row);
        }
      }
      setItems(
        [...byKey.values()].sort((a, b) => {
          const ta = a.criado_em || "";
          const tb = b.criado_em || "";
          if (ta !== tb) return tb.localeCompare(ta);
          return b.id - a.id;
        })
      );
      void refreshUnread();
    } catch {
      if (gen !== loadGenRef.current) return;
      // Mantém lista atual; não substitui só pelo cache parcial (sem inbox).
    } finally {
      if (gen === loadGenRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [refreshUnread]);

  useFocusEffect(
    useCallback(() => {
      void load();
      void refreshRecusados();
    }, [load, refreshRecusados])
  );

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        actionsBar: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: space.md,
          paddingTop: space.sm,
          paddingBottom: space.xs,
        },
        actionPill: {
          minHeight: 36,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: colors.inputBorder,
          backgroundColor: colors.inputBackground,
          paddingHorizontal: 12,
          paddingVertical: 6,
          alignItems: "center",
          justifyContent: "center",
        },
        actionPillText: {
          fontSize: 13,
          fontWeight: "600",
          color: colors.text,
        },
        actionPillDisabled: {
          opacity: 0.45,
        },
        card: {
          backgroundColor: colors.backgroundCard,
          borderRadius: 12,
          padding: space.md,
          marginHorizontal: space.md,
          marginBottom: space.sm,
          borderWidth: 1,
          borderColor: colors.border,
        },
        unread: { borderColor: colors.primary, borderWidth: 2 },
        title: { fontSize: 16, fontWeight: "800", color: colors.text },
        kindRow: { flexDirection: "row", alignItems: "center", marginTop: 6, gap: 6 },
        kindBadge: {
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 8,
          backgroundColor: colors.primarySoft,
        },
        kindText: { fontSize: 11, fontWeight: "800", color: colors.primary },
        urgentBadge: {
          paddingHorizontal: 8,
          paddingVertical: 2,
          borderRadius: 8,
          backgroundColor: "#FEE2E2",
        },
        urgentText: { fontSize: 11, fontWeight: "800", color: "#B91C1C" },
        preview: { marginTop: 8, color: colors.textSecondary, fontSize: 14 },
        empty: { textAlign: "center", color: colors.textSecondary, marginTop: 40 },
        faixaRecusado: {
          marginHorizontal: space.md,
          marginBottom: space.sm,
          marginTop: space.sm,
          borderRadius: 12,
          padding: space.md,
          backgroundColor: "rgba(220, 53, 69, 0.1)",
          borderWidth: 1,
          borderColor: "rgba(220, 53, 69, 0.35)",
        },
        faixaRecusadoTitle: { fontSize: 16, fontWeight: "800", color: "#B91C1C" },
        faixaRecusadoSub: { marginTop: 4, fontSize: 13, color: colors.textSecondary },
      }),
    [colors]
  );

  const goPedidosRecusados = () => {
    const tabNav = navigation.getParent()?.getParent();
    (tabNav as { navigate: (a: string, b?: object) => void } | undefined)?.navigate("Inicio", {
      screen: "PedidosRecusados",
    });
  };

  const onMarcarTodas = () => {
    if (!hasUnread || busyAction) return;
    Alert.alert("Marcar todas como lidas", "Deseja marcar todos os avisos como lidos?", [
      { text: "Cancelar", style: "cancel" },
      {
        text: "Marcar todas",
        onPress: () => {
          void (async () => {
            setBusy(true);
            loadGenRef.current += 1;
            try {
              if (items.some((item) => !item.lido)) {
                const res = await marcarTodosLidos();
                if (!res.ok) {
                  Alert.alert("Erro", "Não foi possível marcar os avisos como lidos.");
                  return;
                }
                useAvisosCacheStore.getState().markAllRead();
                setItems((prev) => prev.map((row) => ({ ...row, lido: true })));
              }
              if (mostrarFaixaRecusados) {
                await dismissRecusadosNotif();
              }
              void refreshUnread({ playOnIncrease: false });
            } catch {
              Alert.alert("Erro", "Não foi possível marcar os avisos como lidos.");
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  };

  const onLimpar = () => {
    if (!hasItems || busyAction) return;
    Alert.alert("Limpar avisos", "Remover todos os avisos da lista?", [
      { text: "Cancelar", style: "cancel" },
      {
        text: "Limpar",
        style: "destructive",
        onPress: () => {
          void (async () => {
            setBusy(true);
            loadGenRef.current += 1;
            try {
              if (items.length > 0) {
                const res = await limparAvisos();
                if (!res.ok) {
                  Alert.alert("Erro", "Não foi possível limpar os avisos.");
                  return;
                }
                useAvisosCacheStore.getState().clear();
                setItems([]);
              }
              if (mostrarFaixaRecusados) {
                await dismissRecusadosNotif();
              }
              void refreshUnread({ playOnIncrease: false });
            } catch {
              Alert.alert("Erro", "Não foi possível limpar os avisos.");
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  };

  const onPressItem = async (item: AvisoItem) => {
    if (!item.lido) {
      try {
        await marcarItemLido(item);
        const updated = { ...item, lido: true };
        if (isComunicadoKind(item.kind) && (item.source || "aviso") === "aviso") {
          useAvisosCacheStore.getState().upsert(updated);
        }
        setItems((prev) =>
          prev.map((row) =>
            avisoItemKey(row) === avisoItemKey(item) ? { ...row, lido: true } : row
          )
        );
        void refreshUnread({ playOnIncrease: false });
      } catch {
        // segue a navegação mesmo se mark-read falhar
      }
    }

    if (isComunicadoKind(item.kind)) {
      const avisoId =
        (item.source || "aviso") === "aviso"
          ? item.id
          : item.ref_id != null
            ? Number(item.ref_id)
            : item.id;
      navigation.navigate("AvisoDetail", {
        avisoId,
        titulo: item.titulo,
        mensagem: item.mensagem,
        prioridade: item.prioridade,
      });
      return;
    }

    const kind = item.kind || "";
    if (kind === "rota_pedido_entrou" || kind === "rota_pedido_saiu") {
      const root = navigation.getParent()?.getParent() as
        | { navigate: (a: string, b?: object) => void }
        | undefined;
      root?.navigate("RotaCargaHistorico");
      return;
    }
    if (kind === "pacotes_atribuidos" || kind === "pacote_removido_carga") {
      const tabNav = navigation.getParent()?.getParent();
      (tabNav as { navigate: (a: string, b?: object) => void } | undefined)?.navigate("Entregas", {
        initialTab: "pendente",
        todosPendentes: true,
      });
      return;
    }

    Alert.alert(item.titulo, item.mensagem);
  };

  const showActionsBar = hasItems || hasUnread;

  return (
    <View style={styles.container}>
      <ScreenHeaderBar title="Avisos" onBack={() => navigation.goBack()} />
      {showActionsBar ? (
        <View style={styles.actionsBar}>
          {hasUnread ? (
            <TouchableOpacity
              style={[styles.actionPill, busyAction && styles.actionPillDisabled]}
              onPress={onMarcarTodas}
              disabled={busyAction}
              accessibilityLabel="Marcar todas como lidas"
            >
              <Text style={styles.actionPillText}>Marcar todas</Text>
            </TouchableOpacity>
          ) : null}
          {hasItems ? (
            <TouchableOpacity
              style={[styles.actionPill, busyAction && styles.actionPillDisabled]}
              onPress={onLimpar}
              disabled={busyAction}
              accessibilityLabel="Limpar avisos"
            >
              <Text style={styles.actionPillText}>Limpar</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}
      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={colors.primary} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => avisoItemKey(item)}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                void load(true);
                void refreshRecusados();
              }}
              enabled={!busyAction}
            />
          }
          ListHeaderComponent={
            mostrarFaixaRecusados ? (
              <TouchableOpacity style={styles.faixaRecusado} onPress={goPedidosRecusados}>
                <Text style={styles.faixaRecusadoTitle}>
                  {recusadosTotal === 1
                    ? "1 pedido recusado"
                    : `${recusadosTotal} pedidos recusados`}
                </Text>
                <Text style={styles.faixaRecusadoSub}>Toque para ver a lista e cancelar na consulta.</Text>
              </TouchableOpacity>
            ) : null
          }
          ListEmptyComponent={
            mostrarFaixaRecusados ? null : (
              <Text style={styles.empty}>Nenhum aviso por enquanto.</Text>
            )
          }
          renderItem={({ item }) => (
            <TouchableOpacity
              style={[styles.card, !item.lido && styles.unread]}
              onPress={() => void onPressItem(item)}
            >
              <Text style={styles.title}>{item.titulo}</Text>
              <View style={styles.kindRow}>
                <View style={styles.kindBadge}>
                  <Text style={styles.kindText}>{kindLabel(item.kind)}</Text>
                </View>
                {item.prioridade === "urgente" ? (
                  <View style={styles.urgentBadge}>
                    <Text style={styles.urgentText}>URGENTE</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.preview} numberOfLines={2}>
                {item.mensagem}
              </Text>
            </TouchableOpacity>
          )}
        />
      )}
    </View>
  );
}
