import assert from "node:assert/strict";
import { test } from "node:test";
import { formatApiError } from "../formatApiError";

test("formatApiError le detail objeto do scan e evita [object Object]", () => {
  const err = {
    isAxiosError: true,
    response: {
      data: {
        detail: {
          code: "MANUAL_CODE_ENTRY_FORBIDDEN",
          message: "Digitar código manualmente não é permitido para este entregador.",
        },
      },
    },
  };
  assert.equal(
    formatApiError(err, "Erro ao processar leitura"),
    "Digitar código manualmente não é permitido para este entregador."
  );
});

test("formatApiError usa fallback quando detail não tem mensagem", () => {
  const err = {
    isAxiosError: true,
    response: {
      data: { detail: { code: "X" } },
    },
  };
  assert.equal(formatApiError(err, "Código não encontrado ou erro ao processar."), "Código não encontrado ou erro ao processar.");
});

test("formatApiError traduz Network Error", () => {
  const err = new Error("Network Error");
  assert.equal(formatApiError(err, "Falha ao confirmar."), "A conexão falhou. Tente novamente.");
});

test("formatApiError traduz timeout genérico", () => {
  const err = new Error("timeout of 45000ms exceeded");
  assert.equal(
    formatApiError(err, "Falha ao confirmar."),
    "A operação demorou demais. Tente novamente."
  );
});

test("formatApiError não mostra HTML do Cloudflare no alerta", () => {
  const err = {
    isAxiosError: true,
    response: {
      status: 403,
      data: `<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title>
<meta http-equiv="content-security-policy" content="script-src challenges.cloudflare.com"></head><body></body></html>`,
    },
    message: "Request failed with status code 403",
  };
  assert.equal(
    formatApiError(err, "Falha ao entrar."),
    "Não foi possível conectar ao servidor. Verifique a internet e tente novamente."
  );
});
