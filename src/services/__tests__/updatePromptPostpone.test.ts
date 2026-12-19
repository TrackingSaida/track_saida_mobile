/**
 * Testes do aviso de atualização com adiamento.
 * Run: npx tsx src/services/__tests__/updatePromptPostpone.test.ts
 */
import assert from "node:assert/strict";
import {
  shouldShowUpdatePrompt,
  updatePromptUserKey,
} from "../appUpdate/updatePromptPostpone";
import { isUpdateRequired, type AppVersionPolicy } from "../appUpdate/versionPolicy";
import {
  getCredentialLoginSeq,
  markCredentialLogin,
} from "../appUpdate/credentialLoginSignal";

const policy: AppVersionPolicy = {
  minVersion: "1.16.18",
  minVersionByRole: { "1": "1.12.0" },
  storeUrl: "https://play.google.com/store/apps/details?id=br.com.trackingsaidas.mobile",
  message: "Há uma nova versão do ROTEVO. Atualize para continuar usando o aplicativo.",
};

assert.equal(isUpdateRequired("1.16.14", policy, null), true);
assert.equal(isUpdateRequired("1.16.18", policy, null), false);

assert.equal(
  shouldShowUpdatePrompt({
    updateRequired: true,
    loggedInUserKey: null,
    postponedAnonymous: false,
    postponedUserKey: null,
  }),
  true,
  "abaixo do piso e sem adiamento mostra o aviso"
);

assert.equal(
  shouldShowUpdatePrompt({
    updateRequired: true,
    loggedInUserKey: null,
    postponedAnonymous: true,
    postponedUserKey: null,
  }),
  false,
  "Mais tarde antes do login esconde o aviso nesta abertura"
);

assert.equal(
  shouldShowUpdatePrompt({
    updateRequired: true,
    loggedInUserKey: "motoboy-1",
    postponedAnonymous: true,
    postponedUserKey: null,
  }),
  true,
  "novo login volta a mostrar o aviso"
);

assert.equal(
  shouldShowUpdatePrompt({
    updateRequired: true,
    loggedInUserKey: "motoboy-1",
    postponedAnonymous: false,
    postponedUserKey: "motoboy-1",
  }),
  false,
  "sessão restaurada do mesmo usuário não mostra o aviso"
);

assert.equal(
  shouldShowUpdatePrompt({
    updateRequired: false,
    loggedInUserKey: "motoboy-1",
    postponedAnonymous: false,
    postponedUserKey: null,
  }),
  false,
  "versão no piso não mostra o aviso"
);

assert.equal(updatePromptUserKey({ sub: " 42 ", username: "ana" }), "42");
assert.equal(updatePromptUserKey({ username: "ana" }), "ana");
assert.equal(updatePromptUserKey(null), null);

const before = getCredentialLoginSeq();
markCredentialLogin();
assert.equal(getCredentialLoginSeq(), before + 1);

console.log("updatePromptPostpone.test.ts ok");
