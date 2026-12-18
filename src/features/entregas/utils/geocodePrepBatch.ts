import { isAxiosError } from "axios";
import { geocodeImportColeta } from "../../operacao/coletasApi";

export type GeocodePrepBatchProgress = {
  done: number;
  total: number;
  ok: number;
  fail: number;
};

export type GeocodePrepBatchResult = {
  ok: number;
  fail: number;
  cancelled: boolean;
};

/** Chunk menor que o da importação: geocode strict é lento e o client tem timeout ~45s. */
const DEFAULT_CHUNK = 5;

function shouldAbortBatch(err: unknown): boolean {
  if (!isAxiosError(err)) return true;
  const status = err.response?.status;
  if (status == null) return true; // rede / timeout sem response
  if (status === 401 || status === 403 || status === 404) return true;
  if (status >= 500) return true;
  return false;
}

/**
 * Geocodifica saídas em lotes (mesmo endpoint da importação de coleta).
 * `stillActive` deve retornar false quando o usuário cancelar.
 * Erros de rede/auth/5xx interrompem o lote (propagam).
 * Quem ainda ficou sem pin deve ser resolvido pelo caller após `loadDeliveries`.
 */
export async function geocodePrepBatch(
  idSaidas: number[],
  opts: {
    chunkSize?: number;
    stillActive: () => boolean;
    onProgress?: (p: GeocodePrepBatchProgress) => void;
  }
): Promise<GeocodePrepBatchResult> {
  const ids = idSaidas.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0);
  const chunkSize = Math.max(1, opts.chunkSize ?? DEFAULT_CHUNK);
  if (!ids.length) {
    return { ok: 0, fail: 0, cancelled: false };
  }

  let ok = 0;
  let fail = 0;
  opts.onProgress?.({ done: 0, total: ids.length, ok: 0, fail: 0 });

  for (let i = 0; i < ids.length; i += chunkSize) {
    if (!opts.stillActive()) {
      return { ok, fail, cancelled: true };
    }
    const slice = ids.slice(i, i + chunkSize);
    try {
      const res = await geocodeImportColeta(slice);
      if (!opts.stillActive()) {
        return { ok, fail, cancelled: true };
      }
      ok += Number(res.com_coordenada || 0);
      fail += Number(res.falhas || 0);
    } catch (err) {
      if (!opts.stillActive()) {
        return { ok, fail, cancelled: true };
      }
      if (shouldAbortBatch(err)) {
        throw err;
      }
      fail += slice.length;
    }
    opts.onProgress?.({
      done: Math.min(i + slice.length, ids.length),
      total: ids.length,
      ok,
      fail,
    });
  }

  if (!opts.stillActive()) {
    return { ok, fail, cancelled: true };
  }
  return { ok, fail, cancelled: false };
}
