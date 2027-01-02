import { Alert } from "react-native";
import { apiClient as client } from "../../services/apiClient";
import { formatApiError } from "../../utils/formatApiError";

export type FluxoRemocaoLeitura = "coleta" | "entrada" | "saida";

export interface AvaliacaoRemocaoLeitura {
  pode_remover: boolean;
  motivo_bloqueio?: string | null;
  fluxo?: FluxoRemocaoLeitura | null;
  efeito?: string | null;
  id_saida: number;
  codigo?: string | null;
  situacao?: string | null;
  status?: string | null;
}

export interface RemoverLeituraResult {
  removido: boolean;
  id_saida: number;
  codigo: string;
  fluxo?: FluxoRemocaoLeitura;
  efeito?: string;
  status?: string;
  idempotente?: boolean;
  totais?: Record<string, number>;
}

export async function avaliarRemocaoLeitura(idSaida: number): Promise<AvaliacaoRemocaoLeitura> {
  const { data } = await client.get<AvaliacaoRemocaoLeitura>(`/leituras/${idSaida}/remocao`);
  return data;
}

export async function removerLeituraPorId(
  idSaida: number,
  motivo?: string
): Promise<RemoverLeituraResult> {
  const { data } = await client.post<RemoverLeituraResult>(`/leituras/${idSaida}/remover`, {
    ...(motivo ? { motivo } : {}),
  });
  return data;
}

export async function removerLeituraPorCodigo(params: {
  codigo: string;
  fluxo: FluxoRemocaoLeitura;
  baseId?: number;
  base?: string;
  dataOperacao?: string;
  motoboyId?: number;
  repasseBaseId?: number;
  motivo?: string;
}): Promise<RemoverLeituraResult> {
  const { data } = await client.post<RemoverLeituraResult>("/leituras/remover-por-codigo", {
    codigo: params.codigo,
    fluxo: params.fluxo,
    ...(params.baseId != null ? { base_id: params.baseId } : {}),
    ...(params.base ? { base: params.base } : {}),
    ...(params.dataOperacao ? { data_operacao: params.dataOperacao } : {}),
    ...(params.motoboyId != null ? { motoboy_id: params.motoboyId } : {}),
    ...(params.repasseBaseId != null ? { repasse_base_id: params.repasseBaseId } : {}),
    ...(params.motivo ? { motivo: params.motivo } : {}),
  });
  return data;
}

export function mensagemErroRemocao(error: unknown, fallback = "Não foi possível remover a leitura."): string {
  const formatted = formatApiError(error, fallback);
  if (formatted && formatted !== "Erro") return formatted;
  return fallback;
}

/** Avalia, mostra motivo se bloqueada, senão confirma e remove. */
export async function confirmarERemoverLeituraPorId(
  idSaida: number,
  codigo: string,
  opts?: {
    onConfirmado?: () => void | Promise<void>;
    motivo?: string;
  }
): Promise<RemoverLeituraResult | null> {
  try {
    const avaliacao = await avaliarRemocaoLeitura(idSaida);
    if (!avaliacao.pode_remover) {
      Alert.alert(
        "Remoção indisponível",
        avaliacao.motivo_bloqueio || "Esta leitura não pode ser removida."
      );
      return null;
    }
  } catch (error: unknown) {
    Alert.alert("Erro", mensagemErroRemocao(error));
    return null;
  }

  return await new Promise((resolve) => {
    Alert.alert("Remover leitura", `Remover o código ${codigo}?`, [
      { text: "Cancelar", style: "cancel", onPress: () => resolve(null) },
      {
        text: "Remover",
        style: "destructive",
        onPress: () => {
          void (async () => {
            try {
              await opts?.onConfirmado?.();
              const result = await removerLeituraPorId(idSaida, opts?.motivo);
              resolve(result);
            } catch (error: unknown) {
              Alert.alert("Erro", mensagemErroRemocao(error));
              resolve(null);
            }
          })();
        },
      },
    ]);
  });
}
