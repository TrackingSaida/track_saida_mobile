/**
 * Marca login com credenciais (tela de login ou escolha de base).
 * Refresh, biometria e re-login silencioso não passam por aqui.
 */
let credentialLoginSeq = 0;
const listeners = new Set<() => void>();

export function markCredentialLogin(): void {
  credentialLoginSeq += 1;
  listeners.forEach((listener) => listener());
}

export function getCredentialLoginSeq(): number {
  return credentialLoginSeq;
}

export function subscribeCredentialLogin(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
