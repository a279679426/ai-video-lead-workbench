const PLATFORM_LABELS = {
  douyin: "抖音",
  xiaohongshu: "小红书",
  kuaishou: "快手",
  bilibili: "B站",
};

function timestamp(value, fallback = 0) {
  if (!value) return fallback;
  const result = new Date(value).getTime();
  return Number.isFinite(result) ? result : fallback;
}

function knownNumber(value) {
  const number = Number(value);
  return value === null || value === undefined || value === "" || !Number.isFinite(number)
    ? null
    : number;
}

function accountKey(item) {
  return `${item.platform}:${item.profileUrl || String(item.author || "").trim().toLowerCase()}`;
}

function isWatched(account, watchAccounts) {
  const author = account.author.trim().toLowerCase();
  const profileUrl = account.profileUrl.trim();
  return watchAccounts.some((value) => {
    const target = String(value || "").trim();
    if (!target) return false;
    return target === profileUrl || target.toLowerCase() === author;
  });
}

function platformFromUrl(value) {
  const source = String(value || "");
  if (source.includes("douyin.com")) return "douyin";
  if (source.includes("xiaohongshu.com")) return "xiaohongshu";
  if (source.includes("kuaishou.com")) return "kuaishou";
  if (source.includes("bilibili.com")) return "bilibili";
  return "unknown";
}

export function buildAccountReport(items, config, now = new Date()) {
  const groups = new Map();
  const minimumFitScore = Number(config?.thresholds?.minFitScore ?? 0);
  for (const item of items || []) {
    if (!item?.platform || !item?.author) continue;
    if (item.mediaCompatible === false || Number(item.score || 0) < minimumFitScore) continue;
    const key = accountKey(item);
    const account = groups.get(key) || {
      id: key,
      platform: item.platform,
      platformLabel: PLATFORM_LABELS[item.platform] || item.platform,
      author: item.author,
      profileUrl: item.profileUrl || "",
      followers: null,
      works: null,
      firstSeenAt: item.collectedAt || item.publishedAt,
      lastSeenAt: item.collectedAt || item.publishedAt,
      posts: [],
    };
    account.profileUrl ||= item.profileUrl || "";
    const followers = knownNumber(item.followers);
    const works = knownNumber(item.works);
    if (followers !== null) account.followers = Math.max(account.followers ?? 0, followers);
    if (works !== null) account.works = Math.max(account.works ?? 0, works);
    const seenAt = item.collectedAt || item.publishedAt;
    if (timestamp(seenAt, Infinity) < timestamp(account.firstSeenAt, Infinity)) account.firstSeenAt = seenAt;
    if (timestamp(seenAt) > timestamp(account.lastSeenAt)) account.lastSeenAt = seenAt;
    account.posts.push({
      id: item.id,
      title: item.title,
      url: item.url,
      publishedAt: item.publishedAt,
      publishedLabel: item.publishedLabel,
      score: item.score,
      action: item.action,
      metrics: item.metrics,
      mediaType: item.mediaType,
      mediaTypeLabel: item.mediaTypeLabel,
      mediaCompatible: item.mediaCompatible,
    });
    groups.set(key, account);
  }

  const watchAccounts = Array.isArray(config?.watchAccounts) ? config.watchAccounts : [];
  const referenceAccounts = Array.isArray(config?.referenceAccounts) ? config.referenceAccounts : [];
  for (const target of [...new Set([...referenceAccounts, ...watchAccounts])]) {
    const normalized = String(target || "").trim();
    if (!normalized) continue;
    const exists = [...groups.values()].some(
      (account) =>
        account.profileUrl === normalized ||
        account.author.trim().toLowerCase() === normalized.toLowerCase(),
    );
    if (exists) continue;
    const profileUrl = /^https?:\/\//.test(normalized) ? normalized : "";
    const platform = platformFromUrl(profileUrl);
    groups.set(`${platform}:${normalized.toLowerCase()}`, {
      id: `${platform}:${normalized.toLowerCase()}`,
      platform,
      platformLabel: PLATFORM_LABELS[platform] || "平台待识别",
      author: profileUrl ? "待读取账号名称" : normalized,
      profileUrl,
      followers: null,
      works: null,
      firstSeenAt: "",
      lastSeenAt: "",
      posts: [],
      referenceSeed: referenceAccounts.includes(target),
    });
  }

  const accounts = [...groups.values()]
    .map((account) => {
      const posts = account.posts
        .sort((a, b) => timestamp(b.publishedAt) - timestamp(a.publishedAt));
      let newPosts24h = 0;
      let posts7d = 0;
      for (const post of posts) {
        const age = now.getTime() - timestamp(post.publishedAt, Infinity);
        if (age < 0) continue;
        if (age <= 24 * 3_600_000) newPosts24h++;
        if (age <= 7 * 24 * 3_600_000) posts7d++;
      }
      const matchedPosts = posts.filter((post) => post.mediaCompatible !== false);
      const bestPost = matchedPosts.reduce((best, post) =>
        !best || Number(post.score || 0) > Number(best.score || 0) ? post : best, null);
      const watched = isWatched(account, watchAccounts);
      const monitoringReady = Boolean(account.profileUrl);
      return {
        ...account,
        posts: posts.slice(0, 20),
        watched,
        monitoringReady,
        newPosts24h,
        posts7d,
        matchedPosts: matchedPosts.length,
        lastPostAt: posts[0]?.publishedAt || "",
        bestScore: Number(bestPost?.score || 0),
        bestPost: bestPost || null,
        recentPosts: posts.slice(0, 5),
        status: watched
          ? monitoringReady
            ? "已监控"
            : "监控待补链接"
          : account.referenceSeed && !monitoringReady
            ? "对标待解析"
          : posts.length > 0 && matchedPosts.length === 0
            ? "形式不匹配"
          : monitoringReady
            ? "可加入监控"
            : "待补主页链接",
      };
    })
    .sort(
      (a, b) =>
        Number(b.watched) - Number(a.watched) ||
        b.matchedPosts - a.matchedPosts ||
        b.newPosts24h - a.newPosts24h ||
        b.bestScore - a.bestScore ||
        timestamp(b.lastPostAt) - timestamp(a.lastPostAt),
    );

  return {
    generatedAt: now.toISOString(),
    summary: {
      discovered: accounts.length,
      watched: accounts.filter((item) => item.watched).length,
      updated24h: accounts.filter((item) => item.newPosts24h > 0).length,
      monitoringReady: accounts.filter((item) => item.monitoringReady).length,
      referencePending: accounts.filter((item) => item.referenceSeed && !item.monitoringReady).length,
    },
    accounts,
  };
}
