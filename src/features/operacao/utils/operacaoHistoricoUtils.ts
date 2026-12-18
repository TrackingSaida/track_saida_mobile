import type { Ionicons } from "@expo/vector-icons";

export type EventoHistoricoKey =
  | "scan"
  | "lido"
  | "leitura"
  | "em_rota"
  | "saiu"
  | "entregue"
  | "entregue_lote"
  | "ausente"
  | "ausente_lote"
  | "cancelado"
  | "devolucao"
  | "nova_tentativa"
  | "liberacao_ausencias"
  | "coleta"
  | "criado_coleta"
  | "reatribuido"
  | "reatribuicao"
  | "assumir"
  | "assumido"
  | "reatribuido_em_rota"
  | "lancar_avulso"
  | "nova_saida_mesmo_entregador"
  | "desatribuido"
  | "removido_sem_inicio"
  | "endereco_atualizado"
  | "rota_criada"
  | "rota_recalculada"
  | "encerrado_sistema"
  | "rota_cancelada"
  | "entrada_base"
  | "saida_conferida"
  | "saida_reconferida"
  | "leitura_removida"
  | "unknown";

const LABELS: Partial<Record<EventoHistoricoKey, string>> = {
  scan: "Pedido adicionado",
  lido: "Pedido adicionado",
  leitura: "Pedido adicionado",
  lancar_avulso: "Pedido adicionado",
  em_rota: "Saiu para entrega",
  saiu: "Saiu para entrega",
  entregue: "Entrega realizada",
  entregue_lote: "Entrega realizada",
  ausente: "Ocorrência",
  ausente_lote: "Ocorrência",
  cancelado: "Pedido cancelado",
  devolucao: "Devolvido à base coletada",
  nova_tentativa: "Nova tentativa liberada",
  liberacao_ausencias: "Nova tentativa liberada pela operação",
  coleta: "Pacote coletado",
  criado_coleta: "Pacote coletado",
  entrada_base: "Entrada na base",
  saida_conferida: "Saída conferida",
  saida_reconferida: "Saída reconferida",
  reatribuido: "Entregador reatribuído",
  reatribuicao: "Entregador reatribuído",
  assumir: "Entregador reatribuído",
  assumido: "Entregador reatribuído",
  reatribuido_em_rota: "Entregador reatribuído em rota",
  nova_saida_mesmo_entregador: "Nova saída confirmada",
  desatribuido: "Pacote desatribuído",
  removido_sem_inicio: "Removido antes de iniciar rota",
  leitura_removida: "Removeu leitura",
  endereco_atualizado: "Endereço atualizado",
  rota_criada: "Inserido na rota",
  rota_recalculada: "Rota recalculada",
  encerrado_sistema: "Encerrado pelo sistema",
  rota_cancelada: "Rota cancelada",
};

const GREEN_KEYS = new Set<EventoHistoricoKey>([
  "entregue",
  "entregue_lote",
  "coleta",
  "criado_coleta",
  "entrada_base",
  "saida_conferida",
  "saida_reconferida",
]);

const BLUE_KEYS = new Set<EventoHistoricoKey>([
  "scan",
  "lido",
  "leitura",
  "em_rota",
  "lancar_avulso",
  "nova_saida_mesmo_entregador",
]);

const ORANGE_KEYS = new Set<EventoHistoricoKey>(["nova_tentativa", "liberacao_ausencias"]);

const RED_KEYS = new Set<EventoHistoricoKey>([
  "ausente",
  "ausente_lote",
  "cancelado",
  "devolucao",
  "leitura_removida",
  "desatribuido",
  "removido_sem_inicio",
]);

export function normalizeEventoKey(evento?: string | null): EventoHistoricoKey {
  const raw = String(evento ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
  if (!raw) return "unknown";
  if (raw in LABELS) return raw as EventoHistoricoKey;
  // Contém "leitura" — não pode virar "lido"/Pedido adicionado.
  if (raw.includes("leitura_remov")) return "leitura_removida";
  if (raw.includes("encerrado")) return "encerrado_sistema";
  if (raw.includes("entregue")) return "entregue";
  if (raw.includes("ausente")) return "ausente";
  if (raw.includes("devoluc")) return "devolucao";
  if (raw.includes("cancel")) return "cancelado";
  if (raw.includes("endereco")) return "endereco_atualizado";
  if (raw.includes("recalcul")) return "rota_recalculada";
  if (raw.includes("rota_criada") || raw === "rota_criada") return "rota_criada";
  if (raw === "rota_cancelada" || raw.includes("rota_cancel")) return "rota_cancelada";
  if (raw.includes("rota") || raw === "saiu") return raw === "saiu" ? "saiu" : "em_rota";
  if (raw.includes("scan") || raw.includes("escane")) return "scan";
  if (raw.includes("lido") || raw.includes("leitura")) return "lido";
  if (raw.includes("coleta")) return "coleta";
  if (raw.includes("entrada")) return "entrada_base";
  if (raw.includes("reconferid")) return "saida_reconferida";
  if (raw.includes("conferid")) return "saida_conferida";
  if (raw.includes("reatrib")) return "reatribuido";
  return "unknown";
}

export function labelEventoHistorico(evento?: string | null, acaoLabel?: string | null): string {
  const key = normalizeEventoKey(evento);
  const fallback = String(acaoLabel ?? "").trim();
  if ((key === "leitura_removida" || key === "devolucao") && fallback) return fallback;
  const mapped = LABELS[key];
  if (mapped) return mapped;
  if (fallback) return fallback;
  const raw = String(evento ?? "").trim();
  if (!raw) return "Movimentação registrada";
  return raw.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function coresEventoHistorico(evento?: string | null): {
  dot: string;
  text: string;
  tier: "green" | "blue" | "orange" | "red" | "gray";
} {
  const key = normalizeEventoKey(evento);
  if (GREEN_KEYS.has(key)) {
    return { dot: "#198754", text: "#198754", tier: "green" };
  }
  if (BLUE_KEYS.has(key)) {
    return { dot: "#0d6efd", text: "#0d6efd", tier: "blue" };
  }
  if (ORANGE_KEYS.has(key)) {
    return { dot: "#fd7e14", text: "#c45a00", tier: "orange" };
  }
  if (RED_KEYS.has(key)) {
    return { dot: "#dc3545", text: "#dc3545", tier: "red" };
  }
  if (key === "reatribuido" || key === "reatribuicao" || key === "assumir" || key === "reatribuido_em_rota") {
    return { dot: "#6f42c1", text: "#6f42c1", tier: "blue" };
  }
  return { dot: "#6c757d", text: "#495057", tier: "gray" };
}

export function iconEventoHistorico(evento?: string | null): keyof typeof Ionicons.glyphMap {
  const key = normalizeEventoKey(evento);
  switch (key) {
    case "entregue":
    case "entregue_lote":
      return "checkmark-done";
    case "ausente":
    case "ausente_lote":
      return "person-remove-outline";
    case "cancelado":
      return "close-circle";
    case "devolucao":
      return "return-down-back-outline";
    case "em_rota":
      return "bicycle";
    case "nova_tentativa":
      return "refresh";
    case "coleta":
    case "criado_coleta":
      return "cube-outline";
    case "entrada_base":
      return "enter-outline";
    case "saida_conferida":
    case "saida_reconferida":
      return "checkmark-done-outline";
    case "scan":
      return "scan-outline";
    case "lido":
    case "leitura":
      return "document-text-outline";
    case "reatribuido":
    case "reatribuicao":
    case "assumir":
    case "reatribuido_em_rota":
      return "swap-horizontal";
    case "lancar_avulso":
      return "layers-outline";
    case "nova_saida_mesmo_entregador":
      return "repeat-outline";
    case "leitura_removida":
    case "desatribuido":
    case "removido_sem_inicio":
      return "trash-outline";
    default:
      return "ellipse";
  }
}

export function formatEventoTimestamp(iso?: string | null): string {
  if (iso == null || String(iso).trim() === "") return "—";
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return "—";
  const data = new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
  const hora = new Intl.DateTimeFormat("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
  return `${data} às ${hora}`;
}

export function isEventoEntrega(evento?: string | null): boolean {
  const key = normalizeEventoKey(evento);
  return key === "entregue" || key === "entregue_lote";
}

export function isEventoAusencia(evento?: string | null): boolean {
  const key = normalizeEventoKey(evento);
  return key === "ausente" || key === "ausente_lote";
}

export function isEventoCancelamento(evento?: string | null): boolean {
  return normalizeEventoKey(evento) === "cancelado";
}

export function isEventoDevolucao(evento?: string | null): boolean {
  return normalizeEventoKey(evento) === "devolucao";
}

export function statusAntesDoCancelamento(
  historico: Array<{
    evento?: string | null;
    status_anterior?: string | null;
    status_novo?: string | null;
  }>
): string | null {
  for (let i = historico.length - 1; i >= 0; i -= 1) {
    const item = historico[i];
    const evento = String(item.evento || "").trim().toLowerCase();
    const statusNovo = String(item.status_novo || "").toLowerCase();
    if (evento !== "cancelado" && !statusNovo.includes("cancelad")) continue;
    const anterior = String(item.status_anterior || "").trim();
    if (anterior && !anterior.toLowerCase().includes("cancelad")) return anterior;
  }
  return null;
}

export function findLastHistoricoIndexByKeys(
  historico: { evento?: string | null }[],
  matcher: (evento?: string | null) => boolean
): number {
  let last = -1;
  historico.forEach((item, index) => {
    if (matcher(item.evento)) last = index;
  });
  return last;
}

export function isEventoComprovanteCandidavel(evento?: string | null): boolean {
  return isEventoEntrega(evento) || isEventoAusencia(evento) || isEventoDevolucao(evento);
}

export type FotoEvidenciaItem = {
  key?: string | null;
  evento?: string | null;
  tentativa?: number | null;
};

export type EvidenciaUltimoEvento = {
  /** Último entrega/ausência/devolução no histórico (com ou sem foto). */
  candidavelHistoricoIndex: number;
  /** Índice do histórico onde as thumbs devem aparecer (−1 se sem foto). */
  evidenciaHistoricoIndex: number;
  /** Índice global no array de fotos para export JPEG. */
  exportIndex: number;
  /** Índices watermark do mesmo evento/tentativa. */
  globalIndexes: number[];
  kind: "entrega" | "ausencia" | "devolucao" | null;
};

function kindFromEvento(evento?: string | null): EvidenciaUltimoEvento["kind"] {
  if (isEventoDevolucao(evento)) return "devolucao";
  if (isEventoEntrega(evento)) return "entrega";
  if (isEventoAusencia(evento)) return "ausencia";
  return null;
}

function fotoKind(foto: FotoEvidenciaItem): EvidenciaUltimoEvento["kind"] | "legacy" {
  const raw = String(foto.evento || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
  if (!raw || raw === "legacy") return "legacy";
  if (raw.includes("devoluc") || raw.includes("/devolucao/")) return "devolucao";
  if (raw.includes("entregue") || raw.includes("/entregue/")) return "entrega";
  if (raw.includes("ausente") || raw.includes("/ausente/")) return "ausencia";
  if (isEventoDevolucao(raw)) return "devolucao";
  if (isEventoEntrega(raw)) return "entrega";
  if (isEventoAusencia(raw)) return "ausencia";
  return "legacy";
}

function indexesForKind(
  fotos: FotoEvidenciaItem[],
  kind: EvidenciaUltimoEvento["kind"],
  tentativa?: number | null
): number[] {
  if (!kind) return [];
  const matched: number[] = [];
  fotos.forEach((foto, index) => {
    const fk = fotoKind(foto);
    if (fk !== kind && fk !== "legacy") return;
    if (fk === "legacy") return;
    if (
      kind === "ausencia" &&
      tentativa != null &&
      Number(tentativa) > 0 &&
      foto.tentativa != null &&
      Number(foto.tentativa) > 0 &&
      Number(foto.tentativa) !== Number(tentativa)
    ) {
      return;
    }
    matched.push(index);
  });
  return matched;
}

function indexesLegacy(fotos: FotoEvidenciaItem[]): number[] {
  const out: number[] = [];
  fotos.forEach((foto, index) => {
    if (fotoKind(foto) === "legacy" && String(foto.key || "").trim()) out.push(index);
  });
  return out;
}

/**
 * Resolve o último evento candidável e, se houver, as fotos do último evento com evidência.
 * Ordem do histórico: do fim para o início (evento final).
 */
export function resolverEvidenciaUltimoEvento(
  historico: Array<{ evento?: string | null; tentativa?: number | null }>,
  fotos: FotoEvidenciaItem[] | null | undefined
): EvidenciaUltimoEvento | null {
  const candidavelHistoricoIndex = findLastHistoricoIndexByKeys(
    historico,
    isEventoComprovanteCandidavel
  );
  if (candidavelHistoricoIndex < 0) return null;

  const candidavelKind = kindFromEvento(historico[candidavelHistoricoIndex]?.evento);
  const lista = Array.isArray(fotos) ? fotos : [];

  for (let i = historico.length - 1; i >= 0; i -= 1) {
    const kind = kindFromEvento(historico[i]?.evento);
    if (!kind) continue;
    const tentativa =
      kind === "ausencia"
        ? Number((historico[i] as { tentativa?: number | null })?.tentativa) || null
        : null;
    let globalIndexes = indexesForKind(lista, kind, tentativa);
    if (globalIndexes.length === 0 && i === candidavelHistoricoIndex) {
      globalIndexes = indexesLegacy(lista);
    }
    if (globalIndexes.length === 0) continue;
    const exportIndex = Math.min(...globalIndexes);
    return {
      candidavelHistoricoIndex,
      evidenciaHistoricoIndex: i,
      exportIndex,
      globalIndexes: globalIndexes.slice().sort((a, b) => a - b),
      kind,
    };
  }

  return {
    candidavelHistoricoIndex,
    evidenciaHistoricoIndex: -1,
    exportIndex: 0,
    globalIndexes: [],
    kind: candidavelKind,
  };
}

export function buildShareDetalhePacoteMessage(opts: {
  codigo?: string | null;
  status?: string | null;
  servico?: string | null;
  entregador?: string | null;
  historico: Array<{
    evento?: string | null;
    acao_label?: string | null;
    timestamp?: string | null;
    recebido_por?: string | null;
    observacao_ocorrencia?: string | null;
    usuario_nome?: string | null;
  }>;
  candidavelHistoricoIndex: number;
  nomeRecebedor?: string | null;
}): string {
  const codigo = String(opts.codigo || "").trim() || "—";
  const status = String(opts.status || "").trim();
  const servico = String(opts.servico || "").trim();
  const entregador = String(opts.entregador || "").trim();
  const item =
    opts.candidavelHistoricoIndex >= 0
      ? opts.historico[opts.candidavelHistoricoIndex]
      : null;
  const eventoLabel = item
    ? labelEventoHistorico(item.evento, item.acao_label)
    : status
      ? `Comprovante — ${status}`
      : "Comprovante";
  const quando = item ? formatEventoTimestamp(item.timestamp) : "";
  const recebidoPor =
    String(item?.recebido_por || "").trim() ||
    String(opts.nomeRecebedor || "").trim();
  const obs = String(item?.observacao_ocorrencia || "").trim();
  const porQuem = String(item?.usuario_nome || "").trim();

  const lines = [
    status ? `Comprovante — ${status}` : "Comprovante",
    `Código: ${codigo}`,
    servico ? `Serviço: ${servico}` : null,
    eventoLabel ? `Evento: ${eventoLabel}` : null,
    quando && quando !== "—" ? `Data/hora: ${quando}` : null,
    recebidoPor ? `Recebido por: ${recebidoPor}` : null,
    entregador ? `Motoboy: ${entregador}` : null,
    porQuem ? `Registrado por: ${porQuem}` : null,
    obs ? `Observação: ${obs}` : null,
  ].filter(Boolean) as string[];
  return lines.join("\n");
}
