import test from "node:test";
import assert from "node:assert/strict";

import { parseEnv } from "../lib/env.mjs";

test("parseEnv reads comments, quoted values and equals signs", () => {
  const result = parseEnv(`
    # comment
    MODEL_NAME=deepseek-v4-pro
    MODEL_BASE_URL="https://example.com/v1"
    TOKEN='abc=123'
  `);
  assert.deepEqual(result, {
    MODEL_NAME: "deepseek-v4-pro",
    MODEL_BASE_URL: "https://example.com/v1",
    TOKEN: "abc=123",
  });
});
