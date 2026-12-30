import assert from "node:assert/strict";
import { test } from "node:test";

import {
  deveReabrirParticipacaoNaBase,
  outrosParticipantesEmColeta,
  statusAposFinalizarLocal,
} from "../coletaReabertura";

test("outro coletor ativo impede pintar a base como coletada", () => {
  assert.equal(
    outrosParticipantesEmColeta(
      [
        { user_id: 1, status: "finalizado" },
        { user_id: 2, status: "em_coleta" },
      ],
      1
    ),
    true
  );
  assert.equal(
    statusAposFinalizarLocal({
      statusAtual: "em_coleta",
      participantes: [
        { user_id: 1, status: "finalizado" },
        { user_id: 2, status: "em_coleta" },
      ],
      currentUserId: 1,
      modoFinalizar: "coletado",
    }),
    "em_coleta"
  );
});

test("sozinho ao finalizar pinta a base como coletada", () => {
  assert.equal(
    statusAposFinalizarLocal({
      statusAtual: "em_coleta",
      participantes: [{ user_id: 1, status: "em_coleta" }],
      currentUserId: 1,
      modoFinalizar: "coletado",
    }),
    "coletado"
  );
});

test("sem lista de participantes nao pinta a base como coletada", () => {
  assert.equal(
    statusAposFinalizarLocal({
      statusAtual: "em_coleta",
      participantes: [],
      currentUserId: 1,
      modoFinalizar: "coletado",
    }),
    "em_coleta"
  );
});

test("base em coleta sem participacao propria deve reabrir", () => {
  assert.equal(deveReabrirParticipacaoNaBase({ status: "em_coleta", participando: false }), true);
  assert.equal(deveReabrirParticipacaoNaBase({ status: "em_coleta", participando: true }), false);
  assert.equal(deveReabrirParticipacaoNaBase({ status: "coletado", participando: false }), false);
});
