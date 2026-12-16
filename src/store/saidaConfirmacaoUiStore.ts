import { create } from "zustand";

/**
 * Epoch para Home/Scan refetcharem sessões pendentes.
 * Incrementa após confirmarSaidaSessoes e quando push indica carga/sessão nova
 * (ex.: transferencia_resolvida, pacotes_atribuidos).
 */
type SaidaConfirmacaoUiState = {
  epoch: number;
  markConfirmed: () => void;
  /** Alias semântico: sessão pendente mudou (aceite, atribuição, etc.). */
  bumpPending: () => void;
};

export const useSaidaConfirmacaoUiStore = create<SaidaConfirmacaoUiState>((set) => {
  const bump = () => set((s) => ({ epoch: s.epoch + 1 }));
  return {
    epoch: 0,
    markConfirmed: bump,
    bumpPending: bump,
  };
});
