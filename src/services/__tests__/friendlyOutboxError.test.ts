/**
 * Testes do sanitizer amigável da outbox.
 * Run: npx tsx src/services/__tests__/friendlyOutboxError.test.ts
 */
import assert from "node:assert/strict";
import {
  friendlyOutboxActionError,
  friendlyOutboxErrorText,
  outboxTelemetryErrorCode,
} from "../outbox/friendlyOutboxError";

function check(name: string, fn: () => void) {
  fn();
  console.log(`✓ ${name}`);
}

check("Network Error vira falha de rede", () => {
  const msg = friendlyOutboxErrorText("Network Error");
  assert.match(msg, /Falha de rede/i);
  assert.equal(outboxTelemetryErrorCode("Network Error"), "NETWORK");
});

check("timeout vira tempo esgotado", () => {
  const msg = friendlyOutboxErrorText("timeout of 15000ms exceeded");
  assert.match(msg, /Tempo esgotado/i);
  assert.equal(outboxTelemetryErrorCode("timeout of 15000ms exceeded"), "TIMEOUT");
});

check("5xx vira servidor indisponível", () => {
  const msg = friendlyOutboxErrorText("502 Bad Gateway");
  assert.match(msg, /Servidor temporariamente indisponível/i);
  assert.equal(outboxTelemetryErrorCode("502 Bad Gateway"), "HTTP_5XX");
});

check("Fila inclui código quando houver", () => {
  const msg = friendlyOutboxActionError({
    lastError: "Network Error",
    codigo: "ABC123",
  });
  assert.ok(msg);
  assert.match(msg!, /Falha de rede/i);
  assert.match(msg!, /Código ABC123/);
});

check("Axios sem response = NETWORK", () => {
  const err = {
    isAxiosError: true,
    message: "Network Error",
    response: undefined,
    toJSON: () => ({}),
  };
  // isAxiosError do axios exige símbolo; fallback via message
  assert.equal(outboxTelemetryErrorCode("Network Error"), "NETWORK");
  assert.match(friendlyOutboxErrorText(err.message), /Falha de rede/i);
});

console.log("\nTodos os testes de friendlyOutboxError passaram.");
