import React, { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import ScreenHeaderBar from "../../../components/ScreenHeaderBar";
import { useThemeColors } from "../../../theme/colors";
import { space } from "../../../theme/spacing";
import { formatApiError } from "../../../utils/formatApiError";
import type { MotoboyRootStackParamList } from "../../../navigation/motoboyStackTypes";
import {
  getRotaCargaEventos,
  type RotaCargaEvento,
} from "../api";

type Props = NativeStackScreenProps<MotoboyRootStackParamList, "RotaCargaHistorico">;

function textoEvento(item: RotaCargaEvento): string {
  const codigo = (item.codigo || "").trim() || "sem código";
  if (item.sentido === "saiu") {
    const destino = (item.peer_nome || "").trim();
    if (destino) return `O pedido ${codigo} foi para ${destino}`;
    return `O pedido ${codigo} saiu da sua carga`;
  }
  const quem = (item.ator_nome || item.peer_nome || "").trim() || "A operação";
  return `${quem} adicionou o pedido ${codigo} na sua carga`;
}

function horaCurta(iso?: string | null): string {
  const m = String(iso || "").match(/(\d{2}):(\d{2})/);
  if (m) return `${m[1]}:${m[2]}`;
  return "—";
}

export default function RotaCargaHistoricoScreen({ navigation }: Props) {
  const colors = useThemeColors();
  const [itens, setItens] = useState<RotaCargaEvento[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const load = useCallback(async (soft = false) => {
    if (soft) setRefreshing(true);
    else setLoading(true);
    setErro(null);
    try {
      const res = await getRotaCargaEventos();
      setItens(res.itens);
    } catch (err) {
      setErro(formatApiError(err, "Não foi possível carregar o histórico."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const styles = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        body: { padding: space.md, paddingBottom: space.xxl },
        hint: {
          fontSize: 14,
          color: colors.textSecondary,
          marginBottom: space.md,
          lineHeight: 20,
        },
        card: {
          backgroundColor: colors.backgroundCard,
          borderRadius: 12,
          padding: space.md,
          marginBottom: space.sm,
          borderWidth: 1,
          borderColor: colors.border,
        },
        row: { flexDirection: "row", justifyContent: "space-between", marginBottom: 6 },
        badge: {
          fontSize: 12,
          fontWeight: "700",
          color: colors.primary,
          textTransform: "uppercase",
        },
        hora: { fontSize: 12, color: colors.textSecondary },
        texto: { fontSize: 15, color: colors.text, lineHeight: 21, fontWeight: "600" },
        empty: {
          textAlign: "center",
          color: colors.textSecondary,
          marginTop: space.xl,
          fontSize: 14,
          lineHeight: 20,
        },
        erro: { color: "#b91c1c", marginBottom: space.md, fontSize: 14 },
      }),
    [colors]
  );

  return (
    <View style={styles.container}>
      <ScreenHeaderBar title="Mudanças na carga" onBack={() => navigation.goBack()} />
      {loading ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={colors.primary} />
      ) : (
        <FlatList
          contentContainerStyle={styles.body}
          data={itens}
          keyExtractor={(item) => String(item.id)}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />
          }
          ListHeaderComponent={
            <View>
              <Text style={styles.hint}>
                Pedidos que entraram ou saíram da sua carga depois que você já começou a
                entregar.
              </Text>
              {erro ? <Text style={styles.erro}>{erro}</Text> : null}
            </View>
          }
          ListEmptyComponent={
            erro ? null : (
              <Text style={styles.empty}>
                Nenhuma mudança registrada hoje depois que a entrega começou.
              </Text>
            )
          }
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.row}>
                <Text style={styles.badge}>{item.sentido === "saiu" ? "Saiu" : "Entrou"}</Text>
                <Text style={styles.hora}>{horaCurta(item.criado_em)}</Text>
              </View>
              <Text style={styles.texto}>{textoEvento(item)}</Text>
            </View>
          )}
        />
      )}
    </View>
  );
}
