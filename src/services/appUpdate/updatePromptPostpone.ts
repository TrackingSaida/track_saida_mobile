/**
 * Adiamento do aviso de atualização.
 * Antes do login vale só na abertura atual. Depois do login persiste até o próximo login com credenciais.
 */

export function updatePromptUserKey(
  user: { sub?: string; username?: string } | null | undefined
): string | null {
  const sub = (user?.sub || "").trim();
  if (sub) return sub;
  const username = (user?.username || "").trim();
  return username || null;
}

export function shouldShowUpdatePrompt(input: {
  updateRequired: boolean;
  loggedInUserKey: string | null;
  postponedAnonymous: boolean;
  postponedUserKey: string | null;
}): boolean {
  if (!input.updateRequired) return false;
  if (!input.loggedInUserKey) return !input.postponedAnonymous;
  return input.postponedUserKey !== input.loggedInUserKey;
}
