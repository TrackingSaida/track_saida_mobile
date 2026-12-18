import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildShareDetalhePacoteMessage,
  resolverEvidenciaUltimoEvento,
} from "../operacaoHistoricoUtils";

test("candidável sem foto ainda retorna índice para compartilhar", () => {
  const historico = [
    { evento: "ml_int_sync" },
    { evento: "cancelado" },
    { evento: "devolucao", acao_label: "Devolvido à JRP" },
  ];
  const r = resolverEvidenciaUltimoEvento(historico, []);
  assert.ok(r);
  assert.equal(r!.candidavelHistoricoIndex, 2);
  assert.equal(r!.evidenciaHistoricoIndex, -1);
  assert.deepEqual(r!.globalIndexes, []);
  assert.equal(r!.kind, "devolucao");
});

test("ausência depois devolução usa só fotos da devolução", () => {
  const historico = [
    { evento: "ausente", tentativa: 1 },
    { evento: "devolucao" },
  ];
  const fotos = [
    { key: "saida/1/ausente/a.jpg", evento: "ausente", tentativa: 1 },
    { key: "saida/1/devolucao/b.jpg", evento: "devolucao", tentativa: 1 },
    { key: "saida/1/devolucao/c.jpg", evento: "devolucao", tentativa: 1 },
  ];
  const r = resolverEvidenciaUltimoEvento(historico, fotos);
  assert.ok(r);
  assert.equal(r!.candidavelHistoricoIndex, 1);
  assert.equal(r!.evidenciaHistoricoIndex, 1);
  assert.equal(r!.kind, "devolucao");
  assert.deepEqual(r!.globalIndexes, [1, 2]);
  assert.equal(r!.exportIndex, 1);
});

test("só entrega candidável", () => {
  const historico = [{ evento: "scan" }, { evento: "entregue" }];
  const fotos = [{ key: "saida/1/entregue/x.jpg", evento: "entregue", tentativa: 1 }];
  const r = resolverEvidenciaUltimoEvento(historico, fotos);
  assert.ok(r);
  assert.equal(r!.evidenciaHistoricoIndex, 1);
  assert.deepEqual(r!.globalIndexes, [0]);
});

test("sem candidável retorna null", () => {
  assert.equal(resolverEvidenciaUltimoEvento([{ evento: "ml_int_sync" }], []), null);
});

test("texto share inclui código e evento", () => {
  const msg = buildShareDetalhePacoteMessage({
    codigo: "48868440484",
    status: "CANCELADO",
    servico: "Mercado Livre",
    historico: [
      { evento: "devolucao", acao_label: "Devolvido à JRP", recebido_por: "Andrey" },
    ],
    candidavelHistoricoIndex: 0,
  });
  assert.match(msg, /48868440484/);
  assert.match(msg, /CANCELADO/);
  assert.match(msg, /Devolvido à JRP/);
  assert.match(msg, /Andrey/);
});
