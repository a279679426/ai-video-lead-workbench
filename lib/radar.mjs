import { publicationTime } from "./collector.mjs";
import { isLiveCollectorSource } from "./providers.mjs";

const PLATFORM_LABELS = {
  douyin: "抖音",
  xiaohongshu: "小红书",
  kuaishou: "快手",
  bilibili: "B站",
};

const PLATFORM_METRICS = {
  douyin: ["views", "likes", "comments", "shares"],
  xiaohongshu: ["likes", "comments", "saves"],
  kuaishou: ["views", "likes", "comments"],
  bilibili: ["views", "danmaku"],
};

const MEDIA_TYPE_LABELS = {
  "short-video": "短视频",
  "image-text": "图文",
  "long-video": "长视频",
  unknown: "形式待核验",
};

function clamp(value, min = 0, max = 100) {
  return Math.min(max, Math.max(min, value));
}

function hoursSince(iso, now = new Date()) {
  const timestamp = new Date(iso).getTime();
  if (!iso || !Number.isFinite(timestamp)) return Infinity;
  return timestamp > now.getTime() ? Infinity : (now.getTime() - timestamp) / 3_600_000;
}

function metricCoverage(candidate) {
  const expected = PLATFORM_METRICS[candidate.platform] || [];
  const metrics = candidate.metrics || {};
  const visible = expected.filter((key) => {
    const value = metrics[key];
    return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  }).length;
  return expected.length ? visible / expected.length : 0;
}

function hasRecommendationEvidence(item) {
  if (item.mediaCompatible === false) return false;
  if (item.confidence === "低" || Number(item.dataCoverage || 0) < 0.45) return false;
  const metrics = item.metrics || {};
  const known = (key) => {
    const value = metrics[key];
    return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  };
  if (item.platform === "xiaohongshu") {
    return Number(metrics.likes) > 0 && (known("comments") || known("saves"));
  }
  if (item.platform === "bilibili") {
    return Number(metrics.views) > 0 && known("danmaku");
  }
  if (item.platform === "kuaishou") {
    return Number(metrics.likes) > 0 && (known("comments") || known("views"));
  }
  return Number(metrics.likes) > 0 && (known("comments") || known("shares") || known("views"));
}

function freshnessScore(hours) {
  if (hours <= 12) return 15;
  if (hours <= 24) return 13;
  if (hours <= 48) return 10;
  if (hours <= 72) return 7;
  if (hours <= 168) return 3;
  return 0;
}

function durationSeconds(value) {
  const parts = String(value || "")
    .split(":")
    .map(Number);
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function inferMediaType(candidate) {
  if (candidate.mediaType) return candidate.mediaType;
  if (candidate.platform === "bilibili") return "long-video";
  if (candidate.platform === "douyin" || candidate.platform === "kuaishou") {
    return "short-video";
  }
  if (candidate.platform === "xiaohongshu" && candidate.duration) return "short-video";
  return "unknown";
}

function mediaCompatibility(mediaType, config = {}) {
  const preferred = config.accountProfile?.mediaTypes;
  if (!Array.isArray(preferred) || preferred.length === 0 || mediaType === "unknown") {
    return null;
  }
  return preferred.includes(mediaType);
}

function isShootEligible(item) {
  if (item.confidence === "低") return false;
  if (item.mediaCompatible === false) return false;
  if (!hasRecommendationEvidence(item)) return false;
  if (item.platform !== "bilibili") return true;
  const seconds = durationSeconds(item.duration);
  return seconds === null || seconds <= 5 * 60;
}

function anomalyScore(candidate) {
  const followers = Number(candidate.followers);
  if (!Number.isFinite(followers) || followers <= 0) return 0;
  const metrics = candidate.metrics || {};
  const likes = Number(metrics.likes) || 0;
  const comments = Number(metrics.comments) || 0;
  const saves = Number(metrics.saves) || 0;
  const shares = Number(metrics.shares) || 0;
  const views = Number(metrics.views) || 0;
  const engagementRatio = (likes + comments * 3 + saves * 2 + shares * 2) / followers;
  const viewRatio = views ? views / followers : 0;
  return clamp(Math.round(engagementRatio * 28 + Math.min(viewRatio, 12) * 1.2), 0, 25);
}

export function scoreCandidate(candidate, now = new Date(), config = {}) {
  const publishedAt = publicationTime(candidate);
  const hours = hoursSince(publishedAt, now);
  const mediaType = inferMediaType(candidate);
  const mediaCompatible = mediaCompatibility(mediaType, config);
  const audience = clamp(Number(candidate.signals?.audienceFit ?? 60), 0, 100);
  const offer = clamp(Number(candidate.signals?.offerFit ?? 55), 0, 100);
  const format = clamp(Number(candidate.signals?.formatFit ?? 70), 0, 100);
  const feasibility = clamp(Number(candidate.signals?.feasibility ?? 75), 0, 100);
  const anomaly = anomalyScore(candidate);
  const freshness = freshnessScore(hours);
  const total = Math.round(
    audience * 0.25 +
    offer * 0.15 +
    format * 0.1 +
    feasibility * 0.1 +
    anomaly +
    freshness,
  );
  const followers = Number(candidate.followers) || 0;
  const works = Number(candidate.works) || 0;
  const likes = Number(candidate.metrics?.likes) || 0;
  const views = Number(candidate.metrics?.views) || 0;
  const lowFollowerViral =
    followers > 0 &&
    followers <= 50_000 &&
    (likes / followers >= 0.12 || (views > 0 && views / followers >= 3));
  const suspectedNew =
    Boolean(candidate.firstVisibleAt) &&
    hoursSince(candidate.firstVisibleAt, now) <= 45 * 24 &&
    works > 0 &&
    works <= 35;
  const coverage = metricCoverage(candidate);
  const confidence = coverage >= 0.75 ? "高" : coverage >= 0.45 ? "中" : "低";
  const action = total >= 82 ? "今天拍" : total >= 68 ? "继续观察" : "暂不跟";

  return {
    ...candidate,
    publishedAt,
    platformLabel: PLATFORM_LABELS[candidate.platform] || candidate.platform,
    score: clamp(total),
    action,
    confidence,
    dataCoverage: Number(coverage.toFixed(2)),
    hoursAgo: Number.isFinite(hours) ? hours : null,
    mediaType,
    mediaTypeLabel: MEDIA_TYPE_LABELS[mediaType] || mediaType,
    mediaCompatible,
    labels: [
      ...(lowFollowerViral ? ["低粉爆款"] : []),
      ...(suspectedNew ? ["疑似新起号"] : []),
      ...(hours <= 24 ? ["24h新内容"] : []),
      ...(coverage < 0.45 ? ["数据不足"] : []),
      ...(mediaCompatible === false ? ["形式不匹配"] : []),
      ...(mediaType === "unknown" ? ["形式待核验"] : []),
      ...(candidate.platform === "kuaishou" ? ["实验源"] : []),
      ...(candidate.platform === "bilibili" ? ["长内容信号"] : []),
    ],
    scoreDetail: {
      audience: Math.round(audience * 0.25),
      offer: Math.round(offer * 0.15),
      format: Math.round(format * 0.1),
      feasibility: Math.round(feasibility * 0.1),
      anomaly,
      freshness,
    },
    ratios: {
      likesPerFollower: followers && candidate.metrics?.likes != null ? Number((likes / followers).toFixed(2)) : null,
      viewsPerFollower: followers && candidate.metrics?.views != null ? Number((views / followers).toFixed(1)) : null,
    },
  };
}

function topicTrends(items) {
  const counts = new Map();
  for (const item of items) {
    for (const tag of item.tags || []) {
      if (/^(今日|近期)·/.test(tag)) continue;
      const current = counts.get(tag) || { name: tag, count: 0, score: 0 };
      current.count += 1;
      current.score += item.score;
      counts.set(tag, current);
    }
  }
  return [...counts.values()]
    .map((item) => ({
      ...item,
      heat: Math.round(item.score / item.count),
      direction: item.count >= 3 ? "上升" : item.count === 2 ? "活跃" : "新出现",
    }))
    .sort((a, b) => b.count - a.count || b.heat - a.heat)
    .slice(0, 6);
}

export function buildDailyReport(candidates, config, now = new Date()) {
  const enabled = new Set(
    Object.entries(config.platforms || {})
      .filter(([, value]) => value.enabled)
      .map(([key]) => key),
  );
  const enabledCandidates = candidates.filter((item) => enabled.has(item.platform));
  const liveCandidates = enabledCandidates.filter((item) => isLiveCollectorSource(item.source));
  const sourceCandidates = liveCandidates.length >= 5
    ? enabledCandidates.filter((item) => item.source !== "demo")
    : enabledCandidates;
  const scoredItems = sourceCandidates
    .map((item) => scoreCandidate(item, now, config))
    .sort((a, b) => b.score - a.score);
  const todayHours = Number(config.searchWindows?.today?.hours) || 48;
  const recentDays = Number(config.searchWindows?.recent?.days) || 180;
  const minimumFitScore = Number(config.thresholds?.minFitScore) || 68;
  const todayCandidates = scoredItems.filter((item) => item.hoursAgo != null && item.hoursAgo <= todayHours);
  const freshPriority = todayCandidates.filter(
    (item) => item.score >= 65 && isShootEligible(item),
  );
  const shootIds = new Set(freshPriority.slice(0, 3).map((item) => item.id));
  const items = scoredItems.map((item) => ({
    ...item,
    baseAction: item.action,
    recommendationReady: hasRecommendationEvidence(item),
    action: item.mediaCompatible === false
      ? "暂不跟"
      : shootIds.has(item.id)
      ? "今天拍"
      : item.confidence === "低" && item.score >= 50
        ? "待核验"
      : item.score >= 68
        ? "继续观察"
        : "暂不跟",
  }));
  const shootNow = items.filter((item) => item.action === "今天拍");
  const observe = items.filter((item) => item.action === "继续观察").slice(0, 5);
  const todayItems = items.filter((item) => item.hoursAgo != null && item.hoursAgo <= todayHours);
  const recentItems = items.filter((item) => item.hoursAgo != null && item.hoursAgo <= recentDays * 24);
  const currentMatchItems = items.filter(
    (item) => item.mediaCompatible !== false && item.score >= minimumFitScore,
  );
  const currentTodayItems = currentMatchItems.filter((item) => item.hoursAgo != null && item.hoursAgo <= todayHours);
  const currentRecentItems = currentMatchItems.filter(
    (item) => item.hoursAgo != null && item.hoursAgo <= recentDays * 24,
  );
  const featuredToday = [
    ...todayItems.filter((item) => item.recommendationReady && item.score >= minimumFitScore && item.action === "今天拍"),
    ...todayItems.filter((item) => item.recommendationReady && item.score >= minimumFitScore && item.action === "继续观察"),
  ].slice(0, 6);
  const featuredRecent = recentItems
    .filter(
      (item) =>
        item.mediaCompatible !== false &&
        item.recommendationReady &&
        item.score >= minimumFitScore,
    )
    .slice(0, 6)
    .map((item) => ({
      ...item,
      displayAction: item.score >= 68 ? "优先借鉴" : "结构参考",
    }));
  const suspectedNew = currentMatchItems
    .filter((item) => item.labels.includes("疑似新起号"))
    .slice(0, 5);
  const lowFollowerViral = currentMatchItems.filter((item) =>
    item.labels.includes("低粉爆款"),
  );

  return {
    generatedAt: now.toISOString(),
    status: liveCandidates.length >= 5 ? "live-platform" : "sample-and-import",
    statusLabel:
      liveCandidates.length >= 5
        ? `平台实采 · ${liveCandidates.length}条`
        : `线索池 · ${sourceCandidates.length}条`,
    sourceSummary: {
      live: liveCandidates.length,
      manual: enabledCandidates.filter((item) => item.source === "manual").length,
      demo: enabledCandidates.filter((item) => item.source === "demo").length,
    },
    nextReportAt: config.schedule?.reportAt || "08:00",
    summary: {
      scanned: items.length,
      lowFollowerViral: lowFollowerViral.length,
      suspectedNew: suspectedNew.length,
      highFit: currentMatchItems.filter((item) => item.score >= 75).length,
      shootNow: shootNow.length,
      todaySignals: currentTodayItems.length,
      recentSignals: currentRecentItems.length,
      currentMatches: currentMatchItems.length,
      featured: featuredRecent.length,
    },
    featured: featuredRecent,
    featuredRecent,
    featuredToday,
    todayItems,
    recentItems,
    searchWindows: {
      todayHours,
      recentDays,
    },
    minimumFitScore,
    shootNow,
    observe,
    suspectedNew,
    trends: topicTrends(currentMatchItems),
    items,
  };
}

export function normalizeCandidate(input) {
  const now = new Date();
  const visibleNumber = (value) =>
    value == null || String(value).trim() === "" || !Number.isFinite(Number(value)) ? null : Number(value);
  return {
    id: input.id || `candidate-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`,
    platform: input.platform || "douyin",
    author: String(input.author || "未命名账号").trim(),
    title: String(input.title || "未填写标题").trim(),
    url: String(input.url || "").trim(),
    cover: String(input.cover || "").trim(),
    duration: String(input.duration || "").trim(),
    mediaType: String(input.mediaType || "").trim(),
    publishedAt: input.publishedAt || null,
    collectedAt: input.collectedAt || now.toISOString(),
    firstVisibleAt: input.firstVisibleAt || "",
    followers: visibleNumber(input.followers),
    works: visibleNumber(input.works),
    metrics: {
      views: visibleNumber(input.metrics?.views),
      likes: visibleNumber(input.metrics?.likes),
      comments: visibleNumber(input.metrics?.comments),
      saves: visibleNumber(input.metrics?.saves),
      shares: visibleNumber(input.metrics?.shares),
      danmaku: visibleNumber(input.metrics?.danmaku),
    },
    signals: {
      audienceFit: visibleNumber(input.signals?.audienceFit) ?? 60,
      offerFit: visibleNumber(input.signals?.offerFit) ?? 55,
      formatFit: visibleNumber(input.signals?.formatFit) ?? 70,
      feasibility: visibleNumber(input.signals?.feasibility) ?? 75,
    },
    tags: Array.isArray(input.tags)
      ? input.tags
      : String(input.tags || "")
          .split(/[,，、\s]+/)
          .map((item) => item.trim())
          .filter(Boolean),
    hook: String(input.hook || "").trim(),
    transcript: String(input.transcript || "").trim(),
    structure: Array.isArray(input.structure) ? input.structure : [],
    source: input.source || "manual",
    sourceLabel: input.sourceLabel || "人工录入",
    collectionProvider: input.collectionProvider || "import",
    collectionProviderLabel: input.collectionProviderLabel || "人工导入",
    verified: Boolean(input.verified),
    notes: String(input.notes || "").trim(),
  };
}
