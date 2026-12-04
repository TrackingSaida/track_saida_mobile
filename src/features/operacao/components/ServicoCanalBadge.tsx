import React, { useMemo } from "react";
import { View, Text, Image, StyleSheet } from "react-native";
import { servicoCanalLogo } from "../../entregas/utils/servicoCanalLogo";
import { servicoTipo } from "../../entregas/utils/servico";

type Props = {
  servico: string;
  quantidade: number;
  bg: string;
  fg: string;
};

/** Badge de contagem com logo oficial (Shopee/ML) ou texto (Avulso). */
export default function ServicoCanalBadge({ servico, quantidade, bg, fg }: Props) {
  const logo = servicoCanalLogo(servico);
  const label = servicoTipo(servico) === "Flex" ? "ML" : servicoTipo(servico);
  const styles = useMemo(
    () =>
      StyleSheet.create({
        badge: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 6,
          borderRadius: 8,
          backgroundColor: bg,
        },
        logo: { width: 56, height: 22 },
        text: { fontSize: 12, fontWeight: "700", color: fg },
      }),
    [bg, fg]
  );

  return (
    <View style={styles.badge}>
      {logo ? (
        <Image source={logo} style={styles.logo} resizeMode="contain" accessibilityLabel={label} />
      ) : (
        <Text style={styles.text}>{label}</Text>
      )}
      <Text style={styles.text}>{quantidade}</Text>
    </View>
  );
}
