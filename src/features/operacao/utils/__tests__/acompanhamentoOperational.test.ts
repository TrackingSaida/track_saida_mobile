import {
  applyQuickFilterForAgrupar,
  compositionParts,
  deriveRegiaoStatus,
  deriveStatus,
  isFinalizadoCompleto,
  matchesPrazoFilter,
  matchesQuickFilter,
  motivoCobranca,
  sortAcompanhamentoItems,
} from "../acompanhamentoOperational";
import type { AcompanhamentoItem } from "../../acompanhamentoApi";

function row(partial: Partial<AcompanhamentoItem>): AcompanhamentoItem {
  return {
    data: "2026-12-04",
    motoboy_id: 1,
    motoboy_nome: "Teste",
    pedidos: 0,
    entregues: 0,
    em_rota: 0,
    ausente_ou_ocorrencias: 0,
    ...partial,
  };
}

describe("acompanhamentoOperational", () => {
  it("compositionParts calcula em aberto", () => {
    const c = compositionParts(row({ pedidos: 10, entregues: 3, ausente_ou_ocorrencias: 2 }));
    expect(c.emAberto).toBe(5);
    expect(c.pctEntregue).toBe(30);
  });

  it("finalizado só com 100% entregue e zero ocorrência", () => {
    expect(isFinalizadoCompleto(row({ pedidos: 5, entregues: 5, ausente_ou_ocorrencias: 0 }))).toBe(true);
    expect(isFinalizadoCompleto(row({ pedidos: 5, entregues: 4, em_rota: 0, ausente_ou_ocorrencias: 1 }))).toBe(
      false
    );
  });

  it("deriveStatus distingue sem entrega e ocorrência", () => {
    expect(deriveStatus(row({ pedidos: 10, entregues: 0, em_rota: 10 })).key).toBe("sem_entrega");
    expect(
      deriveStatus(row({ pedidos: 10, entregues: 8, em_rota: 0, ausente_ou_ocorrencias: 2 })).key
    ).toBe("com_ocorrencia");
  });

  it("motivoCobranca e filtros de prazo", () => {
    const sem = row({ pedidos: 10, entregues: 0, em_rota: 10, rota_status: "ativa" });
    expect(motivoCobranca(sem)?.filter).toBe("sem_entrega");
    expect(matchesQuickFilter(sem, "sem_entrega")).toBe(true);

    const comD0 = row({ pedidos: 5, entregues: 2, em_rota: 3, entregues_d0: 2 });
    expect(matchesPrazoFilter(comD0, "d0")).toBe(true);
    expect(matchesPrazoFilter(comD0, "d1")).toBe(false);
  });

  it("região críticos e status não usam rota_status", () => {
    const quase = row({
      pedidos: 10,
      entregues: 9,
      em_rota: 1,
      rota_status: null,
      rota: "—",
      regiao: "063",
    });
    expect(deriveRegiaoStatus(quase).label).toBe("Com entregas");
    expect(applyQuickFilterForAgrupar([quase], "criticos", "regiao")).toHaveLength(0);
    expect(applyQuickFilterForAgrupar([quase], "criticos", "motoboy").length).toBeGreaterThan(0);
  });

  it("sort alerta prioriza sem entrega", () => {
    const sem = row({ motoboy_id: 1, pedidos: 5, entregues: 0, em_rota: 5 });
    const carga = row({ motoboy_id: 2, pedidos: 60, entregues: 10, em_rota: 50, rota_status: "ativa" });
    const ordered = sortAcompanhamentoItems([carga, sem], "alerta");
    expect(ordered[0].motoboy_id).toBe(1);
  });
});
