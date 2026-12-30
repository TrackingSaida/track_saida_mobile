/** Labels amigáveis para status novos. App antigo continua usando situacao_label da API. */
export function rotuloStatusPacote(status?: string | null, labelApi?: string | null): string {
  const fromApi = String(labelApi || "").trim();
  if (fromApi && !fromApi.includes("_")) return fromApi;
  const key = String(status || "")
    .trim()
    .toLowerCase()
    .replace(/_/g, " ");
  if (!key) return fromApi || "—";
  if (key === "enviado sub base") return "Enviado à sub-base";
  if (key === "enviado para base" || key === "enviado para a base") return "Enviado para a base";
  if (key === "recebido transportadora") return "Recebido da transportadora";
  if (key === "na base") return "Na base";
  if (key === "aguardando coleta") return "Aguardando coleta";
  if (key === "saiu" || key === "saiu para entrega" || key === "em rota") return "Saiu para entrega";
  if (key === "entregue") return "Entregue";
  if (key === "ausente") return "Ocorrência";
  if (key === "cancelado" || key === "cancelada") return "Cancelado";
  if (key === "coletado") return "Coletado";
  return fromApi || String(status || "—");
}
