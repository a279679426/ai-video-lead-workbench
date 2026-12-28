import test from "node:test";
import assert from "node:assert/strict";

import {
  studioScriptPlanningPrompt,
  studioScriptPrompt,
} from "../lib/prompts.mjs";

test("studio planning isolates the rewrite from customer archives", () => {
  assert.match(studioScriptPlanningPrompt, /不得引用用户档案/);
  assert.match(studioScriptPlanningPrompt, /一个核心主张/);
  assert.match(studioScriptPlanningPrompt, /hookOptions/);
});

test("studio final pass enforces spoken flow and anti-fabrication rules", () => {
  assert.match(studioScriptPrompt, /每个新段落必须承接上一段/);
  assert.match(studioScriptPrompt, /任何数据、经历、案例和成果/);
  assert.match(studioScriptPrompt, /只交付最终可直接录制的文案/);
});
