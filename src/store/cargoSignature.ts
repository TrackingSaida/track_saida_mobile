import type { EntregaListItem } from "../features/entregas/types";

/**
 * Assinatura curta do cargo em memória/snapshot.
 * Inclui lat/lon para que geocode em lote invalide a assinatura e `loadDeliveries` atualize a lista.
 */
export function cargoSignature(pending: EntregaListItem[]): string {
  const ids = pending.map((d) => d.id_saida).join(",");
  const campos = pending
    .map((d) => {
      const e = (d.campos_obrigatorios_entregue || []).join(".");
      const a = (d.campos_obrigatorios_ausente || []).join(".");
      const lat = d.latitude != null && Number.isFinite(Number(d.latitude)) ? String(d.latitude) : "";
      const lon =
        d.longitude != null && Number.isFinite(Number(d.longitude)) ? String(d.longitude) : "";
      return `${d.id_saida}:${e}/${a}:${lat},${lon}`;
    })
    .join("|");
  return `${pending.length}:${ids}:${campos}`;
}
