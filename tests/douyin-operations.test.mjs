import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import test from "node:test";
import { createDouyinOperations, operationsVideoId } from "../lib/douyin-operations.mjs";
import { normalizeBrowserWorks } from "../lib/douyin-browser.mjs";
import { cliBody, normalizeCliWorks } from "../lib/douyin-cli.mjs";
import { adaptCollectorItems, mergeCollectedCandidates } from "../lib/collector.mjs";

const first = "7471252140422401337";
const second = "7471252140422401338";

test("browser search rows keep string IDs, missing metrics and the real zero count", () => {
  const cards = normalizeBrowserWorks([
    { itemId: first, lines: ["01:15", "0", "剪辑演示", "@示例账号", "昨天"] },
    { itemId: second, title: "系统音效", lines: ["系统音效"] },
    { itemId: "waterfall_item_invalid", title: "意外节点", lines: [] },
  ]);
  assert.equal(cards.length, 2);
  const items = adaptCollectorItems({ platform: "douyin", provider: "douyin-playwright", items: cards });
  assert.equal(items[0].metrics.likes, 0);
  assert.equal(items[1].metrics.views, null);
  assert.equal(items[1].publishedAt, null);
  assert.equal(items[0].id, `douyin-${first}`);
  assert.equal(operationsVideoId(`抖音分享 https://www.douyin.com/video/${first}/`), first);
  assert.equal(operationsVideoId(`https://douyin.com.invalid/video/${first}`), "");
});

test("CLI supports the documented result envelope without mistaking a business error for an empty list", () => {
  assert.deepEqual(cliBody({ ok: true, data: { result: { err_no: 0, data: { high_quality_text: "口播" } } } }),
    { high_quality_text: "口播" });
  assert.throws(() => cliBody({ ok: true, data: { result: { err_no: 28001018, data: [] } } }), /未能返回/);
  const rows = normalizeCliWorks({ ItemIds: [first, Number(second)] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].itemId, first);
});

test("operations share the existing radar pool, retain comment evidence, and produce a reusable comparison", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "workbench-ops-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(rootDir, "data"));
  let candidates = [];
  const operations = createDouyinOperations({
    rootDir,
    browser: {
      available: () => true,
      search: async () => ({ items: [{ itemId: first, title: "演示作品", likes: 12 }], sortApplied: false }),
      comments: async () => ({ status: "visible", comments: [{ id: "comment", text: "@小王 应该怎么做？" }] }),
    },
    cli: { installed: () => true, text: async () => "第一句是开头。第二句解释方法。" },
    searchClient: { configured: false },
    model: { config: { configured: false } },
    ingest: async (body) => {
      const merged = mergeCollectedCandidates(candidates, adaptCollectorItems(body));
      candidates = merged.items;
      return { inserted: merged.inserted, updated: merged.updated };
    },
    readCandidates: () => candidates,
    readConfig: () => ({}),
  });
  const result = await operations.act("search", { keyword: "测试", provider: "browser", days: 7 });
  assert.equal(result.undatedCount, 1);
  assert.equal(result.counts.inserted, 1);
  assert.equal(candidates[0].publishedAt, null);
  await operations.act("import-comments", { id: first, text: "免费的能用吗？", own: true });
  await operations.act("comments", { id: first });
  await operations.act("comments", { id: first });
  const existing = operations.get();
  assert.equal(existing.comments[first].length, 2);
  assert.equal(existing.works[first].title, "演示作品");
  assert.equal(existing.works[first].own, true);
  await operations.act("ideas", { id: first, note: "这个选题值得测" });
  const estimate = await operations.act("estimate", { kind: "bench", ids: [first], withComments: true });
  assert.equal(estimate.commentReads, 1);
  await operations.act("start", { ...estimate.plan, keywords: "" });
  for (let i = 0; i < 50 && !operations.get().reports.length; i += 1) await setTimeout(10);
  const [report] = operations.get().reports;
  assert.equal(report.commentCount, 2);
  assert.equal(report.works[0].hook, "第一句是开头");
  assert.ok(report.topics.some((topic) => topic.examples.some((example) => example.text.includes("［已隐去］"))));
  assert.equal(operations.get().ideas[first].note, "这个选题值得测");
  const source = await operations.act("transcript", { id: first });
  assert.match(source.text, /解释方法/);
});

test("normal Chrome capture requires a local pairing key; scheduled dashboard refresh remains opt-in", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "workbench-ops-chrome-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(rootDir, "data"));
  let ingested;
  const ops = createDouyinOperations({
    rootDir,
    browser: { available: () => true },
    cli: { installed: () => false },
    searchClient: { configured: false },
    model: { config: { configured: false } },
    ingest: async (body) => { ingested = body; return { inserted: body.items.length, updated: 0 }; },
    readCandidates: () => [],
    readConfig: () => ({}),
  });
  assert.equal(ops.get().monitoring.enabled, false);
  const settings = await ops.act("monitor-settings", { enabled: true, minutes: 30 });
  assert.equal(settings.enabled, true);
  assert.equal(settings.minutes, 30);
  const { key } = await ops.act("chrome-pair", {});
  assert.match(key, /^[a-f\d]{48}$/);
  assert.ok(!JSON.stringify(ops.get()).includes(key));
  const source = "https://www.douyin.com/jingxuan/search/AI";
  const capture = { kind: "search", pageUrl: source, keyword: "AI", items: [{ itemId: first, title: "样本" }] };
  await assert.rejects(ops.captureChrome(capture, "x".repeat(48)), { status: 403 });
  await assert.rejects(ops.captureChrome({ ...capture, pageUrl: "https://example.com/search/AI" }, key), { status: 400 });
  assert.equal((await ops.captureChrome(capture, key)).inserted, 1);
  assert.equal(ingested.provider, "douyin-chrome");
  await ops.captureChrome({ kind: "comments", pageUrl: `${source}?modal_id=${first}`, comments: [{ text: "哪里可以学到？" }] }, key);
  assert.equal(ops.get().comments[first][0].source, "Chrome 当前页面");
});

test("operations keep own topics separate and resolve manual radar URLs beyond the first 120 rows", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "workbench-ops-manual-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(rootDir, "data"));
  const rows = Array.from({ length: 120 }, () => ({ platform: "douyin", id: "candidate-no-url" }));
  rows.push({ id: "candidate-123", platform: "douyin", url: "https://www.douyin.com/video/" + first,
    title: "旧标题", collectedAt: "2025-12-01T00:00:00.000Z" });
  let failRead = false;
  const ops = createDouyinOperations({
    rootDir, cli: { installed: () => false }, model: { config: {} }, searchClient: {},
    browser: { available: () => true, comments: async () => ({ title: "最新标题", comments: [] }) },
    readCandidates: () => {
      if (failRead) throw new Error("样本读取失败");
      return rows;
    },
  });
  assert.equal(ops.get().works[first].lastSeenAt, rows.at(-1).collectedAt);
  await ops.act("comments", { id: first });
  const result = await ops.act("import-comments", { id: first, text: "怎么使用？", own: true });
  assert.equal(result.id, first);
  await ops.act("import-comments", { id: second, text: "价格多少钱？" });
  await assert.rejects(ops.act("import-comments", { id: second, rows: [{}] }), { status: 400 });
  await assert.rejects(ops.act("import-comments", { id: second, rows: Array(251).fill("测试") }), { status: 400 });
  assert.equal(ops.get().works[first].title, "最新标题");
  assert.equal(ops.get().ownTopics.length, 1);
  assert.equal(ops.get().topics.length, 2);
  await ops.act("start", { kind: "bench", ids: ["7471252140422401339"], localOnly: true });
  assert.equal(ops.get().tasks[0].state, "partial");
  failRead = true;
  await ops.act("start", { kind: "radar", keywords: "测试", localOnly: true });
  failRead = false;
  assert.equal(ops.get().tasks[0].state, "failed");
  const file = path.join(rootDir, "data", "douyin-operations.json");
  fs.writeFileSync(file, "[]");
  await assert.rejects(ops.act("snippet", { text: "测试" }), /读取失败/);
  assert.equal(fs.readFileSync(file, "utf8"), "[]");
});
