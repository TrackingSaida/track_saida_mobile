import { apiClient } from "../../services/apiClient";

export type AvisoKind =
  | "aviso_base"
  | "aviso_urgente"
  | "transferencia_aceita"
  | "transferencia_recusada"
  | "transferencia_cancelada"
  | "rota_pedido_entrou"
  | "rota_pedido_saiu"
  | "pacotes_atribuidos"
  | "pacote_removido_carga"
  | string;

export type AvisoItem = {
  id: number;
  titulo: string;
  mensagem: string;
  prioridade: string;
  criado_em?: string | null;
  lido: boolean;
  lido_em?: string | null;
  kind?: AvisoKind;
  source?: "inbox" | "aviso" | string;
  codigo?: string | null;
  id_saida?: number | null;
  peer_nome?: string | null;
  ref_tipo?: string | null;
  ref_id?: number | null;
};

export type AvisoAdminOut = {
  id: number;
  sub_base: string;
  titulo: string;
  mensagem: string;
  prioridade: string;
  criado_em?: string | null;
  destinatarios_count: number;
};

export function avisoItemKey(item: Pick<AvisoItem, "id" | "source">): string {
  return `${item.source || "aviso"}:${item.id}`;
}

export function kindLabel(kind?: string | null): string {
  switch (kind) {
    case "aviso_urgente":
    case "aviso_base":
      return "Comunicado";
    case "transferencia_aceita":
    case "transferencia_recusada":
    case "transferencia_cancelada":
      return "Transferência";
    case "rota_pedido_entrou":
    case "rota_pedido_saiu":
      return "Carga";
    case "pacotes_atribuidos":
    case "pacote_removido_carga":
      return "Pacote";
    default:
      return "Aviso";
  }
}

export function isComunicadoKind(kind?: string | null): boolean {
  return kind === "aviso_base" || kind === "aviso_urgente" || !kind;
}

export async function listAvisos(): Promise<AvisoItem[]> {
  const { data } = await apiClient.get<AvisoItem[]>("/mobile/avisos");
  return data || [];
}

export async function getAvisosUnreadCount(): Promise<number> {
  const { data } = await apiClient.get<{ unread_count: number }>("/mobile/avisos/unread-count");
  return Number(data?.unread_count || 0);
}

export async function listUrgentesPendentes(): Promise<AvisoItem[]> {
  const { data } = await apiClient.get<AvisoItem[]>("/mobile/avisos/urgentes-pendentes");
  return data || [];
}

export async function getAviso(id: number): Promise<AvisoItem> {
  const { data } = await apiClient.get<AvisoItem>(`/mobile/avisos/${id}`);
  return data;
}

export async function marcarAvisoLido(id: number): Promise<void> {
  await apiClient.post(`/mobile/avisos/${id}/lido`);
}

export async function marcarInboxLido(id: number): Promise<void> {
  await apiClient.post(`/mobile/avisos/inbox/${id}/lido`);
}

export async function marcarItemLido(item: AvisoItem): Promise<void> {
  if ((item.source || "aviso") === "inbox") {
    await marcarInboxLido(item.id);
    return;
  }
  await marcarAvisoLido(item.id);
}

export async function marcarTodosLidos(): Promise<{ ok: boolean; marked: number }> {
  const { data } = await apiClient.post<{ ok: boolean; marked: number }>(
    "/mobile/avisos/marcar-todos-lidos"
  );
  return { ok: Boolean(data?.ok), marked: Number(data?.marked || 0) };
}

export async function limparAvisos(): Promise<{ ok: boolean; removed: number }> {
  const { data } = await apiClient.post<{ ok: boolean; removed: number }>("/mobile/avisos/limpar");
  return { ok: Boolean(data?.ok), removed: Number(data?.removed || 0) };
}

export async function criarAviso(payload: {
  titulo: string;
  mensagem: string;
  prioridade: "normal" | "urgente";
  motoboy_ids?: number[];
  todos_ativos?: boolean;
}): Promise<AvisoAdminOut> {
  const { data } = await apiClient.post<AvisoAdminOut>("/avisos", payload);
  return data;
}

export async function listAvisosAdmin(): Promise<AvisoAdminOut[]> {
  const { data } = await apiClient.get<AvisoAdminOut[]>("/avisos");
  return data || [];
}
