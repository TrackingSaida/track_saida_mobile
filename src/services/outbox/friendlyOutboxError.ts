import { isAxiosError } from "axios";
import { sanitizeTechnicalErrorText } from "../avulsoUploadDiagnostics";
import { formatApiError } from "../../utils/formatApiError";

/**
 * Converte erro técnico da outbox (Axios / string) em texto amigável para o operador.
 */
export function friendlyOutboxErrorText(
  raw: unknown,
  fallback = "Não foi possível enviar. Toque em Tentar de novo."
): string {
  if (raw == null || raw === "") return fallback;

  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed = JSON.parse(trimmed) as { code?: string; message?: string };
        if (parsed?.code === "MAX_FOTOS_EVENTO") {
          return "Limite de 3 fotos atingido. Toque em Tentar de novo.";
        }
        if (typeof parsed?.message === "string" && parsed.message.trim()) {
          return friendlyOutboxErrorText(parsed.message.trim(), fallback);
        }
      } catch {
        /* segue sanitização normal */
      }
    }
    const sanitized = sanitizeTechnicalErrorText(raw);
    if (!sanitized) return fallback;
    if (/MAX_FOTOS_EVENTO/i.test(sanitized)) {
      return "Limite de 3 fotos atingido. Toque em Tentar de novo.";
    }
    if (/CAMPOS_OBRIGATORIOS/i.test(sanitized) || /dados obrigatórios da baixa/i.test(sanitized)) {
      return "Informe os dados obrigatórios da baixa.";
    }
    if (/timeout|etimedout|econnaborted/i.test(sanitized)) {
      return "Tempo esgotado. Verifique a conexão e tente de novo.";
    }
    if (/^5\d\d\b|internal server|bad gateway|service unavailable/i.test(sanitized)) {
      return "Servidor temporariamente indisponível. Tente de novo em instantes.";
    }
    if (/^401\b|^403\b|não autentic|sem permiss/i.test(sanitized)) {
      return "Sessão expirada ou sem permissão. Entre de novo e tente enviar.";
    }
    if (/^409\b|já coletad|já finaliz|conflito/i.test(sanitized)) {
      return sanitized.length > 120 ? `${sanitized.slice(0, 117)}...` : sanitized;
    }
    if (/^network\s*error$/i.test(raw) || sanitized === "Falha de rede") {
      return "Falha de rede. Verifique a conexão e toque em Tentar de novo.";
    }
    return sanitized;
  }

  if (isAxiosError(raw)) {
    if (!raw.response) {
      const code = String(raw.code || "");
      if (/timeout|econnaborted/i.test(code) || /timeout/i.test(raw.message || "")) {
        return "Tempo esgotado. Verifique a conexão e tente de novo.";
      }
      return "Falha de rede. Verifique a conexão e toque em Tentar de novo.";
    }
    const status = raw.response.status;
    if (status >= 500) {
      return "Servidor temporariamente indisponível. Tente de novo em instantes.";
    }
    if (status === 401 || status === 403) {
      return "Sessão expirada ou sem permissão. Entre de novo e tente enviar.";
    }
    const formatted = formatApiError(raw, "");
    return friendlyOutboxErrorText(formatted || raw.message || "", fallback);
  }

  if (raw instanceof Error) {
    return friendlyOutboxErrorText(raw.message, fallback);
  }

  return fallback;
}

/** Texto para item da Fila: motivo amigável + contexto de código/base quando houver. */
export function friendlyOutboxActionError(params: {
  lastError?: string | null;
  codigo?: string | null;
  baseNome?: string | null;
}): string | null {
  const raw = params.lastError?.trim();
  if (!raw) return null;
  const msg = friendlyOutboxErrorText(raw);
  const parts: string[] = [msg];
  if (params.codigo?.trim()) parts.push(`Código ${params.codigo.trim()}`);
  else if (params.baseNome?.trim()) parts.push(params.baseNome.trim());
  return parts.length > 1 ? `${parts[0]} · ${parts.slice(1).join(" · ")}` : parts[0];
}

/** Código estável para props.error_code da telemetria (allowlist). */
export function outboxTelemetryErrorCode(raw: unknown): string {
  if (isAxiosError(raw)) {
    if (!raw.response) {
      const code = String(raw.code || "");
      if (/timeout|econnaborted/i.test(code) || /timeout/i.test(raw.message || "")) {
        return "TIMEOUT";
      }
      return "NETWORK";
    }
    const status = raw.response.status;
    if (status >= 500) return "HTTP_5XX";
    if (status === 401 || status === 403) return "HTTP_AUTH";
    if (status === 409) return "HTTP_409";
    if (status === 404) return "HTTP_404";
    return `HTTP_${status}`;
  }
  const text =
    typeof raw === "string"
      ? raw
      : raw instanceof Error
        ? raw.message
        : String(raw ?? "");
  const trimmed = text.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as { code?: string };
      if (parsed?.code === "MAX_FOTOS_EVENTO") return "MAX_FOTOS_EVENTO";
    } catch {
      /* segue */
    }
  }
  const sanitized = sanitizeTechnicalErrorText(text);
  if (/timeout|etimedout|econnaborted/i.test(sanitized)) return "TIMEOUT";
  if (/^network\s*error$/i.test(text) || sanitized === "Falha de rede") return "NETWORK";
  if (/^5\d\d\b|internal server|bad gateway|service unavailable/i.test(sanitized)) {
    return "HTTP_5XX";
  }
  if (/^401\b|^403\b|não autentic|sem permiss/i.test(sanitized)) return "HTTP_AUTH";
  if (/^409\b|já coletad|já finaliz|conflito/i.test(sanitized)) return "HTTP_409";
  if (/^404\b|not found|não encontr/i.test(sanitized)) return "HTTP_404";
  if (/MAX_FOTOS_EVENTO/i.test(sanitized) || /MAX_FOTOS_EVENTO/i.test(text)) {
    return "MAX_FOTOS_EVENTO";
  }
  return sanitized.replace(/\s+/g, "_").slice(0, 80) || "UNKNOWN";
}
