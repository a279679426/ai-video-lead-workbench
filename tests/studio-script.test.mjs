import test from "node:test";
import assert from "node:assert/strict";

import {
  findStudioScriptIssues,
  spokenCharacters,
} from "../lib/studio-script.mjs";

test("spokenCharacters ignores spaces and punctuation", () => {
  assert.equal(spokenCharacters("老板，先别急！"), 5);
});

test("studio quality check catches generic AI openings", () => {
  assert.equal(findStudioScriptIssues("你是不是学了很多AI还是不会用？").length, 1);
  assert.deepEqual(findStudioScriptIssues("很多老板学AI，第一步就学反了。"), []);
});

test("studio quality check catches repeated reversal templates", () => {
  const issues = findStudioScriptIssues(
    "这不是技术问题而是顺序问题。你不是要学工具而是要先找业务环节。",
  );
  assert.equal(issues.length, 1);
});
