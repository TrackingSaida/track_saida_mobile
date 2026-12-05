import type { AcompanhamentoItem } from "../acompanhamentoApi";

export const INACTIVE_MINUTES = 120;
export const SLA_CRITICAL = 20;
export const SLA_LOW = 10;
export const CARGA_ALTA_EM_ROTA = 50;

export type QuickFilterKey =
  | "todos"
  | "criticos"
  | "sem_entrega"
  | "finalizados"
  | "em_andamento"
  | "com_ocorrencia"
  | "sem_rota"
  | "carga_alta"
  | "sla_baixo"
  | "inativo";

export type MotoboyStatusKey =
  | "sem_entrega"
  | "finalizado"
  | "com_ocorrencia"
  | "quase_concluido"
  | "em_andamento"
  | "critico";

export type RotaStatusKey = "ativa" | "preparando" | "finalizada" | "cancelada" | "sem_rota";

export type PrazoFilterKey = "" | "d0" | "d1";

export type SortKey = "alerta" | "volume" | "sucesso";

export type StatusTier = "success" | "warning" | "orange" | "danger" | "neutral" | "info";

export type MotivoCobranca = {
  key: string;
  filter: QuickFilterKey | "inativo" | "carga_alta";
  phrase: string;
};

export type CompositionParts = {
  pedidos: number;
  entregues: number;
  ocorrencias: number;
  emAberto: number;
  pctEntregue: number;
  pctOcorrencia: number;
  pctEmAberto: number;
};

export type TriagemCounts = {
  sem_entrega: number;
  sem_rota: number;
  com_ocorrencia: number;
  carga_alta: number;
};

export function slaTier(pct: number | null | undefined): StatusTier {
  if (pct == null || Number.isNaN(Number(pct))) return "neutral";
  const n = Number(pct);
  if (n >= 80) return "success";
  if (n >= 50) return "warning";
  if (n >= 20) return "orange";
  return "danger";
}

export function fmtSLA(val: number | null | undefined): string {
  if (val == null || val === undefined) return "—";
  return `${Number(val).toFixed(1)}%`;
}

export function minutesSince(isoStr: string | null | undefined, now: Date = new Date()): number | null {
  if (!isoStr) return null;
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return null;
    return Math.floor((now.getTime() - d.getTime()) / 60000);
  } catch {
    return null;
  }
}

function formatRelativeMinutes(minutes: number | null): string {
  if (minutes == null || minutes < 0) return "";
  if (minutes < 60) return `há ${minutes}min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (m === 0) return `há ${h}h`;
  return `há ${h}h${String(m).padStart(2, "0")}`;
}

export function fmtUltimaEntrega(
  isoStr: string | null | undefined,
  now: Date = new Date()
): { text: string; tier: StatusTier } {
  if (!isoStr) {
    return { text: "Não disponível", tier: "neutral" };
  }
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) {
      return { text: "Não disponível", tier: "neutral" };
    }
    const time = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    const mins = minutesSince(isoStr, now);
    if (mins == null) return { text: `Última entrega: ${time}`, tier: "warning" };
    if (mins < 30) return { text: `Última entrega: ${time}`, tier: "success" };
    if (mins < INACTIVE_MINUTES) {
      return { text: `Última entrega: ${time} · ${formatRelativeMinutes(mins)}`, tier: "warning" };
    }
    return { text: `Última entrega: ${time} · ${formatRelativeMinutes(mins)}`, tier: "danger" };
  } catch {
    return { text: "Não disponível", tier: "neutral" };
  }
}

export function compositionParts(row: Pick<AcompanhamentoItem, "pedidos" | "entregues" | "ausente_ou_ocorrencias">): CompositionParts {
  const pedidos = Number(row?.pedidos) || 0;
  const entregues = Number(row?.entregues) || 0;
  const ocorrencias = Number(row?.ausente_ou_ocorrencias) || 0;
  const emAberto = Math.max(0, pedidos - entregues - ocorrencias);
  const pct = (n: number) => (pedidos > 0 ? Math.round((100 * n) / pedidos) : 0);
  return {
    pedidos,
    entregues,
    ocorrencias,
    emAberto,
    pctEntregue: pct(entregues),
    pctOcorrencia: pct(ocorrencias),
    pctEmAberto: pct(emAberto),
  };
}

export function isFinalizadoCompleto(row: AcompanhamentoItem): boolean {
  const c = compositionParts(row);
  return c.pedidos > 0 && c.entregues === c.pedidos && c.ocorrencias === 0 && c.emAberto === 0;
}

export function rotaStatusKey(row: Pick<AcompanhamentoItem, "rota_status" | "rota">): RotaStatusKey {
  const raw = row?.rota_status || row?.rota;
  if (!raw || raw === "—") return "sem_rota";
  const s = String(raw).trim().toLowerCase();
  if (s === "ativa" || s === "em rota no rotevo") return "ativa";
  if (s === "preparando" || s === "rota preparada") return "preparando";
  if (s === "finalizada" || s === "rota finalizada") return "finalizada";
  if (s === "cancelada") return "cancelada";
  if (
    s === "sem_rota" ||
    s === "sem rota" ||
    s === "sem rota ativa" ||
    s.includes("não preparou") ||
    s.includes("nao preparou")
  ) {
    return "sem_rota";
  }
  return "sem_rota";
}

export function rotaStatusLabel(key: RotaStatusKey): string {
  switch (key) {
    case "ativa":
      return "Em rota no Rotevo";
    case "preparando":
      return "Rota preparada";
    case "finalizada":
      return "Rota finalizada";
    case "cancelada":
      return "Rota cancelada";
    default:
      return "Não preparou rota no Rotevo";
  }
}

export function isInactive(row: AcompanhamentoItem, now: Date = new Date()): boolean {
  if (!row || (row.pedidos ?? 0) === 0) return false;
  if ((row.entregues ?? 0) === 0) return true;
  const mins = minutesSince(row.ultima_entrega, now);
  if (mins == null) return true;
  return mins > INACTIVE_MINUTES;
}

export function motivoCobranca(row: AcompanhamentoItem, now: Date = new Date()): MotivoCobranca | null {
  if (!row || !(row.pedidos > 0)) return null;
  if (isFinalizadoCompleto(row)) return null;
  const c = compositionParts(row);
  const emRota = row.em_rota || 0;
  const rotaKey = rotaStatusKey(row);

  if (c.entregues === 0 && c.emAberto > 0) {
    return {
      key: "sem_entrega",
      filter: "sem_entrega",
      phrase: `Saiu com ${c.pedidos} pedido${c.pedidos === 1 ? "" : "s"} e não entregou nenhum`,
    };
  }
  if (c.emAberto === 0 && c.ocorrencias > 0) {
    return {
      key: "com_ocorrencia",
      filter: "com_ocorrencia",
      phrase: `${c.ocorrencias} ocorrência${c.ocorrencias === 1 ? "" : "s"} em ${c.pedidos} saídas`,
    };
  }
  if (rotaKey === "sem_rota") {
    return {
      key: "sem_rota",
      filter: "sem_rota",
      phrase: `Não preparou rota e tem ${c.pedidos} pedido${c.pedidos === 1 ? "" : "s"}`,
    };
  }
  if (emRota > 0 && isInactive(row, now)) {
    return {
      key: "parado",
      filter: "inativo",
      phrase: `${emRota} ainda na rua e a última entrega parou`,
    };
  }
  if (emRota >= CARGA_ALTA_EM_ROTA) {
    return {
      key: "carga_alta",
      filter: "carga_alta",
      phrase: `${emRota} pacotes em rota — carga elevada`,
    };
  }
  return null;
}

export function isCritico(row: AcompanhamentoItem, now: Date = new Date()): boolean {
  if (!row) return false;
  if (motivoCobranca(row, now)) return true;
  if ((row.entregues || 0) === 0) return true;
  const sla = row.sla != null ? Number(row.sla) : null;
  if (sla != null && sla < SLA_CRITICAL) return true;
  return isInactive(row, now);
}

export function deriveStatus(
  row: AcompanhamentoItem,
  now: Date = new Date()
): { key: MotoboyStatusKey; label: string; motivo: MotivoCobranca | null } {
  const c = compositionParts(row);
  const motivo = motivoCobranca(row, now);

  if (isFinalizadoCompleto(row)) {
    return { key: "finalizado", label: "Finalizado", motivo: null };
  }
  if (c.emAberto === 0 && c.ocorrencias > 0) {
    return { key: "com_ocorrencia", label: "Encerrado com ocorrência", motivo };
  }
  if (c.entregues === 0 && c.emAberto > 0) {
    return { key: "sem_entrega", label: "Sem entrega", motivo };
  }
  if (c.emAberto > 0 && c.entregues > 0 && c.pctEntregue >= 80) {
    return { key: "quase_concluido", label: "Quase concluído", motivo };
  }
  return { key: "em_andamento", label: "Em andamento", motivo };
}

export function matchesQuickFilter(
  row: AcompanhamentoItem,
  filter: QuickFilterKey,
  now: Date = new Date()
): boolean {
  if (!filter || filter === "todos") return true;
  const entregues = row.entregues || 0;
  const emRota = row.em_rota || 0;
  const ocorrencias = row.ausente_ou_ocorrencias || 0;
  const c = compositionParts(row);
  const motivo = motivoCobranca(row, now);

  switch (filter) {
    case "criticos":
      return Boolean(motivo) || isCritico(row, now);
    case "sem_entrega":
      return entregues === 0 && c.emAberto > 0;
    case "finalizados":
      return isFinalizadoCompleto(row);
    case "em_andamento":
      return c.emAberto > 0 && entregues > 0;
    case "com_ocorrencia":
      return c.emAberto === 0 && ocorrencias > 0;
    case "sem_rota":
      return rotaStatusKey(row) === "sem_rota" && (row.pedidos || 0) > 0;
    case "carga_alta":
      return emRota >= CARGA_ALTA_EM_ROTA;
    case "sla_baixo":
      return row.sla != null && Number(row.sla) < SLA_LOW && (row.pedidos || 0) > 0;
    case "inativo":
      return isInactive(row, now) && (row.pedidos || 0) > 0;
    default:
      return true;
  }
}

export function applyQuickFilter(
  items: AcompanhamentoItem[],
  filter: QuickFilterKey,
  now: Date = new Date()
): AcompanhamentoItem[] {
  return items.filter((row) => matchesQuickFilter(row, filter, now));
}

export function matchesPrazoFilter(row: AcompanhamentoItem, prazoFilter: PrazoFilterKey): boolean {
  if (!prazoFilter) return true;
  if (prazoFilter === "d0") return (row.entregues_d0 || 0) > 0;
  if (prazoFilter === "d1") {
    if ((row.entregues_d1 || 0) > 0) return true;
    const c = compositionParts(row);
    return row.estado_d1 === "em_aberto" && c.emAberto > 0;
  }
  return true;
}

export function deriveRegiaoStatus(row: AcompanhamentoItem): { key: MotoboyStatusKey; label: string } {
  if (!(row.pedidos > 0)) return { key: "em_andamento", label: "Sem dados" };
  if ((row.entregues || 0) === 0) return { key: "sem_entrega", label: "Sem entregas registradas" };
  return { key: "finalizado", label: "Com entregas" };
}

/** Filtros rápidos: visão região trata "críticos" como pedidos>0 e zero entregas (web). */
export function applyQuickFilterForAgrupar(
  items: AcompanhamentoItem[],
  filter: QuickFilterKey,
  agrupar: "motoboy" | "regiao",
  now: Date = new Date()
): AcompanhamentoItem[] {
  if (agrupar === "regiao" && filter === "criticos") {
    return items.filter((r) => (r.pedidos || 0) > 0 && (r.entregues || 0) === 0);
  }
  if (agrupar === "regiao" && filter === "sem_entrega") {
    return items.filter((r) => (r.pedidos || 0) > 0 && (r.entregues || 0) === 0);
  }
  if (agrupar === "regiao" && (filter === "sem_rota" || filter === "carga_alta")) {
    // Sem sentido na visão regional (sem rota_status/carga por motoboy).
    return items;
  }
  return applyQuickFilter(items, filter, now);
}

export function sortAcompanhamentoItems(
  items: AcompanhamentoItem[],
  sort: SortKey,
  now: Date = new Date()
): AcompanhamentoItem[] {
  const copy = items.slice();
  if (sort === "volume") {
    return copy.sort((a, b) => (b.pedidos || 0) - (a.pedidos || 0));
  }
  if (sort === "sucesso") {
    return copy.sort((a, b) => (Number(b.sla) || 0) - (Number(a.sla) || 0));
  }
  // alerta — score alinhado à web
  const score = (r: AcompanhamentoItem) => {
    let s = 0;
    if ((r.entregues || 0) === 0 && (r.pedidos || 0) > 0) s += 100;
    if ((r.em_rota || 0) >= CARGA_ALTA_EM_ROTA) s += 50;
    if (isCritico(r, now)) s += 20;
    return s + (r.pedidos || 0) * 0.01;
  };
  return copy.sort((a, b) => score(b) - score(a));
}

export function computeTriagemCounts(items: AcompanhamentoItem[], now: Date = new Date()): TriagemCounts {
  return {
    sem_entrega: items.filter((r) => matchesQuickFilter(r, "sem_entrega", now)).length,
    sem_rota: items.filter((r) => matchesQuickFilter(r, "sem_rota", now)).length,
    com_ocorrencia: items.filter((r) => matchesQuickFilter(r, "com_ocorrencia", now)).length,
    carga_alta: items.filter((r) => matchesQuickFilter(r, "carga_alta", now)).length,
  };
}

export function emptyMessageForFilter(filter: QuickFilterKey): string {
  switch (filter) {
    case "criticos":
      return "Nenhum motoboy crítico.";
    case "sem_entrega":
      return "Nenhum motoboy sem entrega.";
    case "finalizados":
      return "Nenhum motoboy finalizado.";
    case "em_andamento":
      return "Nenhum motoboy em andamento.";
    case "com_ocorrencia":
      return "Nenhum encerrado com ocorrência.";
    case "sem_rota":
      return "Nenhum motoboy sem rota no Rotevo.";
    case "carga_alta":
      return "Nenhum motoboy com carga elevada.";
    default:
      return "Sem dados para a data selecionada.";
  }
}

/** Status alinhados aos atalhos da web (Registros) / normalize da Consulta. */
export type ConsultaAcompanhamentoStatus = "entregue" | "saiu" | "ausente";

export type AbrirConsultaAcompanhamentoArgs = {
  data: string;
  status?: ConsultaAcompanhamentoStatus;
  motoboyNome?: string;
};

type NavComParent = {
  getParent?: () => { navigate: (name: string, params?: Record<string, unknown>) => void } | undefined;
};

/** Abre Consulta de códigos na aba Início com filtros do Acompanhamento. */
export function abrirConsultaAcompanhamento(navigation: NavComParent, args: AbrirConsultaAcompanhamentoArgs) {
  const dia = String(args.data || "").trim();
  if (!dia) return;
  const nome = String(args.motoboyNome || "").trim();
  const tabNav = navigation.getParent?.();
  tabNav?.navigate("Inicio", {
    screen: "ConsultaCodigos",
    params: {
      de: dia,
      ate: dia,
      filtroTs: Date.now(),
      ...(args.status ? { status: args.status } : {}),
      ...(nome ? { motoboyNome: nome } : {}),
    },
  });
}

/** Status de atalho dos Indicadores → Consulta. */
export type ConsultaIndicadoresStatus =
  | ConsultaAcompanhamentoStatus
  | "ainda_na_base"
  | "saidas"
  | "cancelado";

export type AbrirConsultaIndicadoresArgs = {
  de: string;
  ate: string;
  status?: ConsultaIndicadoresStatus;
  /** Rótulo de UI: Shopee | Mercado Livre | Avulso */
  servico?: string;
};

/** Abre Consulta a partir dos Indicadores (período + status + serviço). */
export function abrirConsultaIndicadores(navigation: NavComParent, args: AbrirConsultaIndicadoresArgs) {
  const de = String(args.de || "").trim();
  const ate = String(args.ate || "").trim();
  if (!de || !ate) return;
  const servico = String(args.servico || "").trim();
  const tabNav = navigation.getParent?.();
  tabNav?.navigate("Inicio", {
    screen: "ConsultaCodigos",
    params: {
      de,
      ate,
      filtroTs: Date.now(),
      ...(args.status ? { status: args.status } : {}),
      ...(servico ? { servico } : {}),
    },
  });
}
