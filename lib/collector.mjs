import { resolveCollectorSource } from "./providers.mjs";

export const CANDIDATE_LIMIT = 2000;

function parseCount(value) {
  if (value === null || value === undefined || value === "") return null;
  const source = String(value).trim().replaceAll(",", "");
  const match = source.match(/(-?[\d.]+)\s*(亿|万|w|W)?/);
  if (!match) return null;
  const number = Number(match[1]);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.round(number * (match[2] === "亿" ? 100_000_000 : match[2] ? 10_000 : 1));
}

function parsePlatformDate(value, collectedAt = new Date(), fallback = null) {
  if (!value) return fallback;
  const source = String(value).replace(/^[·\s]+/, "").trim();
  if (source === "刚刚") return collectedAt.toISOString();
  // Month/year labels are approximate. Keep the day of collection when possible,
  // clamping to the end of the target month (e.g. 31 March -> 28 February).
  const months = source.match(/^(\d{1,3})\s*个?(月|年)前$/);
  if (months) {
    const date = new Date(collectedAt);
    const offset = Number(months[1]) * (months[2] === "年" ? 12 : 1);
    date.setMonth(date.getMonth() - offset + 1, 0);
    date.setDate(Math.min(collectedAt.getDate(), date.getDate()));
    return date.toISOString();
  }
  const relative = source.match(/^(\d+)\s*(分钟|小时|天|周)前$/);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2];
    const milliseconds =
      unit === "分钟"
        ? amount * 60_000
        : unit === "小时"
          ? amount * 3_600_000
          : unit === "天"
            ? amount * 86_400_000
            : amount * 7 * 86_400_000;
    return new Date(collectedAt.getTime() - milliseconds).toISOString();
  }
  const dayWord = source.match(/^(今天|昨天|前天)(?:\s+(\d{1,2}):(\d{2}))?$/);
  if (dayWord) {
    if (dayWord[1] === "今天" && !dayWord[2]) return collectedAt.toISOString();
    const days = ["今天", "昨天", "前天"].indexOf(dayWord[1]);
    const date = new Date(collectedAt);
    date.setDate(date.getDate() - days);
    date.setHours(
      dayWord[2] ? Number(dayWord[2]) : 12,
      dayWord[3] ? Number(dayWord[3]) : 0,
      0,
      0,
    );
    return date.toISOString();
  }
  const full = source.match(/(\d{4})年(\d{1,2})月(\d{1,2})日/);
  if (full) {
    return new Date(
      Number(full[1]),
      Number(full[2]) - 1,
      Number(full[3]),
      12,
    ).toISOString();
  }
  const shortChinese = source.match(/(\d{1,2})月(\d{1,2})日/);
  const shortDash = source.match(/^(\d{1,2})-(\d{1,2})$/);
  const match = shortChinese || shortDash;
  if (match) {
    let year = collectedAt.getFullYear();
    let date = new Date(year, Number(match[1]) - 1, Number(match[2]), 12);
    if (date.getTime() > collectedAt.getTime() + 7 * 86_400_000) {
      date = new Date(year - 1, Number(match[1]) - 1, Number(match[2]), 12);
    }
    return date.toISOString();
  }
  const exact = new Date(source);
  return Number.isNaN(exact.getTime()) ? fallback : exact.toISOString();
}

export function publicationTime(item) {
  // Legacy collectors substituted collection time when a month/year label was unknown.
  if (item.publishedAt && item.publishedAt === item.collectedAt &&
      /^\d{1,3}\s*个?(月|年)前$/.test(item.publishedLabel) && Number.isFinite(Date.parse(item.collectedAt))) {
    return parsePlatformDate(item.publishedLabel, new Date(item.collectedAt));
  }
  return item.publishedAt || null;
}

function hashtags(title) {
  return [...String(title || "").matchAll(/#([^\s#]+)/g)]
    .map((match) => match[1].replace(/[，。！？、]+$/g, ""))
    .slice(0, 8);
}

function defaultSignals() {
  return {
    audienceFit: 60,
    offerFit: 55,
    formatFit: 70,
    feasibility: 75,
  };
}

function isDefaultSignals(signals) {
  return (
    Number(signals?.audienceFit) === 60 &&
    Number(signals?.offerFit) === 55 &&
    Number(signals?.formatFit) === 70 &&
    Number(signals?.feasibility) === 75
  );
}

function collectorFields(raw, platform) {
  const meta = resolveCollectorSource(raw.provider, {
    source: raw.source,
    sourceLabel: raw.sourceLabel,
  });
  return {
    source: meta.source,
    sourceLabel:
      raw.sourceLabel ||
      (meta.provider === "browser"
        ? `${platform}公开页·实采`
        : `${platform}·${meta.providerLabel}`),
    collectionProvider: meta.provider,
    collectionProviderLabel: meta.providerLabel,
  };
}

function adaptDouyin(raw, keyword, collectedAt) {
  const lines = Array.isArray(raw.lines) ? raw.lines.filter(Boolean) : [];
  const officialSearch = raw.provider === "douyin-open-api";
  const structured = officialSearch || ["douyin-playwright", "douyin-chrome", "douyin-cli"].includes(raw.provider);
  if (!raw.itemId) return null;
  if (structured ? !raw.title : lines.length < 5 || !/^\d{1,2}:\d{2}$/.test(lines[0])) return null;
  const title = raw.title || lines[2];
  const author = raw.author || String(lines[3] || "").replace(/^@/, "");
  const publishedLabel = raw.publishedLabel || String(lines[4] || "").replace(/^[·\s]+/, "");
  const itemId = String(raw.itemId);
  return {
    id: `douyin-${itemId}`,
    externalId: itemId,
    platform: "douyin",
    author,
    title,
    url: raw.url || `https://www.douyin.com/video/${itemId}`,
    profileUrl: raw.profileUrl || "",
    cover: raw.cover || "",
    duration: raw.duration || lines[0] || "",
    mediaType: raw.mediaType || "short-video",
    publishedAt: raw.publishedAt || parsePlatformDate(publishedLabel, collectedAt),
    publishedLabel,
    collectedAt: collectedAt.toISOString(),
    firstVisibleAt: raw.firstVisibleAt || "",
    followers: parseCount(raw.followers),
    works: parseCount(raw.works),
    metrics: {
      views: parseCount(raw.views),
      likes: parseCount(raw.likes ?? lines[1]),
      comments: parseCount(raw.comments),
      saves: parseCount(raw.saves),
      shares: parseCount(raw.shares),
    },
    signals: raw.signals || defaultSignals(),
    tags: raw.tags || [...new Set([keyword, ...hashtags(title)].filter(Boolean))],
    hook: raw.hook || String(title).split(/[#。！？]/)[0].trim(),
    transcript: raw.transcript || raw.summary || "",
    transcriptSource: structured && raw.transcript ? raw.provider : "",
    structure: raw.structure || [],
    ...collectorFields(raw, "抖音"),
    verified: true,
    confidenceNote: officialSearch
      ? "抖音视频搜索 OpenAPI，仅记录接口返回的字段"
      : raw.followers ? "已读取作品与账号公开数据" : "已读取搜索结果，账号数据待补",
    notes: raw.notes || `关键词：${keyword}`,
  };
}

function adaptXiaohongshu(raw, keyword, collectedAt) {
  const lines = Array.isArray(raw.lines) ? raw.lines.filter(Boolean) : [];
  const title = raw.title || lines[0] || "";
  if (!title || !raw.url) return null;
  const titleIndex = lines.indexOf(title);
  const author = raw.author || lines[titleIndex + 1] || "";
  const publishedLabel = raw.publishedLabel || lines[titleIndex + 2] || "";
  const likes = raw.likes ?? lines[titleIndex + 3];
  const noteId =
    raw.noteId ||
    String(raw.url).match(/\/(?:search_result|explore)\/([^?]+)/)?.[1] ||
    String(raw.url).match(/\/user\/profile\/[^/]+\/([^?]+)/)?.[1] ||
    "";
  if (!noteId) return null;
  return {
    id: `xiaohongshu-${noteId}`,
    externalId: noteId,
    platform: "xiaohongshu",
    author,
    title,
    url: raw.url,
    profileUrl: raw.profileUrl || "",
    cover: raw.cover || "",
    duration: raw.duration || "",
    mediaType:
      raw.mediaType ||
      (raw.isVideo === true || raw.duration ? "short-video" : raw.isVideo === false ? "image-text" : "unknown"),
    publishedAt: raw.publishedAt || parsePlatformDate(publishedLabel, collectedAt),
    publishedLabel,
    collectedAt: collectedAt.toISOString(),
    firstVisibleAt: raw.firstVisibleAt || "",
    followers: parseCount(raw.followers),
    works: parseCount(raw.works),
    metrics: {
      views: parseCount(raw.views),
      likes: parseCount(likes),
      comments: parseCount(raw.comments),
      saves: parseCount(raw.saves),
      shares: parseCount(raw.shares),
    },
    signals: raw.signals || defaultSignals(),
    tags: raw.tags || [...new Set([keyword, ...hashtags(title)].filter(Boolean))],
    hook: raw.hook || String(title).split(/[#。！？]/)[0].trim(),
    transcript: raw.transcript || raw.summary || "",
    structure: raw.structure || [],
    ...collectorFields(raw, "小红书"),
    verified: true,
    confidenceNote: raw.followers ? "已读取笔记与账号公开数据" : "已读取搜索结果，账号数据待补",
    notes: raw.notes || `关键词：${keyword}`,
  };
}

function adaptKuaishou(raw, keyword, collectedAt) {
  const lines = Array.isArray(raw.lines) ? raw.lines.filter(Boolean) : [];
  const photoId = raw.photoId || String(raw.url || "").match(/short-video\/([^?]+)/)?.[1];
  const title = raw.title || lines.find((line) => line.length > 8) || "";
  if (!photoId || !title) return null;
  return {
    id: `kuaishou-${photoId}`,
    externalId: photoId,
    platform: "kuaishou",
    author: raw.author || "",
    title,
    url: raw.url || `https://www.kuaishou.com/short-video/${photoId}`,
    profileUrl: raw.profileUrl || "",
    cover: raw.cover || "",
    duration: raw.duration || "",
    mediaType: raw.mediaType || "short-video",
    publishedAt: raw.publishedAt || parsePlatformDate(raw.publishedLabel, collectedAt),
    publishedLabel: raw.publishedLabel || "",
    collectedAt: collectedAt.toISOString(),
    firstVisibleAt: raw.firstVisibleAt || "",
    followers: parseCount(raw.followers),
    works: parseCount(raw.works),
    metrics: {
      views: parseCount(raw.views),
      likes: parseCount(raw.likes),
      comments: parseCount(raw.comments),
      saves: parseCount(raw.saves),
      shares: parseCount(raw.shares),
    },
    signals: raw.signals || defaultSignals(),
    tags: raw.tags || [...new Set([keyword, ...hashtags(title)].filter(Boolean))],
    hook: raw.hook || String(title).split(/[#。！？]/)[0].trim(),
    transcript: raw.transcript || raw.summary || "",
    structure: raw.structure || [],
    ...collectorFields(raw, "快手"),
    verified: true,
    confidenceNote: raw.followers ? "已读取作品与账号公开数据" : "已读取搜索结果，账号数据待补",
    notes: raw.notes || `关键词：${keyword}`,
  };
}

function adaptBilibili(raw, keyword, collectedAt) {
  const lines = Array.isArray(raw.lines) ? raw.lines.filter(Boolean) : [];
  const bvid =
    raw.bvid ||
    String(raw.url || "").match(/\/video\/(BV[^/?]+)/i)?.[1] ||
    "";
  const title = raw.title || lines[3] || "";
  if (!bvid || !title) return null;
  const publishedLabel =
    raw.publishedLabel ||
    String(lines.find((line) => /(?:前|昨天|前天|\d{2}-\d{2}|\d{4}-\d{2}-\d{2})/.test(line)) || "")
      .replace(/^[·\s]+/, "")
      .trim();
  return {
    id: `bilibili-${bvid}`,
    externalId: bvid,
    platform: "bilibili",
    author: raw.author || "",
    title,
    url: raw.url || `https://www.bilibili.com/video/${bvid}/`,
    profileUrl: raw.profileUrl || "",
    cover: raw.cover || "",
    duration: raw.duration || "",
    mediaType: raw.mediaType || "long-video",
    publishedAt: raw.publishedAt || parsePlatformDate(publishedLabel, collectedAt),
    publishedLabel,
    collectedAt: collectedAt.toISOString(),
    firstVisibleAt: raw.firstVisibleAt || "",
    followers: parseCount(raw.followers),
    works: parseCount(raw.works),
    metrics: {
      views: parseCount(raw.views),
      likes: parseCount(raw.likes),
      comments: parseCount(raw.comments),
      saves: parseCount(raw.saves),
      shares: parseCount(raw.shares),
      danmaku: parseCount(raw.danmaku),
    },
    signals: raw.signals || defaultSignals(),
    tags: raw.tags || [...new Set([keyword, ...hashtags(title)].filter(Boolean))],
    hook: raw.hook || String(title).split(/[#。！？]/)[0].trim(),
    transcript: raw.transcript || raw.summary || "",
    structure: raw.structure || [],
    ...collectorFields(raw, "B站"),
    verified: true,
    confidenceNote: raw.followers ? "已读取作品与UP主公开数据" : "已读取搜索结果，账号数据待补",
    notes: raw.notes || `关键词：${keyword}`,
  };
}

export function adaptCollectorItems({
  platform,
  keyword,
  items,
  collectedAt,
  provider = "browser",
  source,
  sourceLabel,
}) {
  const timestamp = collectedAt ? new Date(collectedAt) : new Date();
  const validTimestamp = Number.isNaN(timestamp.getTime()) ? new Date() : timestamp;
  const adapters = {
    douyin: adaptDouyin,
    xiaohongshu: adaptXiaohongshu,
    kuaishou: adaptKuaishou,
    bilibili: adaptBilibili,
  };
  const adapter = adapters[platform];
  if (!adapter) return [];
  return (Array.isArray(items) ? items : [])
    .map((item) =>
      adapter(
        {
          ...item,
          provider: item.provider || provider,
          source: item.source || source,
          sourceLabel: item.sourceLabel || sourceLabel,
        },
        keyword,
        validTimestamp,
      ),
    )
    .filter(Boolean);
}

export function mergeCollectedCandidates(current, incoming) {
  const map = new Map();
  for (const item of current) map.set(`${item.platform}:${item.externalId || item.id}`, item);
  let inserted = 0;
  let updated = 0;
  for (const item of incoming) {
    const key = `${item.platform}:${item.externalId || item.id}`;
    const previous = map.get(key);
    if (previous) {
      updated += 1;
      map.set(key, {
        ...previous,
        ...item,
        signals:
          previous.signals && isDefaultSignals(item.signals)
            ? previous.signals
            : item.signals || previous.signals,
        transcript: item.transcript || previous.transcript,
        transcriptSource: item.transcript ? item.transcriptSource : previous.transcriptSource,
        structure: item.structure?.length ? item.structure : previous.structure,
        firstVisibleAt: item.firstVisibleAt || previous.firstVisibleAt,
        works: item.works ?? previous.works,
        followers: item.followers ?? previous.followers,
        publishedAt: item.publishedAt || previous.publishedAt || null,
        publishedLabel: item.publishedLabel || previous.publishedLabel || "",
        cover: item.cover || previous.cover,
        duration: item.duration || previous.duration,
        author: item.author || previous.author,
        profileUrl: item.profileUrl || previous.profileUrl,
        metrics: {
          ...previous.metrics,
          ...Object.fromEntries(Object.entries(item.metrics || {}).filter(([, value]) => value != null)),
        },
        tags: [...new Set([...(previous.tags || []), ...(item.tags || [])])],
      });
    } else {
      inserted += 1;
      map.set(key, item);
    }
  }
  const items = [...map.values()]
    .sort((a, b) => new Date(b.restoredAt || b.collectedAt || b.publishedAt || 0) - new Date(a.restoredAt || a.collectedAt || a.publishedAt || 0));
  return { items, inserted, updated };
}

export function updateCollectorState(state, event) {
  const now = event.collectedAt || new Date().toISOString();
  const platforms = { ...(state.platforms || {}) };
  const previous = platforms[event.platform] || {};
  const isDetailUpdate = String(event.keyword || "").includes("详情补全");
  platforms[event.platform] = {
    ...previous,
    status: event.ok ? "connected" : event.authRequired ? "auth-required" : "error",
    lastAttemptAt: now,
    lastSuccessAt: event.ok ? now : platforms[event.platform]?.lastSuccessAt || null,
    lastError: event.ok ? "" : event.error || "采集失败",
    lastKeyword: isDetailUpdate ? previous.lastKeyword || event.keyword : event.keyword || "",
    lastProvider: event.provider || previous.lastProvider || "browser",
    lastItems: isDetailUpdate
      ? Math.max(previous.lastItems || 0, event.count || 0)
      : event.count || 0,
  };
  const run = {
    id: `run-${Date.now()}-${event.platform}`,
    platform: event.platform,
    provider: event.provider || "browser",
    keyword: event.keyword || "",
    ok: Boolean(event.ok),
    authRequired: Boolean(event.authRequired),
    count: event.count || 0,
    inserted: event.inserted || 0,
    updated: event.updated || 0,
    error: event.error || "",
    collectedAt: now,
  };
  return {
    ...state,
    lastRunAt: now,
    platforms,
    runs: [run, ...(state.runs || [])],
  };
}

export { parseCount, parsePlatformDate };
