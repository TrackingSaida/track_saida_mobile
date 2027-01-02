export interface JwtClaims {
  sub?: string;
  username?: string;
  sub_base?: string;
  /** Nome amigável da base (JWT); fallback operacional: sub_base. */
  sub_base_nome?: string;
  role?: number;
  /** Flag de perfil coletador (staff JWT). */
  coletador?: boolean;
  tipo_owner?: string;
  /** bases | sellers | ambos. Owner tipo base fica em sellers. */
  clientes_modo?: string;
  ignorar_coleta?: boolean;
  modo_operacao?: string;
  owner_valor?: string;
  motoboy_id?: number;
  /** Entregador operacional do staff (baixa/ocorrência na rua). */
  motoboy_operacional_id?: number;
  pode_ler_coleta?: boolean;
  /** Motoboy pode realizar coleta (e devolução, com config do owner). */
  pode_realizar_coleta?: boolean;
  /** Motoboy pode registrar entrada (só vale com entrada_obrigatoria_habilitada). */
  pode_realizar_entrada?: boolean;
  pode_ler_saida?: boolean;
  pode_digitar_codigo_manual?: boolean;
  /** Motoboy pode lançar avulso (legado = coleta OR saída). */
  pode_lancar_avulso?: boolean;
  pode_criar_avulso_coleta?: boolean;
  pode_criar_avulso_saida?: boolean;
  /** Motoboy deve enviar foto ao lançar avulso. */
  avulso_exige_foto?: boolean;
  /** Owner habilitou devolução de pacotes à sub_base pelo app. */
  devolucao_sub_base_habilitada?: boolean;
  /** Saída só após Registrar Entrada (NA_BASE). */
  entrada_obrigatoria_habilitada?: boolean;
  /** Conferência de saída após Começar Entrega. */
  conferencia_saida_habilitada?: boolean;
  /** Exige confirmação real de saída antes de rota, entrega e ausência. */
  confirmacao_saida_sessoes_habilitada?: boolean;
  /** Com coleta ativa: true impede saída sem coleta; false avisa e permite. */
  bloquear_saida_sem_coleta?: boolean;
  /** Entrada só de pacote já coletado; saída não pula a entrada. */
  exigir_coleta_antes_da_entrada?: boolean;
  [key: string]: unknown;
}

function decodeBase64Url(segment: string): string {
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return atob(normalized + pad);
}

export function decodeJwtPayload(token: string): JwtClaims {
  try {
    const parts = token.split(".");
    if (parts.length < 2) return {};
    const payload = JSON.parse(decodeBase64Url(parts[1]));
    return payload as JwtClaims;
  } catch {
    return {};
  }
}

/** True se o JWT não tem exp ou se já passou (com leve margem). */
export function isJwtExpired(token: string | null | undefined, skewSeconds = 30): boolean {
  if (!token) return true;
  const claims = decodeJwtPayload(token);
  const exp = claims.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) return false;
  return Date.now() >= (exp - skewSeconds) * 1000;
}

/** Segundos até o exp do JWT; null se sem exp. Negativo se já expirou. */
export function secondsUntilJwtExpiry(token: string | null | undefined): number | null {
  if (!token) return null;
  const claims = decodeJwtPayload(token);
  const exp = claims.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
  return Math.floor(exp - Date.now() / 1000);
}
