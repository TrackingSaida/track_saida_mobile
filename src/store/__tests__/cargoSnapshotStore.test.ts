import assert from "node:assert/strict";
import { test } from "node:test";
import { cargoSignature } from "../cargoSignature";
import type { EntregaListItem } from "../../features/entregas/types";

function fakeDelivery(partial: Partial<EntregaListItem> & { id_saida: number }): EntregaListItem {
  return {
    id_saida: partial.id_saida,
    codigo: partial.codigo ?? `C${partial.id_saida}`,
    status: partial.status ?? "pendente",
    possui_endereco: partial.possui_endereco ?? true,
    latitude: partial.latitude ?? null,
    longitude: partial.longitude ?? null,
    campos_obrigatorios_entregue: partial.campos_obrigatorios_entregue ?? [],
    campos_obrigatorios_ausente: partial.campos_obrigatorios_ausente ?? [],
    ...(partial as object),
  } as EntregaListItem;
}

test("cargoSignature muda quando lat/lon passam de null para valor", () => {
  const before = [
    fakeDelivery({ id_saida: 1, latitude: null, longitude: null }),
    fakeDelivery({ id_saida: 2, latitude: -23.5, longitude: -46.6 }),
  ];
  const after = [
    fakeDelivery({ id_saida: 1, latitude: -23.51, longitude: -46.61 }),
    fakeDelivery({ id_saida: 2, latitude: -23.5, longitude: -46.6 }),
  ];
  assert.notEqual(cargoSignature(before), cargoSignature(after));
});

test("cargoSignature estável quando coords e campos não mudam", () => {
  const a = [fakeDelivery({ id_saida: 10, latitude: -23.1, longitude: -46.2 })];
  const b = [fakeDelivery({ id_saida: 10, latitude: -23.1, longitude: -46.2 })];
  assert.equal(cargoSignature(a), cargoSignature(b));
});
