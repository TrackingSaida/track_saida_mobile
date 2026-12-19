import {
  recusadosFingerprint,
  recusadosNotificacaoPendente,
} from "../pedidosRecusadosNotif";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}

assert(recusadosFingerprint([3, 1, 1, 2]) === "1,2,3", "fingerprint ordena e deduplica");
assert(
  recusadosNotificacaoPendente({ total: 2, ids: [10, 11], dismissedFingerprint: null }),
  "sem dismiss a notificação permanece"
);
assert(
  !recusadosNotificacaoPendente({ total: 2, ids: [10, 11], dismissedFingerprint: "10,11" }),
  "mesma fila dispensada não volta"
);
assert(
  recusadosNotificacaoPendente({ total: 3, ids: [10, 11, 12], dismissedFingerprint: "10,11" }),
  "novo recusado reabre a notificação"
);
assert(
  !recusadosNotificacaoPendente({ total: 0, ids: [], dismissedFingerprint: "10" }),
  "fila vazia não notifica"
);

console.log("pedidosRecusadosNotif ok");
