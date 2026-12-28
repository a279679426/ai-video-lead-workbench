const PLATFORM_LABELS = {
  douyin: "抖音",
  xiaohongshu: "小红书",
  kuaishou: "快手",
  bilibili: "B站",
};

const PROVIDERS = {
  "douyin-chrome": {
    id: "douyin-chrome", label: "Chrome 当前页面采集", source: "live-browser",
    status: "available-with-limits", suitableFor: "用户在现有 Chrome 页面选取的抖音可见数据",
    limitations: "由用户在当前页面发起",
  },
  "douyin-playwright": {
    id: "douyin-playwright", label: "Chrome 网页采集", source: "live-browser",
    status: "available-with-limits", suitableFor: "抖音网页可见数据",
    limitations: "取决于登录和页面展示状态",
  },
  "douyin-cli": {
    id: "douyin-cli", label: "抖音官方 CLI", source: "official-api",
    status: "available-with-limits", suitableFor: "同步自己的作品和收藏",
    limitations: "需要扫码授权",
  },
  "douyin-open-api": {
    id: "douyin-open-api",
    label: "抖音视频搜索 OpenAPI",
    source: "official-api",
    status: "authorization-required",
    suitableFor: "按关键词发现抖音视频及可用的作品文本",
    limitations: "需开通视频垂搜权限，搜索结果的互动与作者字段以接口实际返回为准",
  },
  browser: {
    id: "browser",
    label: "登录态浏览器实采",
    source: "live-browser",
    status: "active",
    suitableFor: "当前MVP验证、公开搜索结果与详情复核",
    limitations: "依赖登录态和页面结构，不适合直接作为多租户SaaS的唯一数据源",
  },
  "official-api": {
    id: "official-api",
    label: "平台官方API",
    source: "official-api",
    status: "available-with-limits",
    suitableFor: "授权账号自己的作品、发布与账号数据",
    limitations: "不能覆盖雷达所需的通用全站竞品发现",
  },
  "licensed-api": {
    id: "licensed-api",
    label: "合规数据服务API",
    source: "licensed-api",
    status: "not-configured",
    suitableFor: "付费版网站或软件的规模化行业检索",
    limitations: "需要采购、核验数据授权、计费方式和服务稳定性",
  },
  import: {
    id: "import",
    label: "人工导入",
    source: "manual",
    status: "active",
    suitableFor: "链接补录、客户自有清单和异常兜底",
    limitations: "不自动发现新内容",
  },
};

export function platformSearchUrl(platform, query) {
  const encoded = encodeURIComponent(query);
  if (platform === "douyin") return `https://www.douyin.com/search/${encoded}?type=general`;
  if (platform === "xiaohongshu") {
    return `https://www.xiaohongshu.com/search_result?keyword=${encoded}&source=web_search_result_notes`;
  }
  if (platform === "kuaishou") {
    return `https://www.kuaishou.com/search/video?searchKey=${encoded}`;
  }
  if (platform === "bilibili") {
    return `https://search.bilibili.com/all?keyword=${encoded}&order=pubdate`;
  }
  return "";
}

export function resolveCollectorSource(provider = "browser", overrides = {}) {
  const item = PROVIDERS[provider] || PROVIDERS.browser;
  return {
    provider: item.id,
    providerLabel: item.label,
    source: overrides.source || item.source,
    sourceLabel: overrides.sourceLabel || item.label,
  };
}

export function collectorProviderCatalog({ douyinConfigured = false } = {}) {
  return {
    providers: Object.values(PROVIDERS).map((item) =>
      item.id === "douyin-open-api"
        ? { ...item, status: douyinConfigured ? "configured" : "authorization-required" }
        : item,
    ),
    platforms: Object.entries(PLATFORM_LABELS).map(([id, label]) => ({
      id,
      label,
      searchUrlTemplate: platformSearchUrl(id, "{关键词}"),
      currentProvider: id === "douyin" ? "douyin-open-api" : "browser",
    })),
  };
}

export function isLiveCollectorSource(source) {
  return ["live-browser", "official-api", "licensed-api", "public-search"].includes(source);
}
