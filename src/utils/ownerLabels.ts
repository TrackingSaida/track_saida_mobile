import type { JwtClaims } from "./jwt";

export type OwnerTipo = "base" | "subbase";
export type ClientesModo = "bases" | "sellers" | "ambos";

/** Tipo do owner: base = labels Seller; qualquer outro valor = Base. */
export function normalizeTipoOwner(raw: unknown): OwnerTipo {
  const v = String(raw ?? "").trim().toLowerCase();
  return v === "base" ? "base" : "subbase";
}

export function normalizeClientesModo(raw: unknown, tipoOwner?: unknown): ClientesModo {
  if (normalizeTipoOwner(tipoOwner) === "base") return "sellers";
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "sellers" || v === "ambos") return v;
  return "bases";
}

export function getOwnerTipo(
  user?: Pick<JwtClaims, "tipo_owner"> | Record<string, unknown> | null
): OwnerTipo {
  if (!user) return "subbase";
  const rec = user as Record<string, unknown>;
  return normalizeTipoOwner(rec.tipo_owner ?? rec.tipoOwner);
}

export function getClientesModo(
  user?: Pick<JwtClaims, "tipo_owner" | "clientes_modo"> | Record<string, unknown> | null
): ClientesModo {
  if (!user) return "bases";
  const rec = user as Record<string, unknown>;
  return normalizeClientesModo(rec.clientes_modo ?? rec.clientesModo, rec.tipo_owner ?? rec.tipoOwner);
}

export function isOwnerTipoBase(user?: Pick<JwtClaims, "tipo_owner"> | null): boolean {
  return getOwnerTipo(user) === "base";
}

export function trabalhaComSellers(
  user?: Pick<JwtClaims, "tipo_owner" | "clientes_modo"> | null
): boolean {
  const modo = getClientesModo(user);
  return modo === "sellers" || modo === "ambos";
}

export function trabalhaComBases(
  user?: Pick<JwtClaims, "tipo_owner" | "clientes_modo"> | null
): boolean {
  const modo = getClientesModo(user);
  return modo === "bases" || modo === "ambos";
}

/** Seller, Cliente ou Base conforme o modo de clientes. */
export function ownerEntityLabel(
  user?: Pick<JwtClaims, "tipo_owner" | "clientes_modo"> | null
): string {
  const modo = getClientesModo(user);
  if (modo === "sellers") return "Seller";
  if (modo === "ambos") return "Cliente";
  return "Base";
}

export function ownerEntityLabelLower(
  user?: Pick<JwtClaims, "tipo_owner" | "clientes_modo"> | null
): string {
  return ownerEntityLabel(user).toLowerCase();
}

export function ownerEntityArticle(
  user?: Pick<JwtClaims, "tipo_owner" | "clientes_modo"> | null
): "o" | "a" {
  return getClientesModo(user) === "bases" ? "a" : "o";
}
