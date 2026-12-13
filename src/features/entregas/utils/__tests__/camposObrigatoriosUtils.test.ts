/**
 * Campos obrigatórios: merge, espera de regras, fila e foto staff.
 * Run: npx tsx src/features/entregas/utils/__tests__/camposObrigatoriosUtils.test.ts
 */
import assert from "node:assert/strict";
import type { EntregaListItem } from "../../types";
import { effectiveFotoComprovanteObrigatoria } from "../../../../utils/role";
import type { JwtClaims } from "../../../../utils/jwt";
import {
  CAMPOS_OBRIGATORIOS_FILA_MSG,
  CAMPOS_REGRAS_CARREGAR_MSG,
  extractCamposFaltantes,
  isCamposObrigatoriosFaltando,
  mergeEntregaPreservingCampos,
  missingCamposAusente,
  missingCamposEntregue,
  overlayCamposObrigatorios,
  resolveCamposLoadState,
  shouldWaitForCamposRules,
} from "../camposObrigatoriosUtils";

function check(name: string, fn: () => void) {
  fn();
  console.log(`✓ ${name}`);
}

function item(partial: Partial<EntregaListItem> & { id_saida: number }): EntregaListItem {
  return {
    codigo: "BR1",
    status: "saiu",
    exibicao: "Pendente",
    servico: "Shopee",
    ...partial,
  } as EntregaListItem;
}

check("upsert/merge preserva campos quando o scan vem vazio", () => {
  const prev = item({
    id_saida: 1,
    campos_obrigatorios_entregue: ["foto", "recebedor"],
    campos_obrigatorios_ausente: ["foto"],
  });
  const scan = item({ id_saida: 1, campos_obrigatorios_entregue: [], campos_obrigatorios_ausente: [] });
  const merged = mergeEntregaPreservingCampos(prev, scan);
  assert.deepEqual(merged.campos_obrigatorios_entregue, ["foto", "recebedor"]);
  assert.deepEqual(merged.campos_obrigatorios_ausente, ["foto"]);
});

check("scan com regras novas substitui lista vazia local", () => {
  const prev = item({ id_saida: 2, campos_obrigatorios_entregue: [] });
  const scan = item({ id_saida: 2, campos_obrigatorios_entregue: ["foto"] });
  const merged = mergeEntregaPreservingCampos(prev, scan);
  assert.deepEqual(merged.campos_obrigatorios_entregue, ["foto"]);
});

check("upsert/merge do scan leve não apaga endereço dos pendentes", () => {
  const prev = item({
    id_saida: 4,
    endereco: "Rua B, 20",
    bairro: "Centro",
    possui_endereco: true,
    latitude: -23.5,
    longitude: -46.6,
    campos_obrigatorios_entregue: ["foto"],
  });
  const scan = item({
    id_saida: 4,
    endereco: null,
    bairro: null,
    possui_endereco: false,
    latitude: null,
    longitude: null,
    campos_obrigatorios_entregue: ["foto"],
  });
  const merged = mergeEntregaPreservingCampos(prev, scan);
  assert.equal(merged.endereco, "Rua B, 20");
  assert.equal(merged.bairro, "Centro");
  assert.equal(merged.possui_endereco, true);
  assert.equal(merged.latitude, -23.5);
  assert.deepEqual(merged.campos_obrigatorios_entregue, ["foto"]);
});

check("overlay na rota não apaga endereço", () => {
  const route = item({
    id_saida: 3,
    endereco: "Rua A, 10",
    campos_obrigatorios_entregue: [],
  });
  const scan = item({
    id_saida: 3,
    endereco: undefined,
    campos_obrigatorios_entregue: ["foto"],
  });
  const next = overlayCamposObrigatorios(route, scan);
  assert.equal(next.endereco, "Rua A, 10");
  assert.deepEqual(next.campos_obrigatorios_entregue, ["foto"]);
});

check("online com lista vazia espera getEntrega", () => {
  assert.equal(shouldWaitForCamposRules({ knownFromProp: [], online: true }), true);
});

check("online com regras conhecidas não espera", () => {
  assert.equal(shouldWaitForCamposRules({ knownFromProp: ["foto"], online: true }), false);
});

check("offline não espera regras (baixa na rua)", () => {
  assert.equal(shouldWaitForCamposRules({ knownFromProp: [], online: false }), false);
});

check("online GET falhou não trava a baixa (vai para a fila)", () => {
  const load = resolveCamposLoadState({
    knownFromProp: [],
    fromApi: [],
    online: true,
    fetchFailed: true,
  });
  assert.equal(load.ready, true);
  assert.equal(load.loadFailed, true);
  assert.match(CAMPOS_REGRAS_CARREGAR_MSG, /fila/i);
});

check("online GET vazio de verdade é sem regra", () => {
  const load = resolveCamposLoadState({
    knownFromProp: [],
    fromApi: [],
    online: true,
    fetchFailed: false,
  });
  assert.equal(load.ready, true);
  assert.equal(load.loadFailed, false);
});

check("online GET falhou mas prop já tem foto fica ready", () => {
  const load = resolveCamposLoadState({
    knownFromProp: ["foto"],
    fromApi: [],
    online: true,
    fetchFailed: true,
  });
  assert.equal(load.ready, true);
  assert.deepEqual(load.fields, ["foto"]);
});

check("online bloqueia confirmar sem foto quando foto é obrigatória", () => {
  const missing = missingCamposEntregue(["foto", "recebedor"], {
    photosCount: 0,
    nomeRecebedor: "Ana",
    tipoRecebedor: "Comprador",
  });
  assert.deepEqual(missing, ["foto"]);
});

check("offline: missingCampos marca pendência para a fila", () => {
  const missing = missingCamposEntregue(["foto"], { photosCount: 0 });
  assert.ok(missing.includes("foto"));
  assert.equal(CAMPOS_OBRIGATORIOS_FILA_MSG, "Informe os dados obrigatórios da baixa.");
});

check("ausente sem foto entra como pendência", () => {
  assert.deepEqual(missingCamposAusente(["foto"], { photosCount: 0 }), ["foto"]);
});

check("422 CAMPOS_OBRIGATORIOS permanece identificável", () => {
  assert.equal(isCamposObrigatoriosFaltando("CAMPOS_OBRIGATORIOS_FALTANDO"), true);
  assert.equal(
    isCamposObrigatoriosFaltando({
      response: { data: { detail: { code: "CAMPOS_OBRIGATORIOS_FALTANDO" } } },
    }),
    true
  );
  assert.equal(isCamposObrigatoriosFaltando("STATUS_FINALIZADO"), false);
});

check("422 grava campos_faltantes para o form da fila", () => {
  const fromAxios = extractCamposFaltantes({
    response: { data: { detail: { campos_faltantes: ["foto", "recebedor"] } } },
  });
  assert.deepEqual(fromAxios, ["foto", "recebedor"]);
});

check("staff isento de foto mesmo com campo foto na config", () => {
  const staff: JwtClaims = { role: 2, sub_base: "X" } as JwtClaims;
  const motoboy: JwtClaims = { role: 4, sub_base: "X" } as JwtClaims;
  assert.equal(effectiveFotoComprovanteObrigatoria(staff, ["foto"]), false);
  assert.equal(effectiveFotoComprovanteObrigatoria(motoboy, ["foto"]), true);
  const requiredStaff = effectiveFotoComprovanteObrigatoria(staff, ["foto"])
    ? ["foto"]
    : [];
  assert.deepEqual(missingCamposEntregue(requiredStaff, { photosCount: 0 }), []);
});

console.log("\nTodos os testes de campos obrigatórios passaram.");
