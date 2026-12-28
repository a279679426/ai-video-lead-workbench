import test from "node:test";
import assert from "node:assert/strict";

import {
  createVolcVideoClient,
  normalizeVisualResponse,
  VolcVideoError,
} from "../lib/volc-video.mjs";

test("normalizes a submitted lip-sync task", () => {
  const result = normalizeVisualResponse({
    code: 10000,
    status: 10000,
    message: "Success",
    data: { task_id: "task-123" },
  });
  assert.equal(result.ok, true);
  assert.equal(result.taskId, "task-123");
});

test("extracts progress and result URL from resp_data", () => {
  const result = normalizeVisualResponse({
    code: 10000,
    data: {
      status: "done",
      resp_data: JSON.stringify({
        progress: 100,
        code: 0,
        url: "https://example.com/result.mp4",
      }),
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.progress, 100);
  assert.equal(result.resultUrl, "https://example.com/result.mp4");
});

test("requires complete AK/SK and TOS configuration", async () => {
  const client = createVolcVideoClient({});
  assert.equal(client.config.configured, false);
  await assert.rejects(
    () => client.verifyStorage(),
    (error) => error instanceof VolcVideoError && error.status === 503,
  );
});
