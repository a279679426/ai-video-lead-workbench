import test from "node:test";
import assert from "node:assert/strict";

import {
  adaptCollectorItems,
  mergeCollectedCandidates,
  parseCount,
  parsePlatformDate,
} from "../lib/collector.mjs";

test("collector parses Chinese public metrics", () => {
  assert.equal(parseCount("5.6万"), 56000);
  assert.equal(parseCount("1,299"), 1299);
  assert.equal(parseCount(null), null);
});

test("collector adapts a real Douyin search-card shape", () => {
  const [item] = adaptCollectorItems({
    platform: "douyin",
    keyword: "AI获客",
    collectedAt: "2026-07-23T16:00:00+08:00",
    items: [
      {
        itemId: "7659060455785274083",
        lines: [
          "02:55",
          "273",
          "这个东西做流量有点离谱 #ai #个人ip",
          "@光哥讲ai",
          "· 7月5日",
        ],
      },
    ],
  });

  assert.equal(item.id, "douyin-7659060455785274083");
  assert.equal(item.metrics.likes, 273);
  assert.equal(item.author, "光哥讲ai");
  assert.ok(item.url.endsWith("7659060455785274083"));
  assert.equal(item.source, "live-browser");
});

test("collector adapts Xiaohongshu and deduplicates updates", () => {
  const [item] = adaptCollectorItems({
    platform: "xiaohongshu",
    keyword: "AI获客",
    collectedAt: "2026-07-23T16:00:00+08:00",
    items: [
      {
        title: "AI找客户，我省了70%成本｜大四实测",
        url: "https://www.xiaohongshu.com/search_result/69b56dbb0000000023007c0f",
        profileUrl: "https://www.xiaohongshu.com/user/profile/example",
        lines: ["AI找客户，我省了70%成本｜大四实测", "Dico认真做AI", "03-14", "37"],
      },
    ],
  });
  const result = mergeCollectedCandidates(
    [{ ...item, metrics: { ...item.metrics, likes: 20 } }],
    [item],
  );

  assert.equal(result.items.length, 1);
  assert.equal(result.updated, 1);
  assert.equal(result.items[0].metrics.likes, 37);
});

test("collector preserves a verified zero follower count", () => {
  const result = mergeCollectedCandidates(
    [{ platform: "xiaohongshu", externalId: "zero", id: "old", followers: null }],
    [{ platform: "xiaohongshu", externalId: "zero", id: "new", followers: 0 }],
  );

  assert.equal(result.items[0].followers, 0);
});

test("collector adapts a verified Kuaishou search-card shape", () => {
  const [item] = adaptCollectorItems({
    platform: "kuaishou",
    keyword: "AI获客",
    collectedAt: "2026-07-23T16:00:00+08:00",
    items: [
      {
        photoId: "3x55j5us6qpbcw2",
        title: "什么样的短视频内容能获客？ #短视频运营",
        author: "快手服务号",
        likes: "312",
        cover: "https://p23.a.yximgs.com/example.jpg",
        publishedAt: "2026-07-04T04:00:00.000Z",
      },
    ],
  });

  assert.equal(item.id, "kuaishou-3x55j5us6qpbcw2");
  assert.equal(item.metrics.likes, 312);
  assert.equal(item.author, "快手服务号");
  assert.equal(item.url, "https://www.kuaishou.com/short-video/3x55j5us6qpbcw2");
  assert.equal(item.collectionProvider, "browser");
  assert.equal(item.followers, null);
});

test("collector records a replaceable API provider", () => {
  const [item] = adaptCollectorItems({
    platform: "kuaishou",
    keyword: "AI获客",
    provider: "licensed-api",
    items: [
      {
        photoId: "3xtest",
        title: "API数据源测试",
        author: "测试账号",
        likes: 12,
      },
    ],
  });

  assert.equal(item.source, "licensed-api");
  assert.equal(item.collectionProvider, "licensed-api");
  assert.match(item.sourceLabel, /合规数据服务API/);
});

test("collector adapts a verified Bilibili search-card shape", () => {
  const [item] = adaptCollectorItems({
    platform: "bilibili",
    keyword: "AI获客",
    collectedAt: "2026-07-23T16:00:00+08:00",
    items: [
      {
        bvid: "BV1HbgQ6rEwU",
        title: "别盲目跟风买 AI！线下机构正确落地思路",
        author: "羽翼课堂",
        profileUrl: "https://space.bilibili.com/645686165",
        publishedLabel: "21分钟前",
        views: "0",
        danmaku: "0",
        duration: "03:38",
      },
    ],
  });

  assert.equal(item.id, "bilibili-BV1HbgQ6rEwU");
  assert.equal(item.url, "https://www.bilibili.com/video/BV1HbgQ6rEwU/");
  assert.equal(item.author, "羽翼课堂");
  assert.equal(item.metrics.views, 0);
  assert.equal(item.metrics.danmaku, 0);
  assert.equal(item.duration, "03:38");
  assert.equal(item.sourceLabel, "B站公开页·实采");
});

test("collector rejects unsupported platforms instead of treating them as Kuaishou", () => {
  const items = adaptCollectorItems({
    platform: "unknown",
    keyword: "AI",
    items: [{ photoId: "should-not-import", title: "错误平台" }],
  });
  assert.deepEqual(items, []);
});

test("collector resolves year for dates that would otherwise be in the future", () => {
  const date = parsePlatformDate("12月31日", new Date("2026-07-23T08:00:00+08:00"));
  assert.equal(new Date(date).getFullYear(), 2025);
});

test("collector parses relative publish times", () => {
  const collectedAt = new Date("2026-07-23T16:00:00+08:00");
  assert.equal(
    parsePlatformDate("39分钟前", collectedAt),
    "2026-07-23T07:21:00.000Z",
  );
  assert.equal(
    parsePlatformDate("3天前", collectedAt),
    "2026-07-20T08:00:00.000Z",
  );
  assert.equal(
    parsePlatformDate("昨天 18:03", collectedAt),
    "2026-07-22T10:03:00.000Z",
  );
});

test("collector keeps unknown dates unknown and handles hundred-million counts", () => {
  assert.equal(parsePlatformDate("时间未知"), null);
  assert.equal(parsePlatformDate(null), null);
  assert.equal(parsePlatformDate("刚刚", new Date(0)), new Date(0).toISOString());
  assert.equal(parseCount("1.2亿"), 120000000);
  assert.equal(parseCount("-1"), null);
});
