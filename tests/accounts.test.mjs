import test from "node:test";
import assert from "node:assert/strict";

import { buildAccountReport } from "../lib/accounts.mjs";

test("account radar groups posts and marks watched accounts", () => {
  const now = new Date("2026-07-23T08:00:00+08:00");
  const report = buildAccountReport(
    [
      {
        id: "one",
        platform: "bilibili",
        author: "测试UP主",
        profileUrl: "https://space.bilibili.com/1",
        followers: 1200,
        works: 12,
        publishedAt: "2026-07-23T01:00:00+08:00",
        collectedAt: "2026-07-23T07:00:00+08:00",
        title: "今天的新视频",
        url: "https://www.bilibili.com/video/BV1",
        score: 76,
        action: "继续观察",
        mediaType: "long-video",
        mediaCompatible: true,
        metrics: { views: 200 },
      },
      {
        id: "two",
        platform: "bilibili",
        author: "测试UP主",
        profileUrl: "https://space.bilibili.com/1",
        followers: 1200,
        works: 12,
        publishedAt: "2026-07-20T01:00:00+08:00",
        collectedAt: "2026-07-23T07:00:00+08:00",
        title: "三天前的视频",
        url: "https://www.bilibili.com/video/BV2",
        score: 62,
        action: "待核验",
        mediaType: "long-video",
        mediaCompatible: true,
        metrics: { views: 100 },
      },
    ],
    { watchAccounts: ["https://space.bilibili.com/1"] },
    now,
  );

  assert.equal(report.summary.discovered, 1);
  assert.equal(report.summary.watched, 1);
  assert.equal(report.summary.updated24h, 1);
  assert.equal(report.accounts[0].posts7d, 2);
  assert.equal(report.accounts[0].matchedPosts, 2);
  assert.equal(report.accounts[0].recentPosts[0].title, "今天的新视频");
});

test("optional reference accounts remain visible before their profile is resolved", () => {
  const report = buildAccountReport(
    [],
    {
      referenceAccounts: ["想对标的博主"],
      watchAccounts: [],
    },
    new Date("2026-07-23T08:00:00+08:00"),
  );

  assert.equal(report.summary.discovered, 1);
  assert.equal(report.summary.referencePending, 1);
  assert.equal(report.accounts[0].status, "对标待解析");
});

test("account totals include more than the preview and missing dates do not erase first observation", () => {
  const now = new Date("2026-07-23T08:00:00+08:00");
  const posts = Array.from({ length: 22 }, (_, i) => ({
    platform: "douyin", author: "示例", score: i, id: String(i),
    publishedAt: now.toISOString(), collectedAt: now.toISOString(),
  }));
  posts.push({ platform: "douyin", author: "示例", score: 1 });
  const [account] = buildAccountReport(posts, {}, now).accounts;
  assert.equal(account.newPosts24h, 22);
  assert.equal(account.posts7d, 22);
  assert.equal(account.firstSeenAt, now.toISOString());
  assert.equal(account.bestScore, 21);
  assert.equal(account.recentPosts.length, 5);
});
