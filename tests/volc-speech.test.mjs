import assert from "node:assert/strict";
import test from "node:test";

import {
  parseConcatenatedJson,
  resolveSpeechConfig,
} from "../lib/volc-speech.mjs";

// Synthetic, format-only value for the UUID parser. No external service is called.
const exampleKey = [8, 4, 4, 4, 12].map(n => "0".repeat(n)).join("-");

test("recognizes a new-console API key accidentally placed in speaker field", () => {
  const config = resolveSpeechConfig({
    VOLC_SPEECH_API_KEY: "not-a-speaker-value",
    VOLC_SPEECH_SPEAKER_ID: exampleKey,
    VOLC_ACCESS_KEY_ID: "ak",
    VOLC_SECRET_ACCESS_KEY: "sk",
  });
  assert.equal(config.apiKey, exampleKey);
  assert.equal(config.speakerId, "");
  assert.equal(config.configured, true);
});

test("keeps an explicit cloned speaker id", () => {
  const config = resolveSpeechConfig({
    VOLC_SPEECH_API_KEY: exampleKey,
    VOLC_SPEECH_SPEAKER_ID: "S_example01",
  });
  assert.equal(config.apiKey, exampleKey);
  assert.equal(config.speakerId, "S_example01");
  assert.equal(config.resourceId, "seed-icl-2.0");
});

test("parses concatenated TTS JSON frames", () => {
  const frames = parseConcatenatedJson(
    '{"data":"YQ==","message":"{\\"ok\\":true}"}{"code":20000000,"message":"ok"}',
  );
  assert.equal(frames.length, 2);
  assert.equal(frames[0].data, "YQ==");
  assert.equal(frames[1].code, 20000000);
});
