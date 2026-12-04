import type { TotaisColetaBase } from "../../features/operacao/coletasApi";
import {
  emptyBaseLocalState,
  useColetaDaySnapshotStore,
} from "../../store/coletaDaySnapshotStore";

export function bumpTotais(prev: TotaisColetaBase, servico: string): TotaisColetaBase {
  const next = { ...prev };
  const s = (servico || "").trim().toLowerCase();
  if (s.includes("shopee")) next.shopee += 1;
  else if (s.includes("mercado") || s === "ml") next.mercado_livre += 1;
  else next.avulso += 1;
  next.total = next.shopee + next.mercado_livre + next.avulso;
  return next;
}

/** Desfaz um bump otimista (ex.: 409 já coletado / outra base). */
export function unbumpTotais(prev: TotaisColetaBase, servico: string): TotaisColetaBase {
  const next = { ...prev };
  const s = (servico || "").trim().toLowerCase();
  if (s.includes("shopee")) next.shopee = Math.max(0, next.shopee - 1);
  else if (s.includes("mercado") || s === "ml") {
    next.mercado_livre = Math.max(0, next.mercado_livre - 1);
  } else next.avulso = Math.max(0, next.avulso - 1);
  next.total = next.shopee + next.mercado_livre + next.avulso;
  return next;
}

export async function rollbackColetaLeituraTotais(params: {
  baseId: number;
  servico: string;
}): Promise<TotaisColetaBase> {
  const prev =
    useColetaDaySnapshotStore.getState().snapshot?.estadoPorBaseId[params.baseId] ||
    emptyBaseLocalState();
  const totaisLocais = unbumpTotais(prev.totaisLocais, params.servico);
  await useColetaDaySnapshotStore.getState().patchEstadoBase(params.baseId, {
    totaisLocais,
    pendentesLeitura: Math.max(0, (prev.pendentesLeitura || 0) - 1),
    idExecucao: prev.idExecucao,
  });
  return totaisLocais;
}
