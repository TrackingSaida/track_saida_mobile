import type { JwtClaims } from "./jwt";

function asRole(role: unknown): number | undefined {
  if (typeof role === "number" && Number.isFinite(role)) return Math.trunc(role);
  if (typeof role === "string" && /^\d+$/.test(role.trim())) return Number(role.trim());
  return undefined;
}

/** Aceita só true explícito (evita string/"false" virar truthy). */
function asExplicitTrue(value: unknown): boolean {
  return value === true || value === 1 || value === "true" || value === "1";
}

/** Motoboy no app mobile (JWT role=4). */
export function isMotoboyRole(role: number | undefined): boolean {
  return asRole(role) === 4;
}

/** Admin, root, operador ou coletador (painel / operação). */
export function isStaffOperacaoRole(role: number | undefined): boolean {
  const r = asRole(role);
  return r === 0 || r === 1 || r === 2 || r === 3;
}

/** Root/Admin no contexto do app (ações sensíveis). */
export function isAdminRole(role: number | undefined): boolean {
  const r = asRole(role);
  return r === 0 || r === 1;
}

/** Root, admin ou operador (lançamento retroativo / correções sensíveis). */
export function isAdminOperadorRole(role: number | undefined): boolean {
  const r = asRole(role);
  return r === 0 || r === 1 || r === 2;
}

/** Baixa/ocorrência no mobile por operação (root/admin/operador; sem coletador). */
export function isStaffEntregaRole(role: number | undefined): boolean {
  return isAdminOperadorRole(role);
}

/** ID do motoboy usado nas APIs de entrega/rota (motoboy real ou operacional do staff). */
export function getEntregaActorMotoboyId(claims: JwtClaims | null | undefined): number | null {
  if (!claims) return null;
  const r = asRole(claims.role);
  if (isStaffEntregaRole(r)) {
    // Staff: só Motoboy operacional — não usar motoboy_id residual do JWT.
    const operacional = Number(claims.motoboy_operacional_id ?? 0);
    return operacional > 0 ? operacional : null;
  }
  if (isMotoboyRole(r)) {
    const id = Number(claims.motoboy_id ?? 0);
    return id > 0 ? id : null;
  }
  const id = Number(claims.motoboy_id ?? 0);
  return id > 0 ? id : null;
}

/**
 * Leitura de saídas / consulta: staff (0–3) sempre pode na UI; motoboy segue flag do token.
 */
export function effectivePodeLerSaida(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  const r = asRole(claims.role);
  if (isStaffOperacaoRole(r)) return true;
  if (isMotoboyRole(r)) return asExplicitTrue(claims.pode_ler_saida);
  return asExplicitTrue(claims.pode_ler_saida);
}

export type ModoOperacaoColeta = "desativado" | "codigo" | "coleta_manual" | "ambos";

export function modoOperacaoColeta(claims: JwtClaims | null | undefined): ModoOperacaoColeta {
  if (!claims || claims.ignorar_coleta === true) return "desativado";
  const modo = String(claims.modo_operacao || "codigo").trim().toLowerCase();
  if (modo === "coleta_manual" || modo === "ambos" || modo === "codigo") return modo;
  return "codigo";
}

/** Câmera e leitor físico. */
export function permiteLeituraColeta(claims: JwtClaims | null | undefined): boolean {
  const modo = modoOperacaoColeta(claims);
  return modo === "codigo" || modo === "ambos";
}

/** Lançamento por quantidades (Flex/Shopee/Avulso). */
export function permiteManualColeta(claims: JwtClaims | null | undefined): boolean {
  const modo = modoOperacaoColeta(claims);
  return modo === "coleta_manual" || modo === "ambos";
}

/**
 * Leitura de coletas: respeita ignorar_coleta; staff 0–3 com coleta ativa no owner; motoboy segue token.
 */
export function effectivePodeLerColeta(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  if (claims.ignorar_coleta === true) return false;
  const r = asRole(claims.role);
  if (isStaffOperacaoRole(r)) return true;
  if (isMotoboyRole(r)) return asExplicitTrue(claims.pode_ler_coleta);
  return asExplicitTrue(claims.pode_ler_coleta);
}

/** Digitação manual: nega só com false explícito (default liberado). */
function asDefaultTrue(value: unknown): boolean {
  if (value === false || value === 0 || value === "false" || value === "0") return false;
  return true;
}

/**
 * Digitação manual de código: staff (0–3) sempre pode; motoboy liberado por padrão (opt-out).
 */
export function effectivePodeDigitarCodigoManual(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  const r = asRole(claims.role);
  if (isStaffOperacaoRole(r)) return true;
  if (isMotoboyRole(r)) return asDefaultTrue(claims.pode_digitar_codigo_manual);
  return false;
}

/**
 * Lançar avulso: staff (0–3) sempre pode; motoboy liberado por padrão (opt-out).
 * Legado: `pode_lancar_avulso`. Novo: flags por fluxo.
 */
export function effectivePodeLancarAvulso(claims: JwtClaims | null | undefined): boolean {
  return effectivePodeCriarAvulsoColeta(claims) || effectivePodeCriarAvulsoSaida(claims);
}

export function effectivePodeCriarAvulsoColeta(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  const r = asRole(claims.role);
  if (isStaffOperacaoRole(r)) return true;
  if (isMotoboyRole(r)) {
    if (claims.pode_criar_avulso_coleta !== undefined) return asDefaultTrue(claims.pode_criar_avulso_coleta);
    return asDefaultTrue(claims.pode_lancar_avulso);
  }
  return false;
}

export function effectivePodeCriarAvulsoSaida(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  const r = asRole(claims.role);
  if (isStaffOperacaoRole(r)) return true;
  if (isMotoboyRole(r)) {
    if (claims.pode_criar_avulso_saida !== undefined) return asDefaultTrue(claims.pode_criar_avulso_saida);
    return asDefaultTrue(claims.pode_lancar_avulso);
  }
  return false;
}

export type AvulsoExigeFotoMotoboy = { avulso_exige_foto?: boolean } | null | undefined;

/**
 * Foto obrigatória no avulso: só motoboy (JWT/global).
 * Root/admin/operador: opcional (nunca bloqueia).
 */
export function effectiveAvulsoExigeFoto(
  claims: JwtClaims | null | undefined,
  _selectedMotoboy?: AvulsoExigeFotoMotoboy
): boolean {
  if (!claims) return false;
  const r = asRole(claims.role);
  // Staff de operação (0–2) e coletador (3): nunca bloqueia por falta de foto.
  if (isStaffOperacaoRole(r)) return false;
  if (isMotoboyRole(r)) return asExplicitTrue(claims.avulso_exige_foto);
  return false;
}

/** Foto/comprovante na conclusão (entregue/ausente): obrigatória só para motoboy. */
export function effectiveFotoComprovanteObrigatoria(
  claims: JwtClaims | null | undefined,
  requiredCampos: Iterable<string> | null | undefined
): boolean {
  if (!claims || !isMotoboyRole(asRole(claims.role))) return false;
  for (const raw of requiredCampos || []) {
    if (String(raw || "").trim().toLowerCase() === "foto") return true;
  }
  return false;
}

/**
 * Exibir campo de foto no modal de avulso:
 * - staff (root/admin/operador/coletador): sempre, como opcional (salvo exigência acima);
 * - motoboy: só quando a foto for obrigatória.
 */
export function effectiveAvulsoPermitirFotos(
  claims: JwtClaims | null | undefined,
  selectedMotoboy?: AvulsoExigeFotoMotoboy
): boolean {
  if (!claims) return false;
  if (isStaffOperacaoRole(asRole(claims.role))) return true;
  return effectiveAvulsoExigeFoto(claims, selectedMotoboy);
}

/** Owner exige entrada na base antes da saída. */
export function effectiveEntradaObrigatoria(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  return asExplicitTrue(claims.entrada_obrigatoria_habilitada);
}

/**
 * Pode abrir/registrar entrada: staff com módulo ON; motoboy com módulo ON e flag (default OFF).
 */
export function effectivePodeRealizarEntrada(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  if (!effectiveEntradaObrigatoria(claims)) return false;
  const r = asRole(claims.role);
  if (isStaffOperacaoRole(r)) return true;
  if (isMotoboyRole(r)) return asExplicitTrue(claims.pode_realizar_entrada);
  return false;
}

/** Owner habilitou Conferência de Saída. */
export function effectiveConferenciaSaida(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  return asExplicitTrue(claims.conferencia_saida_habilitada);
}

/** Owner habilitou confirmação real de saída por sessões. */
export function effectiveConfirmacaoSaidaSessoes(
  claims: JwtClaims | null | undefined
): boolean {
  if (!claims) return false;
  return asExplicitTrue(claims.confirmacao_saida_sessoes_habilitada);
}

/** Owner exige seleção de avulso na saída (Coleta e/ou Entrada ativos). */
export function ownerExigeSelecaoAvulso(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  const coletaOn = claims.ignorar_coleta !== true;
  const entradaOn = asExplicitTrue(claims.entrada_obrigatoria_habilitada);
  return coletaOn || entradaOn;
}

/**
 * Devolver pacotes: config do owner ligada.
 * Staff (0–3): só config. Motoboy (4): config + pode_realizar_coleta.
 */
export function effectivePodeDevolverPacotes(claims: JwtClaims | null | undefined): boolean {
  if (!claims) return false;
  if (!asExplicitTrue(claims.devolucao_sub_base_habilitada)) return false;
  const r = asRole(claims.role);
  if (isStaffOperacaoRole(r)) return true;
  if (isMotoboyRole(r)) return asExplicitTrue(claims.pode_realizar_coleta);
  return false;
}

/** Rótulo curto para exibição (opcional). */
export function staffRoleLabel(role: number | undefined): string {
  switch (asRole(role)) {
    case 0:
      return "Root";
    case 1:
      return "Admin";
    case 2:
      return "Operador";
    case 3:
      return "Coletador";
    default:
      return "Operação";
  }
}
