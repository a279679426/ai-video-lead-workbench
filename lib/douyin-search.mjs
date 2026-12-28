const douyinOrigin = "https://open.douyin.com";
const tokenEndpoint = `${douyinOrigin}/oauth/client_token/`;
const searchEndpoint = `${douyinOrigin}/dy_open_api/v1/search/video/`;
const DEFAULT_PAGE_SIZE = 10;

export class DouyinSearchError extends Error {
  constructor(message, status = 502, { code, authRequired = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.authRequired = authRequired;
  }
}

function normalizeVideo(video) {
  // Douyin IDs exceed JavaScript's safe integer range and are documented as strings.
  const id = video?.item_id;
  const title = typeof video?.title === "string" ? video.title.trim() : "";
  if (typeof id !== "string" || !/^\d{10,25}$/.test(id) || !title) return null;
  const timestamp = Number(video.create_time);
  const publishedAt = timestamp > 0 && timestamp < 10_000_000_000
    ? new Date(timestamp * 1000).toISOString()
    : null;
  const statistics = video.statistics || {};
  return {
    itemId: id,
    title,
    author: video.nickname || "",
    url: `https://www.douyin.com/video/${id}`,
    cover: typeof video.cover === "string" && /^https:\/\//i.test(video.cover) ? video.cover : "",
    publishedAt,
    likes: statistics.digg_count,
    comments: statistics.comment_count,
    saves: statistics.collect_count,
    shares: statistics.share_count,
    views: statistics.play_count,
    transcript: typeof video.high_quality_text === "string" ? video.high_quality_text.trim() : "",
  };
}

export function douyinSearchPlan(config, now = new Date()) {
  const day = Math.floor((now.getTime() + 8 * 3_600_000) / 86_400_000);
  const todayHours = Math.min(168, Math.max(6, Number(config.searchWindows?.today?.hours) || 48));
  const recentHours = 24 * Math.min(365, Math.max(30, Number(config.searchWindows?.recent?.days) || 180));
  const uniqueKeywords = (list) => [...new Set(
    (Array.isArray(list) ? list : [])
      .filter((word) => typeof word === "string")
      .map((word) => word.trim().slice(0, 100))
      .filter(Boolean),
  )];
  const rotate = (words, count) =>
    words.slice(0, Math.min(count, words.length)).map((_, index) => words[(day + index) % words.length]);
  const [core, ...otherToday] = uniqueKeywords(config.todayKeywords);
  return [
    ...[core, ...rotate(otherToday, 2)].filter(Boolean).map((keyword) => ({
      keyword, label: `今日·${keyword}`, hours: todayHours, sortType: 2,
    })),
    ...rotate(uniqueKeywords(config.recentKeywords), 2).map((keyword) => ({
      keyword, label: `近期·${keyword}`, hours: recentHours, sortType: 1,
    })),
  ];
}

export function createDouyinSearchClient(env, { fetchImpl = fetch } = {}) {
  const key = String(env.DOUYIN_SEARCH_CLIENT_KEY || "").trim();
  const secret = String(env.DOUYIN_SEARCH_CLIENT_SECRET || "").trim();
  const deviceId = String(env.DOUYIN_SEARCH_DEVICE_ID || "").trim();
  const validDeviceId = /^[1-9]\d{0,18}$/.test(deviceId) && BigInt(deviceId) <= 9223372036854775807n;
  const configured = Boolean(key && secret && validDeviceId);
  let token;
  let tokenRequest;

  async function request(url, options) {
    let response;
    try {
      response = await fetchImpl(url, { ...options, redirect: "error", signal: AbortSignal.timeout(12_000) });
    } catch {
      throw new DouyinSearchError("连接抖音开放平台失败，请稍后重试。");
    }
    if (!response.ok) {
      throw new DouyinSearchError(`抖音开放平台请求失败（HTTP ${response.status}）。`);
    }
    try {
      return await response.json();
    } catch {
      throw new DouyinSearchError("抖音开放平台返回了无法识别的数据。");
    }
  }

  async function getToken() {
    if (token && token.expiresAt > Date.now()) return token.value;
    tokenRequest ??= (async () => {
      const payload = await request(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_key: key, client_secret: secret, grant_type: "client_credential" }),
      });
      const data = payload?.data;
      if (Number(data?.error_code) !== 0 || !data?.access_token) {
        throw new DouyinSearchError("抖音应用认证失败，请检查开放平台应用凭证。", 424, { authRequired: true });
      }
      const lifetime = Number(data.expires_in) || 7200;
      token = { value: data.access_token, expiresAt: Date.now() + Math.max(0, lifetime - 60) * 1000 };
      return token.value;
    })().finally(() => { tokenRequest = undefined; });
    return tokenRequest;
  }

  async function search({ keyword, hours, sortType }, now = new Date()) {
    if (!configured) {
      throw new DouyinSearchError("待配置抖音视频搜索 OpenAPI 的应用凭证和设备 ID。", 424, { authRequired: true });
    }
    const url = new URL(searchEndpoint);
    const publishTime = [1, 7, 180].find((days) => days * 24 >= hours) || 0;
    url.search = new URLSearchParams({
      device_id: deviceId,
      keyword,
      sort_type: String(sortType),
      publish_time: String(publishTime),
      cursor: "0",
      count: String(DEFAULT_PAGE_SIZE),
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const accessToken = await getToken();
      const payload = await request(url, {
        method: "GET",
        headers: { "Content-Type": "application/json", "access-token": accessToken },
      });
      const codes = [payload?.err_no, payload?.data?.err_no].map(Number);
      const code = codes.find((value) => Number.isFinite(value) && value !== 0);
      if ([28001003, 28001008].includes(code) && attempt === 0) {
        if (token?.value === accessToken) token = undefined;
        continue;
      }
      if (code) {
        const authRequired = [28001003, 28001008, 28001014, 28001016, 28001018, 28001019].includes(code);
        const message = authRequired
          ? "抖音未授予当前应用视频垂搜权限，或应用凭证已失效。"
          : code === 28003017 ? "抖音视频搜索额度已用完。" : `抖音视频搜索失败（${code}）。`;
        throw new DouyinSearchError(message, authRequired ? 424 : 502, { code, authRequired });
      }
      const videos = payload?.data?.data?.video_list;
      if (!codes.includes(0) || !Array.isArray(videos)) {
        throw new DouyinSearchError("抖音视频搜索返回的数据格式不符。");
      }
      const cutoff = now.getTime() - hours * 3_600_000;
      return videos.map(normalizeVideo).filter((item) =>
        item && (!item.publishedAt || Date.parse(item.publishedAt) >= cutoff),
      );
    }
  }

  return { configured, search };
}
