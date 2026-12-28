import test from "node:test";
import assert from "node:assert/strict";

import { buildDailyReport, normalizeCandidate, scoreCandidate } from "../lib/radar.mjs";

const now = new Date("2026-07-23T08:00:00+08:00");

test("radar identifies a fresh low-follower viral candidate", () => {
  const result = scoreCandidate(
    {
      id: "one",
      platform: "douyin",
      publishedAt: "2026-07-23T01:00:00+08:00",
      firstVisibleAt: "2026-07-02T08:00:00+08:00",
      followers: 2000,
      works: 12,
      metrics: { views: 30000, likes: 2600, comments: 100, shares: 120 },
      signals: { audienceFit: 95, offerFit: 95, formatFit: 90, feasibility: 90 },
      tags: ["内容成交"],
    },
    now,
  );

  assert.ok(result.labels.includes("低粉爆款"));
  assert.ok(result.labels.includes("疑似新起号"));
  assert.ok(result.labels.includes("24h新内容"));
  assert.equal(result.action, "今天拍");
  assert.ok(result.score >= 82);
});

test("radar filters disabled platforms and ranks by fit", () => {
  const candidates = [
    normalizeCandidate({
      id: "fit",
      platform: "douyin",
      title: "适合",
      publishedAt: "2026-07-23T04:00:00+08:00",
      followers: 1000,
      metrics: { views: 10000, likes: 1000, comments: 50, shares: 30 },
      signals: { audienceFit: 95, offerFit: 95, formatFit: 95, feasibility: 95 },
    }),
    normalizeCandidate({
      id: "disabled",
      platform: "kuaishou",
      title: "不应出现",
      publishedAt: "2026-07-23T04:00:00+08:00",
      followers: 1000,
      metrics: { views: 100000, likes: 10000, comments: 500 },
    }),
  ];
  const report = buildDailyReport(
    candidates,
    {
      platforms: {
        douyin: { enabled: true },
        xiaohongshu: { enabled: true },
        kuaishou: { enabled: false },
      },
    },
    now,
  );

  assert.equal(report.items.length, 1);
  assert.equal(report.items[0].id, "fit");
});

test("unknown platform metrics lower confidence instead of becoming zero", () => {
  const result = scoreCandidate(
    {
      id: "partial",
      platform: "xiaohongshu",
      publishedAt: "2026-07-22T04:00:00+08:00",
      followers: 5000,
      metrics: { views: null, likes: 800, comments: null, saves: null },
      signals: {},
    },
    now,
  );

  assert.equal(result.confidence, "低");
  assert.equal(result.metrics.saves, null);
});

test("unknown followers never receive low-follower anomaly points", () => {
  const result = scoreCandidate(
    {
      id: "unknown-followers",
      platform: "xiaohongshu",
      publishedAt: "2026-07-23T04:00:00+08:00",
      followers: null,
      metrics: { likes: 1, comments: null, saves: null },
      signals: { audienceFit: 70, offerFit: 70, formatFit: 70, feasibility: 70 },
    },
    now,
  );

  assert.equal(result.scoreDetail.anomaly, 0);
  assert.ok(!result.labels.includes("低粉爆款"));
});

test("low-coverage candidates require verification and never enter today's shoot list", () => {
  const candidate = normalizeCandidate({
    id: "one-like",
    platform: "xiaohongshu",
    title: "点赞1但内容匹配",
    publishedAt: "2026-07-23T04:00:00+08:00",
    followers: null,
    metrics: { likes: 1, comments: null, saves: null },
    signals: { audienceFit: 95, offerFit: 95, formatFit: 95, feasibility: 95 },
    source: "live-browser",
  });
  const report = buildDailyReport(
    [candidate],
    { platforms: { xiaohongshu: { enabled: true } } },
    now,
  );

  assert.equal(report.items[0].confidence, "低");
  assert.equal(report.items[0].action, "待核验");
  assert.equal(report.shootNow.length, 0);
  assert.equal(report.featuredRecent.length, 0);
  assert.equal(report.featuredToday.length, 0);
});

test("homepage requires at least two meaningful Xiaohongshu interaction fields", () => {
  const candidate = normalizeCandidate({
    id: "xhs-evidence",
    platform: "xiaohongshu",
    title: "有点赞和收藏证据",
    publishedAt: "2026-07-23T04:00:00+08:00",
    followers: 1200,
    metrics: { likes: 380, comments: null, saves: 96 },
    signals: { audienceFit: 95, offerFit: 95, formatFit: 95, feasibility: 95 },
    source: "live-browser",
  });
  const report = buildDailyReport(
    [candidate],
    { platforms: { xiaohongshu: { enabled: true } } },
    now,
  );

  assert.equal(report.items[0].confidence, "中");
  assert.equal(report.items[0].recommendationReady, true);
  assert.equal(report.featuredRecent[0].id, "xhs-evidence");
});

test("long Bilibili videos stay as signals instead of entering today's shoot list", () => {
  const candidates = [
    normalizeCandidate({
      id: "bili-long",
      platform: "bilibili",
      title: "十小时课程",
      duration: "10:16:34",
      publishedAt: "2026-07-23T04:00:00+08:00",
      metrics: { views: 1000, danmaku: 5 },
      signals: { audienceFit: 100, offerFit: 100, formatFit: 100, feasibility: 100 },
      source: "live-browser",
    }),
    normalizeCandidate({
      id: "douyin-short",
      platform: "douyin",
      title: "短视频选题",
      publishedAt: "2026-07-23T04:00:00+08:00",
      metrics: { views: 100, likes: 5 },
      signals: { audienceFit: 80, offerFit: 80, formatFit: 80, feasibility: 80 },
      source: "live-browser",
    }),
  ];
  const report = buildDailyReport(
    candidates,
    {
      platforms: {
        bilibili: { enabled: true },
        douyin: { enabled: true },
      },
    },
    now,
  );

  assert.equal(report.items.find((item) => item.id === "bili-long").action, "继续观察");
  assert.ok(!report.shootNow.some((item) => item.id === "bili-long"));
});

test("homepage separates recent recommendations from today's signals", () => {
  const candidates = [
    normalizeCandidate({
      id: "today",
      platform: "douyin",
      title: "今天发布",
      publishedAt: "2026-07-23T04:00:00+08:00",
      followers: 1000,
      metrics: { views: 10000, likes: 1000, comments: 50, shares: 30 },
      signals: { audienceFit: 90, offerFit: 90, formatFit: 90, feasibility: 90 },
      source: "live-browser",
    }),
    normalizeCandidate({
      id: "three-months",
      platform: "douyin",
      title: "三个月前的已验证内容",
      publishedAt: "2026-04-23T04:00:00+08:00",
      followers: 1000,
      metrics: { views: 50000, likes: 5000, comments: 200, shares: 100 },
      signals: { audienceFit: 90, offerFit: 90, formatFit: 90, feasibility: 90 },
      source: "live-browser",
    }),
  ];
  const report = buildDailyReport(
    candidates,
    {
      platforms: { douyin: { enabled: true } },
      searchWindows: {
        today: { hours: 48 },
        recent: { days: 180 },
      },
    },
    now,
  );

  assert.deepEqual(report.featuredToday.map((item) => item.id), ["today"]);
  assert.ok(report.featuredRecent.some((item) => item.id === "three-months"));
});

test("known media mismatch is labeled and cannot become a shooting recommendation", () => {
  const candidate = normalizeCandidate({
    id: "image-only",
    platform: "xiaohongshu",
    mediaType: "image-text",
    title: "高互动图文",
    publishedAt: "2026-07-23T04:00:00+08:00",
    followers: 1000,
    metrics: { likes: 5000, comments: 200, saves: 1000 },
    signals: { audienceFit: 100, offerFit: 100, formatFit: 100, feasibility: 100 },
    source: "live-browser",
  });
  const report = buildDailyReport(
    [candidate],
    {
      platforms: { xiaohongshu: { enabled: true } },
      accountProfile: { mediaTypes: ["short-video"] },
    },
    now,
  );

  assert.equal(report.items[0].mediaCompatible, false);
  assert.ok(report.items[0].labels.includes("形式不匹配"));
  assert.equal(report.items[0].action, "暂不跟");
  assert.equal(report.shootNow.length, 0);
  assert.equal(report.featuredRecent.length, 0);
});

test("homepage excludes data-complete content that does not match the creator's media type", () => {
  const candidate = normalizeCandidate({
    id: "bili-mismatch",
    platform: "bilibili",
    mediaType: "long-video",
    title: "有公开数据的长视频",
    publishedAt: "2026-07-23T04:00:00+08:00",
    metrics: { views: 3000, danmaku: 10 },
    source: "live-browser",
  });
  const report = buildDailyReport(
    [candidate],
    {
      platforms: { bilibili: { enabled: true } },
      accountProfile: { mediaTypes: ["short-video"] },
    },
    now,
  );

  assert.equal(report.items[0].recommendationReady, false);
  assert.equal(report.featuredToday.length, 0);
});

test("live radar retains manual leads and excludes demos, unknown dates and late arrivals from fresh windows", () => {
  const manual = normalizeCandidate({ id: "manual", followers: 10, metrics: { views: 0 }, signals: { audienceFit: 0 } });
  assert.equal(manual.publishedAt, null);
  assert.equal(manual.signals.audienceFit, 0);
  const live = Array.from({ length: 5 }, (_, i) => ({ ...manual, source: "live-browser", id: String(i),
    publishedAt: i === 0 ? new Date(now - 48 * 3600000 - 1).toISOString() : "invalid" }));
  const report = buildDailyReport([...live, manual, { ...manual, id: "demo", source: "demo" }],
    { platforms: { douyin: { enabled: true } } }, now);
  assert.equal(report.items.length, 6);
  assert.equal(report.todayItems.length, 0);
  assert.deepEqual(report.recentItems.map(item => item.id), ["0"]);
  const lead = report.items.find(item => item.id === "manual");
  assert.equal(lead.hoursAgo, null);
  assert.deepEqual(lead.ratios, { likesPerFollower: null, viewsPerFollower: 0 });
  assert.ok(!lead.labels.includes("24h新内容"));
});

test("legacy month labels use the calendar without changing source data or promoting future works", () => {
  const collectedAt = "2026-03-31T05:00:00.000Z";
  const input = { platform: "douyin", publishedAt: collectedAt, collectedAt, publishedLabel: "1个月前" };
  assert.equal(scoreCandidate(input, now).publishedAt, "2026-02-28T05:00:00.000Z");
  assert.equal(input.publishedAt, collectedAt);
  assert.equal(scoreCandidate({ publishedAt: "2027-01-01" }, now).scoreDetail.freshness, 0);
});
