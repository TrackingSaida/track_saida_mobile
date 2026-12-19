/** Impressão estável da fila atual de recusados, para dispensar a notificação. */
export function recusadosFingerprint(ids: Array<number | string | null | undefined>): string {
  const uniq = new Set<number>();
  for (const raw of ids) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) uniq.add(Math.trunc(n));
  }
  return [...uniq].sort((a, b) => a - b).join(",");
}

export function recusadosNotificacaoPendente(opts: {
  total: number;
  ids: Array<number | string | null | undefined>;
  dismissedFingerprint: string | null | undefined;
}): boolean {
  const total = Number(opts.total) || 0;
  if (total <= 0) return false;
  const atual = recusadosFingerprint(opts.ids) || `total:${total}`;
  return (opts.dismissedFingerprint || "") !== atual;
}
