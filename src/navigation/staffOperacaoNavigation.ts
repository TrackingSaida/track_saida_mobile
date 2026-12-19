import type { NavigatorScreenParams } from "@react-navigation/native";
import type { OperacaoStackParamList } from "./staffStackTypes";

/**
 * Abre uma tela da Operação como única rota da pilha.
 * Assim o Voltar não reaproveita uma leitura anterior, como a de coletas.
 */
export function paramsPilhaUnicaOperacao(
  screen: keyof OperacaoStackParamList
): NavigatorScreenParams<OperacaoStackParamList> {
  return {
    state: {
      index: 0,
      routes: [{ name: screen }],
    },
  };
}
