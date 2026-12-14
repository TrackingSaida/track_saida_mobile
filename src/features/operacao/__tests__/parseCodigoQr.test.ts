import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyCodigoParaOperacao } from "../parseCodigoQr";

test("rejeita Magalu LM, MGL e Amazon TBA antes de entrar na fila", () => {
  for (const raw of ["LM213776AP1911357", "LM213776AP19113570", "MGL0000123456", "TBA305477112000"]) {
    const cls = classifyCodigoParaOperacao(raw);
    assert.equal(cls.ok, false, raw);
  }
});

test("não inventa Shopee ao raspar letras de código alfanumérico", () => {
  for (const raw of ["LOG213776AP1911357", "ABC1234567890123", "XYZ2656127018725"]) {
    const cls = classifyCodigoParaOperacao(raw);
    assert.equal(cls.ok, false, raw);
  }
});

test("não inventa ML nem telefone ao raspar letras", () => {
  for (const raw of [
    "LOG11987654321",
    "XX11987654321",
    "ABC45912345678",
    "LOG45912345678",
    "foo45912345678bar",
  ]) {
    const cls = classifyCodigoParaOperacao(raw);
    assert.equal(cls.ok, false, raw);
  }
});

test("grouper Magalu só com dígitos ML", () => {
  const bad = classifyCodigoParaOperacao("external_grouper_code^Ç^1234567890^");
  assert.equal(bad.ok, false);

  const ok = classifyCodigoParaOperacao("external_grouper_code^Ç^459123456789^");
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.codigo, "45912345678");
    assert.equal(ok.servico, "Mercado Livre");
  }
});

test("rejeita grouper, 7-8 dígitos, CP e TIME", () => {
  for (const raw of [
    "external_grouper_code^Ç^1234567890^",
    "12345678",
    "1234567",
    "CP12345",
    "TIME123456",
  ]) {
    const cls = classifyCodigoParaOperacao(raw);
    assert.equal(cls.ok, false, raw);
  }
});

test("aceita Shopee BR e Mercado Livre 45", () => {
  const shopee = classifyCodigoParaOperacao("BR1234567890123");
  assert.equal(shopee.ok, true);
  if (shopee.ok) {
    assert.equal(shopee.codigo, "BR1234567890123");
    assert.equal(shopee.servico, "Shopee");
  }

  const ml = classifyCodigoParaOperacao("45912345678");
  assert.equal(ml.ok, true);
  if (ml.ok) {
    assert.equal(ml.codigo, "45912345678");
    assert.equal(ml.servico, "Mercado Livre");
  }

  const grouperMl = classifyCodigoParaOperacao("external_grouper_code^Ç^459123456789^");
  assert.equal(grouperMl.ok, true);
  if (grouperMl.ok) {
    assert.equal(grouperMl.codigo, "45912345678");
    assert.equal(grouperMl.servico, "Mercado Livre");
  }
});

test("aceita avulso gerado, RTE e telefone BR", () => {
  const avulso = classifyCodigoParaOperacao("AVULSO-9JULHO-000019");
  assert.equal(avulso.ok, true);
  if (avulso.ok) assert.equal(avulso.servico, "Avulso");

  const rte = classifyCodigoParaOperacao("RTE25082600001");
  assert.equal(rte.ok, true);
  if (rte.ok) {
    assert.equal(rte.codigo, "RTE25082600001");
    assert.equal(rte.servico, "Avulso");
  }

  const phone = classifyCodigoParaOperacao("11987654321");
  assert.equal(phone.ok, true);
  if (phone.ok) {
    assert.equal(phone.codigo, "11987654321");
    assert.equal(phone.servico, "Avulso");
  }
});
