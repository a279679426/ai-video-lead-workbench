import assert from "node:assert/strict";
import test from "node:test";
import { adaptCollectorItems, mergeCollectedCandidates } from "../lib/collector.mjs";
import { createDouyinSearchClient, douyinSearchPlan } from "../lib/douyin-search.mjs";
import { buildDailyReport } from "../lib/radar.mjs";
import { createDouyinTranscriptService } from "../lib/douyin-transcript.mjs";

const env = {
  DOUYIN_SEARCH_CLIENT_KEY: "app-key",
  DOUYIN_SEARCH_CLIENT_SECRET: "app-secret",
  DOUYIN_SEARCH_DEVICE_ID: "8241677744935186821",
};
const now = new Date("2026-12-05T07:00:00Z");
const query = { keyword: "AI剪辑", hours: 48, sortType: 2 };
const itemId = "7471252140422401337";

test("search maps the official envelope, keeps IDs exact, refreshes a rejected token, and merges sparse metrics", async () => {
  let tokens = 0;
  let searches = 0;
  const client = createDouyinSearchClient(env, {
    fetchImpl: async (url, options) => {
      if (new URL(url).pathname === "/oauth/client_token/") {
        assert.equal(JSON.parse(options.body).grant_type, "client_credential");
        return Response.json({ data: { error_code: 0, access_token: `token-${++tokens}`, expires_in: 7200 } });
      }
      searches += 1;
      assert.equal(options.headers["access-token"], searches === 1 ? "token-1" : "token-2");
      assert.equal(url.searchParams.get("device_id"), env.DOUYIN_SEARCH_DEVICE_ID);
      assert.equal(url.searchParams.get("keyword"), query.keyword);
      assert.equal(url.searchParams.get("publish_time"), "7");
      assert.equal(url.searchParams.get("sort_type"), "2");
      if (searches === 1) return Response.json({ err_no: 28001008 });
      const video = {
        item_id: itemId,
        title: "AI剪辑演示",
        nickname: "演示账号",
        create_time: (now.getTime() - 24 * 3_600_000) / 1000,
        statistics: { digg_count: 25, comment_count: 0 },
        high_quality_text: "一段口播",
      };
      return Response.json({
        err_no: 0,
        data: { data: { video_list: [video, { ...video, item_id: "7471252140422401338", create_time: 1 }] } },
      });
    },
  });
  const items = await client.search(query, now);
  assert.equal(items.length, 1);
  const [candidate] = adaptCollectorItems({
    platform: "douyin", provider: "douyin-open-api", keyword: query.keyword, items, collectedAt: now,
  });
  assert.equal(candidate.externalId, itemId);
  assert.equal(candidate.publishedAt, "2026-12-04T07:00:00.000Z");
  assert.equal(candidate.source, "official-api");
  assert.equal(candidate.transcriptSource, "douyin-open-api");
  assert.equal(candidate.metrics.comments, 0);
  assert.equal(candidate.metrics.shares, null);

  const previous = { ...candidate, followers: 500, metrics: { ...candidate.metrics, comments: 50, shares: 12 } };
  const { items: merged, inserted, updated } = mergeCollectedCandidates([previous], [candidate]);
  assert.equal(inserted, 0);
  assert.equal(updated, 1);
  assert.equal(merged[0].followers, 500);
  assert.equal(merged[0].metrics.shares, 12);
  assert.equal(merged[0].metrics.comments, 0);
});

test("unknown publication dates cannot enter recent results, and OpenAPI permission errors are explicit", async () => {
  const [candidate] = adaptCollectorItems({
    platform: "douyin", provider: "douyin-open-api", keyword: query.keyword,
    items: [{ itemId, title: "无发布时间", likes: 9000 }], collectedAt: now,
  });
  assert.equal(candidate.publishedAt, null);
  const report = buildDailyReport([candidate], { platforms: { douyin: { enabled: true } } }, now);
  assert.equal(report.items.length, 1);
  assert.equal(report.recentItems.length, 0);

  const client = createDouyinSearchClient(env, {
    fetchImpl: async (url) => String(url).includes("/oauth/")
      ? Response.json({ data: { error_code: 0, access_token: "token" } })
      : Response.json({ err_no: 0, data: { err_no: 28001018 } }),
  });
  await assert.rejects(client.search(query), { code: 28001018, status: 424, authRequired: true });
});

test("search plan keeps the core keyword and uses the two configured time windows", () => {
  const plan = douyinSearchPlan({
    todayKeywords: ["核心", "核心", "轮值一", "轮值二", "轮值三"],
    recentKeywords: ["历史一", "历史二", "历史三"],
    searchWindows: { today: { hours: 36 }, recent: { days: 90 } },
  }, now);
  assert.equal(plan.length, 5);
  assert.deepEqual(plan[0], { keyword: "核心", label: "今日·核心", hours: 36, sortType: 2 });
  assert.ok(plan.slice(3).every((entry) => entry.hours === 2160 && entry.sortType === 1));
});

test("studio returns official work text without invoking local media tools", async () => {
  const service = createDouyinTranscriptService({
    rootDir: process.cwd(),
    officialCliBin: process.execPath,
    runCommand: async (binary, args) => {
      assert.equal(binary, process.execPath);
      assert.deepEqual(args, ["video", "text", "--video-id", itemId]);
      return { stdout: JSON.stringify({ ok: true, data: { data: { high_quality_text: "官方文本" } } }) };
    },
  });
  const result = await service.transcribe(`https://www.douyin.com/video/${itemId}`);
  assert.equal(result.text, "官方文本");
  assert.equal(result.method, "抖音官方 CLI 作品文本");
  assert.equal(result.duration, null);
});
