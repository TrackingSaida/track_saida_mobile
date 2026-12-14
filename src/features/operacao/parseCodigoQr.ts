/**
 * Normalização de payload de QR/código alinhada a `codigo_normalizer.normalize_codigo`.
 * Só Shopee, Mercado Livre/Flex, AVULSO-*, RTE e telefone BR entram na fila.
 * LM, MGL, TBA e o restante são rejeitados no aparelho, mesmo offline.
 */

export type ParseCodigoQrResult = {
  codigo: string;
  qr_payload_raw?: string;
  /** "estruturado" = reconhecemos um padrão de marketplace; "fallback" = usamos o texto bruto. */
  fonte: "estruturado" | "fallback";
};

function toAsciiDigits(s: string): string {
  if (!s) return "";
  const sup: Record<string, string> = {
    "⁰": "0",
    "¹": "1",
    "²": "2",
    "³": "3",
    "⁴": "4",
    "⁵": "5",
    "⁶": "6",
    "⁷": "7",
    "⁸": "8",
    "⁹": "9",
  };
  let out = String(s).replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (d) => sup[d] ?? d);
  out = out.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xff10 + 0x30));
  return out;
}

function isCodigoShopee(codigo: string): boolean {
  if (!codigo || typeof codigo !== "string") return false;
  const c = String(codigo).toUpperCase().trim();
  return /^BR(\d{13}|\d{12}[A-Z])$/.test(c);
}

/** Prefixos que o servidor não trata como Shopee/Flex. Não dobrar os dígitos em BR. */
const PREFIXO_REJEITADO = /^(LM|MGL|TBA|TBC|TBM)/;

const DDD_VALIDOS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43,
  44, 45, 46, 47, 48, 49, 51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77,
  79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

type CodigoReconhecido = {
  codigo: string;
  servico: "Shopee" | "Mercado Livre" | "Avulso";
  qr_payload_raw?: string;
};

function normalizeShopeeCodigo(raw: string, allDigits: string): string | null {
  const text = toAsciiDigits(raw).toUpperCase().trim();
  if (isCodigoShopee(text)) return text;
  // Aceita BR embutido. Não inventa BR a partir de LM/LOG sem o prefixo.
  const sh = text.match(/(BR(?:\d{13}|\d{12}[A-Z]))/i);
  if (sh) return sh[1].toUpperCase();
  // Só inventa BR quando o texto inteiro é numérico. Não raspar LM/LOG/Magalu.
  if (/^\d+$/.test(text)) {
    const digits = String(allDigits || text).replace(/\D+/g, "");
    if ((digits.length === 12 || digits.length === 13) && /^\d+$/.test(digits)) {
      const candidate = `BR${digits}`;
      if (isCodigoShopee(candidate)) return candidate;
    }
  }
  if (/^\d{12}[A-Z]$/.test(text)) {
    const candidate = `BR${text}`;
    if (isCodigoShopee(candidate)) return candidate;
  }
  return null;
}

function telefoneBrasil(allDigits: string): string | null {
  let digits = String(allDigits || "").replace(/\D+/g, "");
  if (!digits) return null;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) {
    digits = digits.slice(2);
  }
  if (digits.length !== 10 && digits.length !== 11) return null;
  const ddd = Number(digits.slice(0, 2));
  if (!DDD_VALIDOS.has(ddd)) return null;
  if (digits.length === 11) {
    if (digits[2] !== "9") return null;
  } else if (digits[2] === "9") {
    return null;
  }
  return digits;
}

/** Classifica um código já isolado (sem JSON). LM/MGL/TBA não viram Shopee. */
function recognizeText(text: string, allDigits?: string): CodigoReconhecido | null {
  const raw = toAsciiDigits(text).toUpperCase().trim();
  if (!raw) return null;
  if (PREFIXO_REJEITADO.test(raw)) return null;
  const digits = allDigits ?? raw.replace(/\D+/g, "");
  const shopee = normalizeShopeeCodigo(raw, digits);
  if (shopee) return { codigo: shopee, servico: "Shopee" };
  // ML e telefone: só texto sem letras (não raspar LOG/ABC).
  const semLetras = !/[A-Z]/.test(raw);
  if (semLetras) {
    const ml = digits.match(/4[5-9]\d{9,}/);
    if (ml) return { codigo: ml[0].slice(0, 11), servico: "Mercado Livre" };
  }
  if (/^AVULSO(-[A-Z0-9-]+)?$/.test(raw)) return { codigo: raw, servico: "Avulso" };
  if (/^RTE[0-9]{11,}$/.test(raw)) return { codigo: raw, servico: "Avulso" };
  if (semLetras) {
    const phone = telefoneBrasil(digits);
    if (phone) return { codigo: phone, servico: "Avulso" };
  }
  return null;
}

function recognizeOperacaoCodigo(rawInputStr: string): CodigoReconhecido | null {
  const trimmed = String(rawInputStr || "").trim();
  if (!trimmed) return null;
  if (/^(https?|exp|expo|data):/i.test(trimmed)) return null;

  try {
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      const obj = JSON.parse(trimmed) as {
        id?: string | number;
        sender_id?: unknown;
        SENDER_ID?: unknown;
        hash_code?: unknown;
        HASH_CODE?: unknown;
        external_order_id?: string;
        EXTERNAL_ORDER_ID?: string;
      };
      const idVal = obj.id;
      const idStr =
        typeof idVal === "string" || typeof idVal === "number" ? String(idVal).trim() : "";
      const hasMarkers =
        obj.sender_id != null ||
        obj.SENDER_ID != null ||
        obj.hash_code != null ||
        obj.HASH_CODE != null;
      if (idStr && hasMarkers) {
        const mlId = idStr.replace(/\D+/g, "").match(/4[5-9]\d{9,}/);
        return {
          codigo: mlId ? mlId[0].slice(0, 11) : idStr,
          servico: "Mercado Livre",
          qr_payload_raw: trimmed,
        };
      }
      const eoid = obj.external_order_id || obj.EXTERNAL_ORDER_ID;
      if (typeof eoid === "string" && eoid.trim()) return recognizeText(eoid);
    }
  } catch {
    /* ignore */
  }

  const raw = toAsciiDigits(trimmed).toUpperCase().trim();
  const allDigits = raw.replace(/\D+/g, "");

  const extMatch = raw.match(/external_order_id["']?\s*[:=]\s*["']?([\w-]+)/i);
  if (extMatch) return recognizeText(extMatch[1]);

  // Grouper Magalu: só passa se os dígitos já forem Mercado Livre. Não vira telefone.
  const grouper = raw.match(/EXTERNAL_GROUPER_CODE\^Ç\^(\d+)\^/);
  if (grouper) {
    const ml = grouper[1].match(/4[5-9]\d{9,}/);
    if (!ml) return null;
    return { codigo: ml[0].slice(0, 11), servico: "Mercado Livre", qr_payload_raw: trimmed };
  }

  if (/^\d{44}$/.test(allDigits)) return null;

  const known = recognizeText(raw, allDigits);
  if (known?.servico === "Mercado Livre") {
    return { ...known, qr_payload_raw: trimmed };
  }
  return known;
}

/** Igual ao painel web (`classifyCodigo`): só aceita padrões de envio conhecidos; rejeita fallback e lixo (URLs, NF-e). */
export type ClassifyCodigoOperacaoResult =
  | { ok: true; codigo: string; servico: string; qr_payload_raw?: string }
  | { ok: false; motivo: string };

export function classifyCodigoParaOperacao(rawInput: string): ClassifyCodigoOperacaoResult {
  const rawInputStr = String(rawInput || "").trim();
  if (!rawInputStr) {
    return { ok: false, motivo: "Informe um código." };
  }

  const allDigits = toAsciiDigits(rawInputStr).replace(/\D+/g, "");
  if (/^\d{44}$/.test(allDigits)) {
    return { ok: false, motivo: "NF-e (44 dígitos) — use o código da etiqueta do envio." };
  }

  if (/^(https?|exp|expo|data):/i.test(rawInputStr)) {
    return { ok: false, motivo: "Link ou QR de sistema não é código de envio." };
  }

  const known = recognizeOperacaoCodigo(rawInputStr);
  if (!known?.codigo) {
    return {
      ok: false,
      motivo: "Código não reconhecido. Use etiqueta Shopee, Mercado Livre, envio próprio (RTE) ou avulso válido.",
    };
  }

  return {
    ok: true,
    codigo: known.codigo,
    servico: known.servico,
    ...(known.qr_payload_raw ? { qr_payload_raw: known.qr_payload_raw } : {}),
  };
}

/** Heurística para POST /saidas/ler (campo servico). */
export function inferServicoSaida(codigo: string): string {
  const c = codigo.trim().toUpperCase();
  if (c.startsWith("BR")) return "Shopee";
  if (/^\d{10,}$/.test(codigo.trim())) return "Mercado Livre";
  return "Avulso";
}

/**
 * Extrai o código de rastreio e opcionalmente o payload ML bruto.
 * Se nenhum padrão conhecido for encontrado, devolve `fonte: "fallback"` com o texto trimado.
 */
export function parseCodigoQrRaw(rawInput: string): ParseCodigoQrResult {
  const rawInputStr = String(rawInput || "").trim();
  if (!rawInputStr) return { codigo: "", fonte: "fallback" };

  const known = recognizeOperacaoCodigo(rawInputStr);
  if (!known) return { codigo: rawInputStr, fonte: "fallback" };

  return {
    codigo: known.codigo,
    fonte: "estruturado",
    ...(known.qr_payload_raw ? { qr_payload_raw: known.qr_payload_raw } : {}),
  };
}

/** True quando o payload é JSON completo da etiqueta ML (sender_id / hash_code). */
export function isMlQrCompleto(qrRaw?: string | null): boolean {
  const raw = String(qrRaw || "").trim();
  if (!raw.startsWith("{")) return false;
  return (
    raw.includes("sender_id") ||
    raw.includes("SENDER_ID") ||
    raw.includes("hash_code") ||
    raw.includes("HASH_CODE")
  );
}

export { toAsciiDigits, isCodigoShopee };
