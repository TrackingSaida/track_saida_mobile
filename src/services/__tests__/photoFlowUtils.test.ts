/**
 * Testes do fluxo de foto em disco / retomada.
 * Run: npx tsx src/services/__tests__/photoFlowUtils.test.ts
 */
import assert from "node:assert/strict";
import {
  isDraftFresh,
  isResumeWorthyDraft,
  mergePendingCaptureUri,
  mergePendingCaptureUriForScope,
  normalizePictureSize,
  parseAvulsoSource,
  parseTipoDocumento,
  pendingCaptureMatchesScope,
  pickComprovantePictureSize,
  pickLatestResumeItem,
  pictureSizeMaxEdge,
  PHOTO_DRAFT_MAX_AGE_MS,
  PICTURE_SIZE_MIN_WIDTH,
  PREPARE_MAX_WIDTH,
  resumeCopyForKind,
  shouldSkipImageResize,
  shouldSkipPrepareResize,
  SKIP_RESIZE_MAX_BYTES,
  toResumeItem,
  type AvulsoPhotoDraft,
  type EntreguePhotoDraft,
} from "../photoFlowUtils";

function check(name: string, fn: () => void) {
  fn();
  console.log(`✓ ${name}`);
}

check("shouldSkipImageResize abaixo do limite", () => {
  assert.equal(shouldSkipImageResize(120_000), true);
  assert.equal(shouldSkipImageResize(SKIP_RESIZE_MAX_BYTES), true);
  assert.equal(shouldSkipImageResize(SKIP_RESIZE_MAX_BYTES + 1), false);
  assert.equal(shouldSkipImageResize(0), false);
  assert.equal(shouldSkipImageResize(undefined), false);
});

check("shouldSkipPrepareResize só confia na largura quando sizeTrusted", () => {
  assert.equal(
    shouldSkipPrepareResize({ captureMaxEdge: 1280, sizeBytes: 900_000, sizeTrusted: true }),
    true
  );
  assert.equal(
    shouldSkipPrepareResize({ captureMaxEdge: 960, sizeBytes: 900_000, sizeTrusted: true }),
    true
  );
  assert.equal(
    shouldSkipPrepareResize({ captureMaxEdge: 1920, sizeBytes: 100_000, sizeTrusted: true }),
    false
  );
  assert.equal(
    shouldSkipPrepareResize({ captureMaxEdge: 1280, sizeBytes: 900_000, sizeTrusted: false }),
    false
  );
  assert.equal(shouldSkipPrepareResize({ captureMaxEdge: 1280, sizeBytes: 900_000 }), false);
  assert.equal(shouldSkipPrepareResize({ sizeBytes: 120_000 }), true);
  assert.equal(shouldSkipPrepareResize({ sizeBytes: SKIP_RESIZE_MAX_BYTES + 1 }), false);
  assert.equal(shouldSkipPrepareResize({ captureMaxEdge: null, sizeBytes: 120_000 }), true);
});

check("normalizePictureSize e pictureSizeMaxEdge", () => {
  assert.equal(normalizePictureSize("1280x720"), "1280x720");
  assert.equal(normalizePictureSize("1280*720"), "1280x720");
  assert.equal(normalizePictureSize("1280X720"), "1280x720");
  assert.equal(normalizePictureSize("invalid"), null);
  assert.equal(pictureSizeMaxEdge("1280x720"), 1280);
  assert.equal(pictureSizeMaxEdge("720x1280"), 1280);
  assert.equal(pictureSizeMaxEdge("1920x1080"), 1920);
  assert.equal(pictureSizeMaxEdge("High"), null);
});

check("isResumeWorthyDraft exige foto e rascunho fresco", () => {
  const now = Date.now();
  const entregue: EntreguePhotoDraft = {
    kind: "entregue",
    idSaida: 10,
    photoUris: ["file://a.jpg"],
    updatedAt: now,
  };
  assert.equal(isResumeWorthyDraft(entregue, now), true);
  assert.equal(isResumeWorthyDraft({ ...entregue, photoUris: [] }, now), false);
  assert.equal(
    isResumeWorthyDraft({ ...entregue, updatedAt: now - PHOTO_DRAFT_MAX_AGE_MS - 1 }, now),
    false
  );
});

check("avulso só retoma com foto", () => {
  const now = Date.now();
  const avulso: AvulsoPhotoDraft = {
    kind: "avulso",
    source: "scan",
    identificacao: "Loja",
    quantidade: "2",
    photos: [],
    updatedAt: now,
  };
  assert.equal(isResumeWorthyDraft(avulso, now), false);
  assert.equal(
    isResumeWorthyDraft({ ...avulso, photos: [{ id: "1", uri: "file://a.jpg" }] }, now),
    true
  );
});

check("mergePendingCaptureUri não duplica", () => {
  assert.deepEqual(mergePendingCaptureUri(["a"], "b"), ["a", "b"]);
  assert.deepEqual(mergePendingCaptureUri(["a"], "a"), ["a"]);
  assert.deepEqual(mergePendingCaptureUri(["a"], null), ["a"]);
});

check("pending de outro pedido não mescla", () => {
  assert.equal(
    pendingCaptureMatchesScope({ kind: "entregue", idSaida: 10 }, { kind: "entregue", idSaida: 11 }),
    false
  );
  assert.equal(
    pendingCaptureMatchesScope({ kind: "entregue", idSaida: 10 }, { kind: "ausente", idSaida: 10 }),
    false
  );
  assert.equal(
    pendingCaptureMatchesScope({ kind: "entregue", idSaida: 10 }, { kind: "entregue", idSaida: 10 }),
    true
  );
  assert.equal(
    pendingCaptureMatchesScope({ kind: undefined, idSaida: 10 }, { kind: "entregue", idSaida: 10 }),
    false
  );
  assert.deepEqual(
    mergePendingCaptureUriForScope(["a"], "pending.jpg", false),
    ["a"]
  );
  assert.deepEqual(
    mergePendingCaptureUriForScope(["a"], "pending.jpg", true),
    ["a", "pending.jpg"]
  );
});

check("toResumeItem e copy amigável", () => {
  const item = toResumeItem({
    kind: "entregue",
    idSaida: 7,
    photoUris: ["file://x.jpg"],
    updatedAt: Date.now(),
  });
  assert.ok(item);
  assert.equal(item?.idSaida, 7);
  assert.match(resumeCopyForKind("entregue").title, /Comprovante/i);
  assert.ok(!resumeCopyForKind("entregue").subtitle.toLowerCase().includes("scan"));
});

check("pickLatestResumeItem", () => {
  const latest = pickLatestResumeItem([
    {
      kind: "entregue",
      title: "a",
      subtitle: "a",
      idSaida: 1,
      updatedAt: 10,
    },
    {
      kind: "avulso",
      title: "b",
      subtitle: "b",
      source: "scan",
      updatedAt: 20,
    },
  ]);
  assert.equal(latest?.kind, "avulso");
});

check("parse helpers", () => {
  assert.equal(parseTipoDocumento("CPF"), "CPF");
  assert.equal(parseTipoDocumento("x"), "RG");
  assert.equal(parseAvulsoSource("saidas"), "saidas");
  assert.equal(parseAvulsoSource("scan"), "scan");
  assert.equal(isDraftFresh(Date.now()), true);
});

check("pickComprovantePictureSize escolhe perto de 1280 e normaliza", () => {
  assert.equal(pickComprovantePictureSize([]), null);
  assert.equal(pickComprovantePictureSize(["invalid"]), null);
  assert.equal(
    pickComprovantePictureSize(["320x240", "640x480", "1280x720", "1920x1080"]),
    "1280x720"
  );
  assert.equal(
    pickComprovantePictureSize(["1920x1080", "2560x1440", "3840x2160"]),
    "1920x1080"
  );
  // Abaixo do piso: usa o maior disponível da lista.
  assert.equal(
    pickComprovantePictureSize(["640x480", "800x600"], PREPARE_MAX_WIDTH, PICTURE_SIZE_MIN_WIDTH),
    "800x600"
  );
  assert.equal(pickComprovantePictureSize(["720*1280", "1080*1920"]), "720x1280");
  assert.equal(
    pickComprovantePictureSize(["High", "Photo", "1280x720", "1920x1080"]),
    "1280x720"
  );
});

console.log("photoFlowUtils tests OK");
