/** Outro participante ainda em coleta: a base não fecha só porque este usuário finalizou. */
export function outrosParticipantesEmColeta(
  participantes: { user_id?: number; status?: string }[] | undefined,
  currentUserId: number | null
): boolean {
  if (currentUserId == null) return false;
  return (participantes || []).some(
    (p) => p.status === "em_coleta" && Number(p.user_id) !== Number(currentUserId)
  );
}

/**
 * Finalizar local só pinta a base como coletada/sem volume quando ninguém mais está coletando.
 * Se a base continua Em coleta, apenas encerra a participação local.
 */
export function statusAposFinalizarLocal(params: {
  statusAtual?: string;
  participantes?: { user_id?: number; status?: string }[];
  currentUserId: number | null;
  modoFinalizar?: "coletado" | "sem_volume";
}): "em_coleta" | "coletado" | "sem_volume" {
  const participantes = params.participantes || [];
  // Sem lista atual, não fecha a base só com o snapshot local.
  if (participantes.length === 0 && params.statusAtual !== "coletado" && params.statusAtual !== "sem_volume") {
    return "em_coleta";
  }
  if (
    params.statusAtual === "em_coleta" &&
    outrosParticipantesEmColeta(participantes, params.currentUserId)
  ) {
    return "em_coleta";
  }
  return params.modoFinalizar === "sem_volume" ? "sem_volume" : "coletado";
}

/** Base ainda aberta e participação própria já encerrada: reabre no iniciar, sem acréscimo. */
export function deveReabrirParticipacaoNaBase(params: {
  status?: string;
  participando?: boolean;
}): boolean {
  return params.status === "em_coleta" && !params.participando;
}
