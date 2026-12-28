import test from "node:test";
import assert from "node:assert/strict";

import { resolveStudioDuration } from "../public/studio-duration.js";

test("studio duration can follow the collected source video", () => {
  assert.equal(resolveStudioDuration("source", 183.534), 184);
});

test("studio duration keeps presets and safe bounds", () => {
  assert.equal(resolveStudioDuration("90", 184), 90);
  assert.equal(resolveStudioDuration("source", 900), 600);
  assert.equal(resolveStudioDuration("source", 0), 60);
});
