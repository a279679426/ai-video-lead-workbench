import { mountSpaces, enterSpace, scoped, spaceKey } from "./workspaces.js";
import { resolveStudioDuration } from "./studio-duration.js";
import { mountDouyinOperations } from "./douyin-operations.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const state = {
  config: null,
  report: null,
  selected: null,
  poolFilter: "matched",
  modelConfigured: false,
  collectorState: null,
  accountReport: null,
  homeWindow: "recent",
  projects: [],
  activeProject: null,
  delivery: null,
  studio: {
    result: null,
    capabilities: null,
    sourceDuration: 0,
    portraitUrl: "",
    audioUrl: "",
    cloneAudioFile: null,
    otherAudioFile: null,
    otherAudioUrl: "",
    sampleAudioUrl: "",
    cloneAudioDuration: 0,
    otherAudioDuration: 0,
    portraitDuration: 0,
    recorder: null,
    recordStream: null,
    recordChunks: [],
    recordStartedAt: 0,
    recordTimer: null,
    voiceReady: false,
  },
  videoDiagnosis: {
    file: null,
    objectUrl: "",
    meta: null,
    frames: [],
    purpose: "破播放：让更多陌生人停下来，看完前半段",
  },
};

const titles = {
  daily: ["RECOMMENDATION HOME", "根据你的账号档案，寻找真正模仿得来的内容"],
  profile: ["CREATOR PROFILE", "随时修改你的账号档案与创作边界"],
  pool: ["SIGNAL POOL", "所有线索，按“值不值得你拍”排序"],
  accounts: ["BENCHMARK CREATORS", "观察对标博主每天发了什么"],
  rewrite: ["ORIGINAL ADAPTATION", "借结构，不洗稿；把流量机制改成你的生意"],
  studio: ["AI TALKING VIDEO PIPELINE", "把雷达选题变成可制作、可核验的口播素材"],
  monitor: ["MONITORING CONTROL", "定义雷达每天看什么"],
  loop: ["FEEDBACK LOOP", "让每一次发布反向训练雷达"],
  videoDiagnosis: ["VIDEO DIAGNOSIS", "结合视频目的，诊断短视频制作问题"],
  delivery: ["CLIENT DELIVERY", "把雷达证据变成标准化客户交付"],
  operations: ["抖音运营", "找选题、看评论、做对标"],
};
let douyinOps;
const operationsShortcuts = [
  ["今日看板", "账号 实时 新作品 大屏", "overview"],
  ["评论工作台", "评论 提问 回复 草稿 待跟进 打码", "comments"],
  ["抖音赛道雷达", "搜索 关键词 Playwright 选题", "radar"],
  ["多视频对标分析", "比较 视频 评论 拆解", "bench"],
  ["大盘风向", "热点 抽样 趋势", "pulse"],
  ["抖音选题收藏", "收藏 搜索 抖音 链接", "ideas"],
  ["我的观众", "受众 评论 问题 需求", "audience"],
  ["抖音账号与连接", "Playwright Chrome 登录 CLI 收藏 粉丝 同步", "account"],
  ["抖音站内分身", "数字人 音色 人设", "avatar"],
];

function bindFeatureFinder() {
  const launch = $("#findFeature");
  const dialog = $("#featureFinder");
  const query = $("#featureQuery");
  const results = $("#featureResults");
  const original = $$(".nav-item").filter((item) => item.dataset.view !== "operations")
    .map((item) => ({ title: $("span", item).textContent.trim(), tags: titles[item.dataset.view][1], view: item.dataset.view }));
  const operations = operationsShortcuts.map(([title, tags, tab]) => ({ title, tags, view: "operations", tab }));
  const controls = $$(".space-switch [data-space-tab]").map((button, index) => ({
    title: button.textContent,
    tags: ["新建 切换 客户 工作空间", "恢复 历史记录 备份", "费用 配额 密钥 账单", "自动 采集 晨报 刷新"][index],
    button,
  }));
  const entries = [...operations, ...original, ...controls];
  function render() {
    const terms = query.value.toLowerCase().trim().split(/\s+/);
    const matches = entries.filter((item) => terms.every((term) => `${item.title} ${item.tags}`.toLowerCase().includes(term)));
    results.replaceChildren(...matches.map((item) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ops-history";
      button.textContent = item.title;
      button.addEventListener("click", () => {
        dialog.close();
        if (item.button) return item.button.click();
        switchView(item.view);
        if (item.tab) douyinOps.show(item.tab);
        if (item.view === "operations") $("#ops-title").setAttribute("tabindex", "-1");
        (item.view === "operations" ? $("#ops-title") : $("#viewTitle")).focus();
      });
      return button;
    }));
    if (!matches.length) results.textContent = "没搜到对应入口，试试「评论」「改写」或「发布」。";
  }
  function open() {
    if (dialog.open) return;
    query.value = "";
    render();
    dialog.showModal();
    query.focus();
  }
  launch.addEventListener("click", open);
  query.addEventListener("input", render);
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      open();
    }
    if (dialog.open && event.target === query && event.key === "Enter") {
      event.preventDefault();
      $("button", results)?.click();
    }
    if (dialog.open && event.target === query && event.key === "ArrowDown") {
      event.preventDefault();
      $("button", results)?.focus();
    }
  });
}

async function api(path, options = {}) {
  const isFormData = typeof FormData !== "undefined" && options.body instanceof FormData;
  const response = await fetch(scoped(path), {
    headers: isFormData ? { ...(options.headers || {}) } : { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "请求失败，请稍后再试。");
  return data;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function toast(message, type = "ok") {
  const node = $("#toast");
  node.textContent = message;
  node.className = `toast show ${type === "error" ? "error" : ""}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    node.className = "toast";
  }, 2600);
}

function setButtonLoading(button, loading, text = "处理中…") {
  if (!button) return;
  if (loading) {
    button.dataset.label = button.textContent;
    button.textContent = text;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

function formatNumber(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return "—";
  const number = Number(value);
  if (number >= 10000) return `${(number / 10000).toFixed(number >= 100000 ? 0 : 1)}万`;
  return new Intl.NumberFormat("zh-CN").format(number);
}

function publicMetricSlots(item) {
  const metrics = item.metrics || {};
  if (item.platform === "xiaohongshu") {
    return [
      ["粉丝", item.followers],
      ["点赞", metrics.likes],
      ["评论", metrics.comments],
      ["收藏", metrics.saves],
    ];
  }
  if (item.platform === "bilibili") {
    return [
      ["粉丝", item.followers],
      ["播放", metrics.views],
      ["点赞", metrics.likes],
      ["弹幕", metrics.danmaku],
    ];
  }
  return [
    ["粉丝", item.followers],
    ["点赞", metrics.likes],
    ["评论", metrics.comments],
    ["分享", metrics.shares],
  ];
}

function metricAvailabilityNote(platform) {
  if (platform === "xiaohongshu") return "竞品阅读/播放通常不公开";
  if (platform === "bilibili") return "播放公开，互动详情可继续补全";
  if (platform === "kuaishou") return "竞品播放通常不公开";
  return "竞品播放通常不公开";
}

function formatTime(value) {
  if (value == null || value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--";
  return new Intl.DateTimeFormat("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    month: "2-digit",
    day: "2-digit",
    hour12: false,
  }).format(date);
}

function platformMark(platform) {
  if (platform === "xiaohongshu") return "红";
  if (platform === "kuaishou") return "快";
  if (platform === "bilibili") return "B";
  if (platform === "unknown") return "?";
  return "抖";
}

function actionClass(action) {
  if (action === "今天拍" || action === "优先借鉴") return "";
  if (action === "继续观察") return "observe";
  if (action === "待核验") return "verify";
  return "skip";
}

function ageLabel(hours) {
  if (hours == null) return "发布时间待核验";
  const value = Number(hours);
  if (value < 48) return `${Math.round(value)}小时前`;
  if (value < 24 * 60) return `${Math.round(value / 24)}天前`;
  return `${Math.round(value / 24 / 30)}个月前`;
}

function renderLabels(item) {
  const labels = item.labels || [];
  return labels
    .map((label) => `<span class="label ${label.includes("爆款") ? "hot" : ""}">${escapeHtml(label)}</span>`)
    .join("");
}

function webHref(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? escapeHtml(url.href) : "";
  } catch {
    return "";
  }
}

function candidateCard(item) {
  const href = webHref(item.url);
  const displayAction = item.displayAction || item.action;
  const metricSlots = publicMetricSlots(item);
  return `
    <article class="signal-card ${actionClass(displayAction)}" data-candidate-id="${escapeHtml(item.id)}">
      <div class="card-top">
        <span class="platform-badge">
          <i class="${escapeHtml(item.platform)}">${platformMark(item.platform)}</i>
          ${escapeHtml(item.platformLabel)} · ${escapeHtml(displayAction)}
        </span>
        <span class="score"><strong>${Number(item.score || 0)}</strong><span>/100</span></span>
      </div>
      <h3>${escapeHtml(item.title)}</h3>
      <p class="author">@${escapeHtml(item.author)} · ${ageLabel(item.hoursAgo)} · ${escapeHtml(item.mediaTypeLabel || "形式待核验")} · 字段完整度${escapeHtml(item.confidence)}（${Math.round(Number(item.dataCoverage || 0) * 100)}%）</p>
      <div class="labels">${renderLabels(item)}</div>
      <div class="hook-box">
        <span>开头机制</span>
        <p>${escapeHtml(item.hook || "等待人工补充转写")}</p>
      </div>
      <div class="mini-metrics">
        ${metricSlots.map(([label, value]) => `<div><span>${label}</span><strong>${value === null || value === undefined ? "待补" : formatNumber(value)}</strong></div>`).join("")}
      </div>
      <p class="metric-note">${metricAvailabilityNote(item.platform)} · 未公开与未采到不会计作0</p>
      <div class="card-actions">
        ${href ? `<a href="${href}" target="_blank" rel="noreferrer">打开原内容 ↗</a>` : `<span class="disabled-action">缺少有效链接</span>`}
        <button class="primary-mini choose-candidate" data-id="${escapeHtml(item.id)}">用它生成原创</button>
      </div>
    </article>
  `;
}

function renderDaily() {
  const report = state.report;
  if (!report) return;
  const summary = report.summary || {};
  $("#metricRecent").textContent = report.featuredRecent?.length || 0;
  $("#metricToday").textContent = report.featuredToday?.length || 0;
  $("#metricViral").textContent = summary.lowFollowerViral || 0;
  $("#metricFit").textContent = summary.highFit || 0;
  $("#metricScanned").textContent = summary.scanned || 0;
  $("#navShootCount").textContent = summary.featured || 0;
  $("#navPoolCount").textContent = summary.currentMatches || 0;
  $("#reportTime").textContent = formatTime(report.generatedAt);
  $("#dataStatusTitle").textContent = report.statusLabel || "数据状态未知";
  const sources = report.sourceSummary || {};
  $("#dataStatusDescription").textContent =
    report.status === "live-platform"
      ? `当前晨报已排除演示样本：实采${sources.live || 0}条、人工${sources.manual || 0}条；每条记录保留原链接和采集时间。`
      : `实采${sources.live || 0}条、人工${sources.manual || 0}条、演示${sources.demo || 0}条。实采达到5条后自动排除演示样本。`;

  const recentDays = report.searchWindows?.recentDays || 180;
  const todayHours = report.searchWindows?.todayHours || 48;
  $('#poolTimeWindow option[value="today"]').textContent = `近${todayHours}小时`;
  $('#poolTimeWindow option[value="recent"]').textContent = `近${recentDays}天`;
  $("#metricTodayWindow").textContent = `近${todayHours}小时通过门槛`;
  const isToday = state.homeWindow === "today";
  const homeItems = isToday ? report.featuredToday : report.featuredRecent;
  $("#homeBoardTitle").textContent = isToday
    ? `近${todayHours}小时的新信号`
    : `近${recentDays}天有数据依据的推荐`;
  $("#homeBoardDescription").textContent = isToday
    ? "优先展示今天可拍的线索，再按评分展示值得观察的内容。"
    : "最多六条；先匹配你的账号与内容形式，再用至少两项真实互动字段验证，不用待补项凑数。";
  $("#shootNowGrid").className = "shoot-grid";
  $("#shootNowGrid").innerHTML = homeItems?.length
    ? homeItems.map(candidateCard).join("")
    : `<div class="empty-list">当前没有内容同时通过“账号适配＋形式匹配＋至少两项互动数据”门槛。待补项仍保留在线索池，但不会冒充推荐。</div>`;

  const maxTrend = Math.max(1, ...(report.trends || []).map((item) => item.count));
  $("#trendList").innerHTML = (report.trends || [])
    .map(
      (item) => `
        <div class="trend-row">
          <strong>${escapeHtml(item.name)}</strong>
          <div class="trend-bar"><i style="width:${Math.max(16, (item.count / maxTrend) * 100)}%"></i></div>
          <span>${item.count}条</span>
          <b>${escapeHtml(item.direction)}</b>
        </div>
      `,
    )
    .join("");

  $("#newAccountList").innerHTML = report.suspectedNew?.length
    ? report.suspectedNew
        .slice(0, 4)
        .map(
          (item) => `
            <div class="compact-item">
              <div><strong>${escapeHtml(item.author)}</strong><span>${escapeHtml(item.platformLabel)} · ${formatNumber(item.followers)}粉 · ${formatNumber(item.works)}条作品</span></div>
              <b>${item.score}</b>
            </div>
          `,
        )
        .join("")
    : `<div class="empty-list">本轮暂无疑似新号。</div>`;
}

function collectorStatusText(item) {
  if (!item) return "尚未配置";
  if (item.status === "connected") {
    return `已连接 · 最近${formatTime(item.lastSuccessAt)} · ${item.lastItems || 0}条`;
  }
  if (item.status === "auth-required") {
    return item.lastProvider === "douyin-open-api"
      ? `待授权 · ${item.lastError || "需要抖音视频垂搜权限"}`
      : `待登录 · ${item.lastError || "需要平台登录"}`;
  }
  if (item.status === "error") return `采集失败 · ${item.lastError || "等待重试"}`;
  return "等待第一次实采";
}

function renderCollectorState() {
  const collector = state.collectorState || {};
  const platforms = collector.platforms || {};
  $("#douyinStatusText").textContent = collector.douyinSearchConfigured
    ? platforms.douyin?.lastProvider === "douyin-open-api"
      ? collectorStatusText(platforms.douyin)
      : "应用凭证已配置，等待首次官方搜索"
    : "官方视频搜索待配置";
  if (!$("#scanDouyin").disabled) {
    $("#douyinScanStatus").textContent = collector.douyinSearchConfigured
      ? "按监控配置中的今日和近期关键词扫描，结果写入线索池。"
      : "需要开通抖音视频垂搜并配置应用凭证。";
  }
  $("#xiaohongshuStatusText").textContent = collectorStatusText(platforms.xiaohongshu);
  $("#kuaishouStatusText").textContent = collectorStatusText(platforms.kuaishou);
  $("#bilibiliStatusText").textContent = collectorStatusText(platforms.bilibili);
  $("#collectorLastRun").textContent = collector.lastRunAt ? `最近：${formatTime(collector.lastRunAt)}` : "尚未运行";
  const runs = collector.runs || [];
  $("#collectorRunList").innerHTML = runs.length
    ? runs
        .slice(0, 12)
        .map(
          (run) => `
            <div class="run-row">
              <strong>${escapeHtml(run.provider === "douyin-open-api" ? "抖音 OpenAPI" : run.platform)} · ${escapeHtml(run.keyword || "未记录")}</strong>
              <span>${formatTime(run.collectedAt)}</span>
              <span>${run.ok ? `读取${run.count}条，新增${run.inserted}` : escapeHtml(run.error || "失败")}</span>
              <b class="${run.ok ? "" : "error"}">${run.ok ? "成功" : run.authRequired ? "待授权" : "失败"}</b>
            </div>
          `,
        )
        .join("")
    : `<div class="empty-list">等待第一次平台实采。</div>`;
}

function accountCard(item) {
  const recentPosts = (item.recentPosts || [])
    .slice(0, 3)
    .map(
      (post) => `
        <a class="account-post" ${webHref(post.url) ? `href="${webHref(post.url)}"` : ""} target="_blank" rel="noreferrer">
          <span>${escapeHtml(post.title)}</span>
          <b>${formatTime(post.publishedAt)}</b>
        </a>
      `,
    )
    .join("");
  return `
    <article class="account-card">
      <div class="card-top">
        <span class="platform-badge"><i class="${escapeHtml(item.platform)}">${platformMark(item.platform)}</i>${escapeHtml(item.platformLabel)}</span>
        <span class="account-status ${item.watched ? "watched" : ""}">${escapeHtml(item.status)}</span>
      </div>
      <h3>${escapeHtml(item.author)}</h3>
      <p class="author">${formatNumber(item.works)}条作品 · 近7天${item.posts7d || 0}条</p>
      <div class="account-stats">
        <div><span>粉丝量</span><strong>${item.followers === null || item.followers === undefined ? "待补" : formatNumber(item.followers)}</strong></div>
        <div><span>24h更新</span><strong>${item.newPosts24h || 0}</strong></div>
        <div><span>代表作适配</span><strong>${item.bestScore || 0}</strong></div>
        <div><span>形式匹配作品</span><strong>${item.matchedPosts || 0}</strong></div>
      </div>
      <div class="account-posts">${recentPosts || '<div class="empty-list">暂未发现近期作品</div>'}</div>
      <div class="card-actions">
        ${webHref(item.profileUrl) ? `<a href="${webHref(item.profileUrl)}" target="_blank" rel="noreferrer">打开主页 ↗</a>` : `<span class="disabled-action">缺少主页链接</span>`}
        <button class="primary-mini watch-account" data-author="${escapeHtml(item.author)}" data-profile="${escapeHtml(item.profileUrl)}" data-watch="${item.watched ? "false" : "true"}">${item.watched ? "取消监控" : "加入监控"}</button>
      </div>
    </article>
  `;
}

function renderAccounts() {
  const report = state.accountReport;
  if (!report) return;
  const summary = report.summary || {};
  $("#accountDiscovered").textContent = summary.discovered || 0;
  $("#accountWatched").textContent = summary.watched || 0;
  $("#accountUpdated").textContent = summary.updated24h || 0;
  $("#accountReady").textContent = summary.monitoringReady || 0;
  $("#navAccountCount").textContent = summary.discovered || 0;
  const query = ($("#accountSearch")?.value || "").trim().toLowerCase();
  const filter = $("#accountFilter")?.value || "all";
  const accounts = (report.accounts || []).filter((item) => {
    const haystack = [
      item.author,
      item.platformLabel,
      ...(item.recentPosts || []).map((post) => post.title),
    ].join(" ").toLowerCase();
    if (query && !haystack.includes(query)) return false;
    if (filter === "watched" && !item.watched) return false;
    if (filter === "updated" && !item.newPosts24h) return false;
    if (filter === "ready" && !item.monitoringReady) return false;
    return true;
  });
  $("#accountGrid").innerHTML = accounts.length
    ? accounts.slice(0, 100).map(accountCard).join("")
    : `<div class="empty-list">没有匹配当前条件的对标博主。</div>`;
}

function platformFromProfileUrl(value) {
  const source = String(value || "");
  if (source.includes("xiaohongshu.com")) return ["xiaohongshu", "小红书"];
  if (source.includes("douyin.com")) return ["douyin", "抖音"];
  if (source.includes("kuaishou.com")) return ["kuaishou", "快手"];
  if (source.includes("bilibili.com")) return ["bilibili", "B站"];
  return ["unknown", "平台待识别"];
}

function comparableUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return `${url.origin}${url.pathname}`.replace(/\/$/, "");
  } catch {
    return String(value || "").trim().replace(/\/$/, "");
  }
}

function renderOwnAccountPreview() {
  const container = $("#ownAccountPreview");
  if (!container) return;
  const profile = state.config?.accountProfile || {};
  const urls = profileUrls($("#configAccountUrls")?.value || "");
  const snapshots = Array.isArray(profile.resolvedAccounts) ? profile.resolvedAccounts : [];
  if (!urls.length) {
    container.innerHTML = `<div class="empty-list">填写自己的主页链接并保存后，这里会显示账号名称、简介、粉丝与作品数据。</div>`;
    return;
  }
  container.innerHTML = urls
    .map((url) => {
      const [platform, label] = platformFromProfileUrl(url);
      const snapshot = snapshots.find(
        (item) =>
          comparableUrl(item.url) === comparableUrl(url) ||
          (!item.url && item.platform === platform),
      );
      const name = snapshot?.name || $("#configAccountName")?.value.trim() || "账号名称待同步";
      const bio = snapshot?.bio || $("#configBio")?.value.trim() || "简介待补";
      return `
        <article class="own-account-card">
          <div class="card-top">
            <span class="platform-badge"><i class="${escapeHtml(platform)}">${platformMark(platform)}</i>${escapeHtml(label)}</span>
            <span class="account-status ${snapshot ? "watched" : ""}">${snapshot ? `已同步 ${formatTime(snapshot.collectedAt)}` : "等待自动同步"}</span>
          </div>
          <h4>${escapeHtml(name)}</h4>
          <p>${escapeHtml(bio)}</p>
          <div class="account-stats">
            <div><span>粉丝</span><strong>${snapshot?.followers === null || snapshot?.followers === undefined ? "待补" : formatNumber(snapshot.followers)}</strong></div>
            <div><span>作品</span><strong>${snapshot?.works === null || snapshot?.works === undefined ? "待补" : formatNumber(snapshot.works)}</strong></div>
            <div><span>获赞与收藏</span><strong>${snapshot?.likedAndSaved === null || snapshot?.likedAndSaved === undefined ? "待补" : formatNumber(snapshot.likedAndSaved)}</strong></div>
          </div>
          ${webHref(url) ? `<a class="profile-link" href="${webHref(url)}" target="_blank" rel="noreferrer">打开我的主页 ↗</a>` : `<span class="disabled-action">缺少有效主页链接</span>`}
        </article>
      `;
    })
    .join("");
}

async function toggleWatchAccount(button) {
  setButtonLoading(button, true, "保存中…");
  try {
    const result = await api("/api/radar/accounts/watch", {
      method: "POST",
      body: JSON.stringify({
        author: button.dataset.author,
        profileUrl: button.dataset.profile,
        watch: button.dataset.watch === "true",
      }),
    });
    state.config = result.config;
    state.accountReport = result.report;
    populateConfig();
    renderAccounts();
    toast(button.dataset.watch === "true" ? "已加入每日账号监控。" : "已取消账号监控。");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function filteredItems() {
  if (!state.report) return [];
  const query = ($("#poolSearch")?.value || "").trim().toLowerCase();
  const minimum = Number($("#minScore")?.value || 0);
  const timeWindow = $("#poolTimeWindow")?.value || "all";
  const mediaType = $("#poolMediaType")?.value || "all";
  const todayHours = state.report.searchWindows?.todayHours || 48;
  const recentHours = (state.report.searchWindows?.recentDays || 180) * 24;
  return state.report.items.filter((item) => {
    const haystack = [item.author, item.title, ...(item.tags || [])].join(" ").toLowerCase();
    if (query && !haystack.includes(query)) return false;
    if (item.score < minimum) return false;
    if (timeWindow === "today" && (item.hoursAgo == null || item.hoursAgo > todayHours)) return false;
    if (timeWindow === "recent" && (item.hoursAgo == null || item.hoursAgo > recentHours)) return false;
    if (mediaType !== "all" && item.mediaType !== mediaType) return false;
    if (
      state.poolFilter === "matched" &&
      (item.score < Number(state.report.minimumFitScore || 68) || item.mediaCompatible === false)
    ) return false;
    if (state.poolFilter === "shoot" && item.action !== "今天拍") return false;
    if (state.poolFilter === "viral" && !item.labels.includes("低粉爆款")) return false;
    if (state.poolFilter === "new" && !item.labels.includes("疑似新起号")) return false;
    if (["douyin", "xiaohongshu", "kuaishou", "bilibili"].includes(state.poolFilter) && item.platform !== state.poolFilter) return false;
    return true;
  });
}

function renderPool() {
  const items = filteredItems();
  $("#poolGrid").innerHTML = items.length
    ? items.map(candidateCard).join("")
    : `<div class="empty-list">${
        state.poolFilter === "matched"
          ? "当前内容池还没有与新档案达到匹配门槛的线索。旧赛道内容已移到“历史全部”，新检索词将在本轮采集后补入。"
          : "没有匹配当前筛选条件的线索。"
      }</div>`;
}

function selectedCandidate() {
  return state.report?.items.find((item) => item.id === state.selected) || null;
}

function renderSelected() {
  const item = selectedCandidate();
  const container = $("#selectedSource");
  if (!item) {
    container.className = "empty-state";
    container.textContent = "从“今日简报”或“内容线索池”选择一条内容。";
    return;
  }
  container.className = "source-detail";
  container.innerHTML = `
    <div class="card-top">
      <span class="platform-badge"><i class="${escapeHtml(item.platform)}">${platformMark(item.platform)}</i>${escapeHtml(item.platformLabel)}</span>
      <span class="score"><strong>${item.score}</strong><span>/100</span></span>
    </div>
    <h3>${escapeHtml(item.title)}</h3>
    <p class="author">@${escapeHtml(item.author)} · ${formatNumber(item.followers)}粉 · ${escapeHtml(item.sourceLabel)}</p>
    <div class="labels">${renderLabels(item)}</div>
    <p><strong>为什么值得看：</strong>${escapeHtml(item.notes || `受众${item.scoreDetail?.audience || 0}分、产品${item.scoreDetail?.offer || 0}分、异常信号${item.scoreDetail?.anomaly || 0}分。`)}</p>
    <p class="transcript">${escapeHtml(item.transcript || "尚未补充转写。")}</p>
    <p><strong>结构：</strong>${escapeHtml((item.structure || []).join(" → ") || "待AI拆解")}</p>
    ${item.platform === "douyin" ? '<button class="button secondary" id="openSelectedBenchmark">加入抖音对标分析</button>' : ""}
  `;
}

function chooseCandidate(id) {
  state.selected = id;
  localStorage.setItem(spaceKey("radar-selected"), id);
  renderSelected();
  switchView("rewrite");
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function populateConfig() {
  const config = state.config;
  if (!config) return;
  $("#configNiche").value = config.niche || "";
  $("#configCustomer").value = config.targetCustomer || "";
  $("#configOffer").value = config.offer || "";
  $("#configFormat").value = config.contentFormat || "";
  const profile = config.accountProfile || {};
  $("#configAccountName").value = profile.accountName || "";
  $("#configPositioning").value = profile.positioning || "";
  $("#configBio").value = profile.bio || "";
  $("#configAccountUrls").value = (profile.accountUrls || []).join("\n");
  $("#configStrengths").value = profile.strengths || "";
  $("#configConversionPath").value = profile.conversionPath || "";
  const mediaTypes = new Set(profile.mediaTypes || []);
  $$("#mediaTypeChoices input").forEach((input) => {
    input.checked = mediaTypes.has(input.value);
  });
  $("#platformDouyin").checked = Boolean(config.platforms?.douyin?.enabled);
  $("#platformXhs").checked = Boolean(config.platforms?.xiaohongshu?.enabled);
  $("#platformKuaishou").checked = Boolean(config.platforms?.kuaishou?.enabled);
  $("#platformBilibili").checked = Boolean(config.platforms?.bilibili?.enabled);
  $("#configTodayKeywords").value = (config.todayKeywords || config.keywords || []).join("\n");
  $("#configRecentKeywords").value = (config.recentKeywords || config.keywords || []).join("\n");
  $("#configTodayHours").value = config.searchWindows?.today?.hours || 48;
  $("#configRecentDays").value = config.searchWindows?.recent?.days || 180;
  $("#configReferenceAccounts").value = (config.referenceAccounts || []).join("\n");
  $("#configAccounts").value = (config.watchAccounts || []).join("\n");
  $("#rewriteOffer").value = config.offer || "";
  $("#rewriteCustomer").value = config.targetCustomer || "";
  if (!$("#studioSourceText").value) {
    $("#studioSourceText").placeholder = `粘贴原视频转写；系统会结合“${config.offer || "你的产品"}”生成原创口播。`;
  }
  updateConfigCounts();
  renderOwnAccountPreview();
}

function lines(value) {
  return String(value || "")
    .split("\n")
    .map((item) => item.trim())
    .filter(Boolean);
}

function profileUrls(value) {
  return lines(value).map((line) => {
    const match = line.match(/https?:\/\/[^\s]+/);
    return (match?.[0] || line).replace(/[，。；;、]+$/g, "");
  });
}

function collectConfig() {
  const contentFormats = String($("#configFormat").value || "")
    .split(/[＋+、，,]/)
    .map((item) => item.trim())
    .filter(Boolean);
  const todayKeywords = lines($("#configTodayKeywords").value);
  const recentKeywords = lines($("#configRecentKeywords").value);
  return {
    ...state.config,
    niche: $("#configNiche").value.trim(),
    targetCustomer: $("#configCustomer").value.trim(),
    offer: $("#configOffer").value.trim(),
    contentFormat: $("#configFormat").value.trim(),
    accountProfile: {
      ...(state.config.accountProfile || {}),
      accountName: $("#configAccountName").value.trim(),
      positioning: $("#configPositioning").value.trim(),
      bio: $("#configBio").value.trim(),
      accountUrls: profileUrls($("#configAccountUrls").value),
      mediaTypes: $$("#mediaTypeChoices input:checked").map((input) => input.value),
      contentFormats,
      strengths: $("#configStrengths").value.trim(),
      conversionPath: $("#configConversionPath").value.trim(),
    },
    platforms: {
      douyin: { enabled: $("#platformDouyin").checked, mode: "公开页面监测", status: "core" },
      xiaohongshu: { enabled: $("#platformXhs").checked, mode: "公开页面监测", status: "core" },
      kuaishou: { enabled: $("#platformKuaishou").checked, mode: "公开页面监测", status: "experimental" },
      bilibili: { enabled: $("#platformBilibili").checked, mode: "公开页面监测", status: "signal-source" },
    },
    keywords: [...new Set([...todayKeywords, ...recentKeywords])],
    todayKeywords,
    recentKeywords,
    searchWindows: {
      today: { hours: Number($("#configTodayHours").value) || 48, sort: "latest" },
      recent: { days: Number($("#configRecentDays").value) || 180, sort: "hot-and-relevant" },
    },
    referenceAccounts: lines($("#configReferenceAccounts").value),
    watchAccounts: lines($("#configAccounts").value),
  };
}

function updateConfigCounts() {
  $("#todayKeywordCount").textContent = `${lines($("#configTodayKeywords").value).length} / 50`;
  $("#recentKeywordCount").textContent = `${lines($("#configRecentKeywords").value).length} / 50`;
  $("#accountCount").textContent = `${lines($("#configAccounts").value).length} 个`;
}

function switchView(view, filter) {
  if (document.body.dataset.workbenchView === "studio" && view !== "studio") stopStudioVoice();
  document.body.dataset.workbenchView = view;
  $$(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === view));
  $$("[data-view-panel]").forEach((item) => item.classList.toggle("active", item.dataset.viewPanel === view));
  const [eyebrow, title] = titles[view] || titles.daily;
  $("#todayEyebrow").textContent = eyebrow;
  $("#viewTitle").textContent = title;
  if (view === "operations") douyinOps?.show();
  else {
    const url = new URL(location.href);
    if (url.searchParams.has("抖音")) {
      url.searchParams.delete("抖音");
      url.searchParams.delete("报告");
      history.replaceState(history.state, "", url);
    }
  }
  if (filter) {
    state.poolFilter = filter;
    $$("#poolFilters button").forEach((button) => button.classList.toggle("active", button.dataset.filter === filter));
    renderPool();
  }
}

async function loadReport() {
  const [reportResult, collectorResult] = await Promise.all([
    api("/api/radar/report?accounts=1"),
    api("/api/radar/collector/status"),
  ]);
  state.report = reportResult.report;
  state.collectorState = collectorResult.state;
  state.accountReport = reportResult.accountReport;
  renderDaily();
  renderPool();
  renderAccounts();
  renderSelected();
  renderCollectorState();
}

async function runRadar(button) {
  setButtonLoading(button, true, "正在重新排名…");
  try {
    await loadReport();
    toast("已基于线索池现有数据重新排名。");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function scanDouyin(button) {
  const status = $("#douyinScanStatus");
  setButtonLoading(button, true, "正在搜索抖音…");
  status.textContent = "正在用抖音官方接口扫描已保存的关键词…";
  try {
    const { results } = await api("/api/radar/collector/douyin/search", {
      method: "POST",
      body: JSON.stringify({}),
    });
    await loadReport();
    const successes = results.filter((result) => result.ok);
    const failure = results.find((result) => !result.ok);
    const inserted = successes.reduce((sum, result) => sum + result.inserted, 0);
    const updated = successes.reduce((sum, result) => sum + result.updated, 0);
    status.textContent = [
      successes.length ? `完成 ${successes.length} 次搜索，新增 ${inserted} 条，更新 ${updated} 条。` : "",
      failure?.error || "",
    ].filter(Boolean).join(" ");
    toast(status.textContent, failure ? "error" : "ok");
  } catch (error) {
    status.textContent = error.message;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function renderList(items) {
  return `<ul>${(items || []).map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function renderRewrite(result) {
  const strategy = result.strategy || {};
  $("#rewriteResult").className = "rewrite-result rewrite-output";
  $("#rewriteResult").innerHTML = `
    <span class="section-kicker">ORIGINAL SCRIPT</span>
    <h2>${escapeHtml(result.cover || "原创口播方案")}</h2>
    <div class="output-grid">
      <div class="output-card"><strong>为什么原内容有效</strong><p>${escapeHtml(strategy.mechanism || "")}</p></div>
      <div class="output-card"><strong>这条要吸引谁</strong><p>${escapeHtml(strategy.buyer || "")}</p></div>
    </div>
    <h4>可以借鉴</h4>${renderList(strategy.borrow)}
    <h4>必须改掉</h4>${renderList(strategy.mustChange)}
    <h4>三个原创开头</h4>${renderList(result.hooks)}
    <div class="output-grid">
      <div class="output-card"><strong>发布标题</strong><p>${escapeHtml(result.title || "")}</p></div>
      <div class="output-card"><strong>内容承接</strong><p>${escapeHtml(result.cta || "")}</p></div>
    </div>
    <h4>完整口播 · 约${Number(result.estimatedSeconds || 0)}秒</h4>
    <pre>${escapeHtml(result.script || "")}</pre>
    <div class="output-grid">
      <div class="output-card"><strong>拍摄 / 证据清单</strong>${renderList(result.shotList)}</div>
      <div class="output-card"><strong>拍前事实确认</strong>${renderList(result.factCheck)}</div>
    </div>
    <h4>相似性保护</h4>${renderList(result.similarityGuard)}
  `;
}

async function generateRewrite() {
  const button = $("#generateRewrite");
  const candidate = selectedCandidate();
  if (!candidate) return toast("请先选择一条候选内容。", "error");
  const offer = $("#rewriteOffer").value.trim();
  const customer = $("#rewriteCustomer").value.trim();
  if (!offer || !customer) return toast("请填写产品和目标客户。", "error");
  setButtonLoading(button, true, "正在生成原创方案…");
  $("#rewriteResult").className = "rewrite-result";
  $("#rewriteResult").innerHTML = $("#loadingTemplate").innerHTML;
  try {
    const { result } = await api("/api/radar/rewrite", {
      method: "POST",
      body: JSON.stringify({
        profile: {
          offer,
          customer,
          niche: state.config?.niche,
          contentFormat: state.config?.contentFormat,
          accountProfile: state.config?.accountProfile,
          referenceAccounts: state.config?.referenceAccounts,
        },
        candidate,
        duration: Number($("#rewriteDuration").value),
        goal: $("#rewriteGoal").value,
      }),
    });
    renderRewrite(result);
    toast("原创方案已生成。");
  } catch (error) {
    $("#rewriteResult").className = "rewrite-result empty-state";
    $("#rewriteResult").textContent = error.message;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function saveConfig(button = $("#saveConfig")) {
  const config = collectConfig();
  const isProfileSave = button?.id === "saveProfile";
  if (!config.niche || !config.targetCustomer) return toast("请先填写赛道和目标客户。", "error");
  setButtonLoading(button, true, isProfileSave ? "保存并AI匹配中…" : "保存中…");
  try {
    const result = await api("/api/radar/config?preserveSchedule=1", {
      method: "POST",
      body: JSON.stringify(config),
    });
    state.config = result.config;
    let rematchResult = null;
    if (isProfileSave && state.modelConfigured) {
      try {
        rematchResult = await api("/api/radar/rematch", {
          method: "POST",
          body: JSON.stringify({ refreshKeywords: true }),
        });
      } catch (error) {
        state.config = (await api("/api/radar/config")).config;
        populateConfig();
        await loadReport();
        toast(`档案保存请求已完成，重评未完成。已载入最新设置。${error.message}`, "error");
        return;
      }
      state.config = rematchResult.config;
      state.report = rematchResult.report;
    }
    populateConfig();
    await loadReport();
    if (isProfileSave && !state.modelConfigured) {
      toast("档案已保存。配置模型后可进行 AI 重新匹配。");
    } else if (isProfileSave) {
      const featured = rematchResult?.report?.featuredRecent?.length || 0;
      toast(
        featured
          ? `档案已保存，AI重评${rematchResult?.rematched || 0}条旧线索，当前${featured}条通过首页门槛；新检索词也已生成。`
          : `已重评${rematchResult?.rematched || 0}条旧线索，但旧池与新赛道不匹配；新检索词已生成，下一轮将采集新内容。`,
      );
    } else {
      toast("监控配置已保存，排序已更新。");
    }
  } catch (error) {
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function candidatePayload() {
  const value = (id) => $(`#${id}`).value.trim();
  return {
    platform: value("candidatePlatform"),
    mediaType: value("candidateMediaType"),
    author: value("candidateAuthor"),
    title: value("candidateTitle"),
    url: value("candidateUrl"),
    followers: value("candidateFollowers"),
    works: value("candidateWorks"),
    publishedAt: value("candidatePublishedAt") || null,
    firstVisibleAt: value("candidateFirstVisibleAt"),
    metrics: {
      views: value("candidateViews"),
      likes: value("candidateLikes"),
      comments: value("candidateComments"),
      saves: value("candidateSaves"),
      shares: value("candidateShares"),
      danmaku: value("candidateDanmaku"),
    },
    tags: value("candidateTags"),
    transcript: value("candidateTranscript"),
    hook: value("candidateTranscript").split(/[。！？\n]/)[0],
    source: "manual",
    sourceLabel: "人工录入",
    verified: true,
  };
}

async function saveCandidate() {
  const button = $("#saveCandidate");
  if (!button.form.reportValidity()) return;
  const payload = candidatePayload();
  if (!payload.title) return toast("请填写候选标题。", "error");
  setButtonLoading(button, true, "保存并排名…");
  try {
    const { report, items, accountReport } = await api("/api/radar/candidates", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    state.report = report;
    state.accountReport = accountReport;
    renderAccounts();
    renderDaily();
    $("#candidateDialog").close();
    $$("#candidateDialog input, #candidateDialog textarea").forEach((node) => { node.value = ""; });
    $("#poolSearch").value = "";
    $("#minScore").value = "0";
    $("#poolMediaType").value = "all";
    $("#poolTimeWindow").value = "all";
    switchView("pool", "all");
    const saved = $$("#poolGrid [data-candidate-id]").find((node) => node.dataset.candidateId === items[0].id);
    saved?.scrollIntoView({ block: "center" });
    toast(saved ? "候选已加入雷达并重新排名。" : "候选已保存，启用对应平台后可查看。");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function collectMetrics() {
  const ids = ["views", "earlyRetention", "completion", "likes", "saves", "comments", "profileVisits", "leads", "sales"];
  return Object.fromEntries(ids.map((id) => [id, $(`#${id}`).value.trim()]));
}

function renderReview(result) {
  $("#reviewResult").className = "rewrite-result rewrite-output";
  $("#reviewResult").innerHTML = `
    <span class="section-kicker">${escapeHtml(result.stage || "DATA REVIEW")}</span>
    <h2>${escapeHtml(result.headline || "数据诊断")}</h2>
    <h4>判断依据</h4>${renderList(result.evidence)}
    <h4>目前还不知道</h4>${renderList(result.unknowns)}
    <h4>优先动作</h4>
    <div class="output-grid">${(result.priorityActions || []).map((item) => `<div class="output-card"><strong>${escapeHtml(item.action)}</strong><p>${escapeHtml(item.why)} · 投入${escapeHtml(item.effort)}</p></div>`).join("")}</div>
    <h4>下一条只验证这一件事</h4>
    <div class="output-card"><strong>${escapeHtml(result.nextExperiment?.hypothesis || "")}</strong><p>${escapeHtml(result.nextExperiment?.hook || "")}</p>${renderList(result.nextExperiment?.structure)}<p>成功信号：${escapeHtml(result.nextExperiment?.successSignal || "")}</p></div>
    <h4>这次不要做</h4>${renderList(result.doNotDo)}
  `;
}

function formatDuration(seconds) {
  const value = Number(seconds || 0);
  if (!Number.isFinite(value) || value <= 0) return "—";
  const minutes = Math.floor(value / 60);
  const rest = Math.round(value % 60);
  return minutes ? `${minutes}:${String(rest).padStart(2, "0")}` : `${rest}秒`;
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (!value) return "—";
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)}MB`;
  if (value >= 1024) return `${Math.round(value / 1024)}KB`;
  return `${value}B`;
}

function videoRatioLabel(width, height) {
  if (!width || !height) return "—";
  const ratio = width / height;
  if (Math.abs(ratio - 9 / 16) < 0.06) return "9:16 竖屏";
  if (Math.abs(ratio - 1) < 0.06) return "1:1 方屏";
  if (Math.abs(ratio - 16 / 9) < 0.08) return "16:9 横屏";
  return `${width}:${height}`;
}

function renderVideoMeta() {
  const meta = state.videoDiagnosis.meta;
  $("#videoMetaGrid").innerHTML = `
    <div><span>时长</span><strong>${escapeHtml(formatDuration(meta?.duration))}</strong></div>
    <div><span>比例</span><strong>${escapeHtml(videoRatioLabel(meta?.width, meta?.height))}</strong></div>
    <div><span>分辨率</span><strong>${meta?.width && meta?.height ? `${meta.width}×${meta.height}` : "—"}</strong></div>
    <div><span>大小</span><strong>${escapeHtml(formatBytes(meta?.size))}</strong></div>
  `;
}

async function captureVideoFrames(video, count = 5) {
  const duration = Number(video.duration || 0);
  if (!duration || !video.videoWidth || !video.videoHeight) return [];
  const canvas = document.createElement("canvas");
  const maxWidth = 360;
  const scale = Math.min(1, maxWidth / video.videoWidth);
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  const points = count === 1
    ? [Math.min(duration, 0.1)]
    : Array.from({ length: count }, (_, index) =>
        Math.min(Math.max(0, duration - 0.05), Math.max(0.05, (duration * index) / (count - 1))),
      );
  const frames = [];
  for (const point of points) {
    await new Promise((resolve) => {
      const done = () => {
        video.removeEventListener("seeked", done);
        resolve();
      };
      video.addEventListener("seeked", done, { once: true });
      video.currentTime = point;
    });
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    frames.push({
      time: point,
      src: canvas.toDataURL("image/jpeg", 0.72),
    });
  }
  video.currentTime = 0;
  return frames;
}

function renderVideoFrames() {
  const frames = state.videoDiagnosis.frames || [];
  $("#videoFrameGrid").innerHTML = frames.length
    ? frames
        .map(
          (frame, index) => `
            <figure class="frame-card">
              <img src="${escapeHtml(frame.src)}" alt="关键帧 ${index + 1}" />
              <figcaption>${formatDuration(frame.time)}</figcaption>
            </figure>
          `,
        )
        .join("")
    : `<div class="empty-list">上传视频后会生成关键帧预览，方便你补充画面观察。</div>`;
}

const videoContextInputIds = [
  "videoCustomer",
  "videoOffer",
  "videoFormat",
  "videoCta",
  "videoTitle",
  "videoHook",
  "videoTranscript",
  "videoFrameNotes",
  "videoViews",
  "videoCompletion",
  "videoAvgWatch",
  "videoLikes",
  "videoComments",
  "videoSaves",
  "videoProfileVisits",
  "videoLeads",
  "videoPublishedAt",
];

function resetVideoDiagnosisContext({ keepFile = false, keepPurpose = true } = {}) {
  videoContextInputIds.forEach((id) => {
    const field = $(`#${id}`);
    if (field) field.value = "";
  });
  if (!keepPurpose) {
    state.videoDiagnosis.purpose = "破播放：让更多陌生人停下来，看完前半段";
    $("#videoPurposeCustom").value = "";
    $$("#videoPurposeChoices button").forEach((item, index) => item.classList.toggle("active", index === 0));
  } else {
    $("#videoPurposeCustom").value = "";
  }
  $("#videoPlatform").value = "douyin";
  if (!keepFile) {
    if (state.videoDiagnosis.objectUrl) URL.revokeObjectURL(state.videoDiagnosis.objectUrl);
    state.videoDiagnosis.file = null;
    state.videoDiagnosis.objectUrl = "";
    state.videoDiagnosis.frames = [];
    state.videoDiagnosis.meta = null;
    $("#videoFile").value = "";
    $("#videoPreview").removeAttribute("src");
    $("#videoFileStatus").textContent = "待上传";
    renderVideoMeta();
    renderVideoFrames();
  }
  $("#videoDiagnosisResult").className = "video-diagnosis-result empty-state";
  $("#videoDiagnosisResult").textContent =
    "上传视频并填写目的后，系统会按目标匹配、前三秒、结构、画面声音、信任证据、CTA和数据漏斗做诊断。";
}

async function handleVideoFileChange(event) {
  const file = event.target.files?.[0];
  const preview = $("#videoPreview");
  if (state.videoDiagnosis.objectUrl) URL.revokeObjectURL(state.videoDiagnosis.objectUrl);
  state.videoDiagnosis.file = file || null;
  state.videoDiagnosis.frames = [];
  state.videoDiagnosis.meta = null;
  renderVideoMeta();
  renderVideoFrames();
  if (!file) {
    preview.removeAttribute("src");
    $("#videoFileStatus").textContent = "待上传";
    return;
  }
  resetVideoDiagnosisContext({ keepFile: true, keepPurpose: true });
  const objectUrl = URL.createObjectURL(file);
  state.videoDiagnosis.objectUrl = objectUrl;
  preview.src = objectUrl;
  $("#videoFileStatus").textContent = "读取中";
  try {
    await new Promise((resolve, reject) => {
      preview.onloadedmetadata = resolve;
      preview.onerror = () => reject(new Error("视频读取失败，请换一个文件。"));
    });
    state.videoDiagnosis.meta = {
      name: file.name,
      size: file.size,
      type: file.type,
      duration: preview.duration,
      width: preview.videoWidth,
      height: preview.videoHeight,
    };
    renderVideoMeta();
    state.videoDiagnosis.frames = await captureVideoFrames(preview, 5);
    renderVideoFrames();
    $("#videoFileStatus").textContent = "已读取";
    toast("视频已读取，建议补充前3秒和转写，诊断会更准。");
  } catch (error) {
    $("#videoFileStatus").textContent = "读取失败";
    toast(error.message, "error");
  }
}

function prefillVideoContext() {
  $("#videoCustomer").value = state.config?.targetCustomer || "";
  $("#videoOffer").value = state.config?.offer || "";
  $("#videoFormat").value = state.config?.contentFormat || state.config?.accountProfile?.contentFormats?.join("、") || "";
  $("#videoCta").value = state.config?.accountProfile?.conversionPath || "";
  toast("已读取当前档案。");
}

function collectVideoMetrics() {
  const ids = [
    "videoViews",
    "videoCompletion",
    "videoAvgWatch",
    "videoLikes",
    "videoComments",
    "videoSaves",
    "videoProfileVisits",
    "videoLeads",
    "videoPublishedAt",
  ];
  return Object.fromEntries(ids.map((id) => [id.replace(/^video/, ""), $(`#${id}`).value.trim()]));
}

function collectVideoDiagnosisPayload() {
  const customPurpose = $("#videoPurposeCustom").value.trim();
  const finalPurpose = customPurpose || state.videoDiagnosis.purpose;
  return {
    purpose: {
      selected: state.videoDiagnosis.purpose,
      custom: customPurpose,
      final: finalPurpose,
    },
    profile: {
      customer: $("#videoCustomer").value.trim(),
      offer: $("#videoOffer").value.trim(),
      platform: $("#videoPlatform").value,
      format: $("#videoFormat").value.trim(),
      cta: $("#videoCta").value.trim(),
    },
    video: {
      ...(state.videoDiagnosis.meta || {}),
      frames: (state.videoDiagnosis.frames || []).map((frame, index) => ({
        index: index + 1,
        time: Number(frame.time.toFixed(2)),
      })),
    },
    creative: {
      title: $("#videoTitle").value.trim(),
      hook: $("#videoHook").value.trim(),
      transcript: $("#videoTranscript").value.trim(),
      frameNotes: $("#videoFrameNotes").value.trim(),
    },
    metrics: collectVideoMetrics(),
  };
}

function scoreClass(score) {
  const value = Number(score || 0);
  if (value >= 75) return "good";
  if (value >= 55) return "mid";
  return "bad";
}

function renderVideoDiagnosis(result) {
  const summary = result.summary || {};
  const goal = result.goalDiagnosis || {};
  $("#videoDiagnosisResult").className = "video-diagnosis-result";
  $("#videoDiagnosisResult").innerHTML = `
    <div class="video-result-hero">
      <span>VIDEO DIAGNOSIS</span>
      <h2>${escapeHtml(summary.headline || "短视频诊断")}</h2>
      <p>${escapeHtml(summary.mainProblem || "")}</p>
      <div>
        <strong>${Number(summary.goalFitScore || 0)}</strong>
        <span>目标匹配分</span>
      </div>
    </div>
    <div class="video-result-grid">
      <article>
        <span>优先修正</span>
        <strong>${escapeHtml(summary.priorityFix || "")}</strong>
      </article>
      <article>
        <span>目的匹配</span>
        <strong>${escapeHtml(goal.goalFit || "")}</strong>
      </article>
      <article>
        <span>吸错人风险</span>
        <strong>${escapeHtml(goal.wrongAudienceRisk || "")}</strong>
      </article>
      <article>
        <span>买家信号</span>
        <strong>${escapeHtml(goal.buyerSignal || "")}</strong>
      </article>
    </div>
    <section class="video-result-section">
      <h3>四段时间线诊断</h3>
      <div class="timeline-diagnosis">
        ${(result.timeline || []).map((item) => `
          <article>
            <b>${escapeHtml(item.stage || "")}</b>
            <strong>${escapeHtml(item.problem || "")}</strong>
            <p>${escapeHtml(item.whyItHurts || "")}</p>
            <span>改法：${escapeHtml(item.fix || "")}</span>
            <em>${escapeHtml(item.example || "")}</em>
          </article>
        `).join("")}
      </div>
    </section>
    <section class="video-result-section">
      <h3>制作维度评分</h3>
      <div class="dimension-grid">
        ${(result.dimensionScores || []).map((item) => `
          <article class="${scoreClass(item.score)}">
            <div><strong>${escapeHtml(item.name || "")}</strong><b>${Number(item.score || 0)}</b></div>
            <p>${escapeHtml(item.problem || "")}</p>
            <span>${escapeHtml(item.fix || "")}</span>
          </article>
        `).join("")}
      </div>
    </section>
    <section class="video-result-section compact-result-grid">
      <article><h3>致命问题</h3>${renderList(result.fatalProblems)}</article>
      <article><h3>值得保留</h3>${renderList(result.keep)}</article>
      <article><h3>还不知道</h3>${renderList(result.unknowns)}</article>
    </section>
    <section class="video-result-section rewrite-blueprint">
      <h3>下一版重拍方案</h3>
      <div class="output-grid">
        <div class="output-card"><strong>封面</strong><p>${escapeHtml(result.rewritePlan?.cover || "")}</p></div>
        <div class="output-card"><strong>标题</strong><p>${escapeHtml(result.rewritePlan?.title || "")}</p></div>
      </div>
      <h4>前三秒</h4>${renderList(result.rewritePlan?.hookOptions)}
      <h4>结构</h4>${renderList(result.rewritePlan?.structure)}
      <h4>拍摄清单</h4>${renderList(result.rewritePlan?.shotList)}
      <div class="output-card"><strong>结尾承接</strong><p>${escapeHtml(result.rewritePlan?.cta || "")}</p></div>
    </section>
    <section class="video-result-section compact-result-grid">
      <article><h3>数据判断</h3><p>${escapeHtml(result.dataRead?.stage || "")}</p>${renderList(result.dataRead?.evidence)}<p>下条重点看：${escapeHtml(result.dataRead?.nextMetric || "")}</p></article>
      <article><h3>重拍检查</h3>${renderList(result.nextVersionChecklist)}</article>
    </section>
  `;
}

async function generateVideoDiagnosis() {
  const button = $("#generateVideoDiagnosis");
  const payload = collectVideoDiagnosisPayload();
  if (!payload.purpose.final) return toast("请先选择或填写这条视频的目的。", "error");
  if (!state.videoDiagnosis.file && !payload.profile.customer && !payload.profile.offer) return toast("请至少填写目标用户或产品服务。", "error");
  if (!state.videoDiagnosis.file && !payload.creative.title && !payload.creative.hook && !payload.creative.transcript && !payload.creative.frameNotes) {
    return toast("为了避免串上下文，请至少填写标题、前3秒、转写或画面观察中的一项。", "error");
  }
  setButtonLoading(button, true, state.videoDiagnosis.file ? "正在看视频/听音频…" : "正在诊断…");
  $("#videoDiagnosisResult").className = "video-diagnosis-result";
  $("#videoDiagnosisResult").innerHTML = $("#loadingTemplate").innerHTML;
  try {
    const requestBody = state.videoDiagnosis.file
      ? (() => {
          const form = new FormData();
          form.append("video", state.videoDiagnosis.file, state.videoDiagnosis.file.name);
          form.append("payload", JSON.stringify(payload));
          return form;
        })()
      : JSON.stringify(payload);
    const { result } = await api("/api/video-diagnosis", {
      method: "POST",
      body: requestBody,
    });
    renderVideoDiagnosis(result);
    toast("视频诊断完成。");
  } catch (error) {
    $("#videoDiagnosisResult").className = "video-diagnosis-result empty-state";
    $("#videoDiagnosisResult").textContent = error.message;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function reviewData() {
  const button = $("#reviewData");
  const metrics = collectMetrics();
  if (!metrics.views) return toast("请至少填写播放量。", "error");
  setButtonLoading(button, true, "正在诊断…");
  $("#reviewResult").className = "rewrite-result";
  $("#reviewResult").innerHTML = $("#loadingTemplate").innerHTML;
  try {
    const { result } = await api("/api/review", {
      method: "POST",
      body: JSON.stringify({
        profile: {
          offer: state.config?.offer,
          customer: state.config?.targetCustomer,
        },
        metrics,
        context: $("#reviewContext").value.trim(),
      }),
    });
    renderReview(result);
    toast("诊断完成。");
  } catch (error) {
    $("#reviewResult").className = "rewrite-result empty-state";
    $("#reviewResult").textContent = error.message;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function blankDeliveryProject() {
  return {
    profile: {
      name: "",
      accountUrl: "",
      industry: "",
      customer: "",
      offer: "",
      proof: "",
      contentFormat: "",
      conversionPath: "",
      pain: "",
    },
    deliveryGoal: "明确未来7天内容方向，并拿到3条可以直接拍摄的口播稿。",
    status: "待保存",
  };
}

function deliveryFieldValue(id, value = "") {
  const node = $(`#${id}`);
  if (node) node.value = value || "";
}

function fillDeliveryForm(project) {
  const profile = project?.profile || {};
  deliveryFieldValue("deliveryName", profile.name);
  deliveryFieldValue("deliveryAccountUrl", profile.accountUrl);
  deliveryFieldValue("deliveryNiche", profile.industry || profile.niche);
  deliveryFieldValue("deliveryCustomer", profile.customer);
  deliveryFieldValue("deliveryOffer", profile.offer);
  deliveryFieldValue("deliveryProof", profile.proof);
  deliveryFieldValue("deliveryFormat", profile.contentFormat);
  deliveryFieldValue("deliveryConversion", profile.conversionPath);
  deliveryFieldValue("deliveryProblem", profile.pain);
  deliveryFieldValue(
    "deliveryGoal",
    project?.deliveryGoal || "明确未来7天内容方向，并拿到3条可以直接拍摄的口播稿。",
  );
  $("#deliveryStatus").textContent = project?.status || (project?.id ? "已保存" : "待保存");
}

function collectDeliveryProject() {
  return {
    ...(state.activeProject || {}),
    profile: {
      ...(state.activeProject?.profile || {}),
      name: $("#deliveryName").value.trim(),
      accountUrl: $("#deliveryAccountUrl").value.trim(),
      industry: $("#deliveryNiche").value.trim(),
      customer: $("#deliveryCustomer").value.trim(),
      offer: $("#deliveryOffer").value.trim(),
      proof: $("#deliveryProof").value.trim(),
      contentFormat: $("#deliveryFormat").value.trim(),
      conversionPath: $("#deliveryConversion").value.trim(),
      pain: $("#deliveryProblem").value.trim(),
    },
    deliveryGoal: $("#deliveryGoal").value.trim(),
    status: state.activeProject?.delivery ? state.activeProject.status || "已生成" : "已保存",
  };
}

function renderDeliveryProjects() {
  $("#navProjectCount").textContent = state.projects.length;
  $("#deliveryProjectCount").textContent = `${state.projects.length} 个`;
  $("#deliveryProjectList").innerHTML = state.projects.length
    ? state.projects
        .map((project) => {
          const active = project.id === state.activeProject?.id;
          return `
            <button class="delivery-project-item ${active ? "active" : ""}" data-project-id="${escapeHtml(project.id)}">
              <span>${escapeHtml(project.profile?.name || "未命名项目")}</span>
              <small>${escapeHtml(project.profile?.industry || "赛道待补")} · ${formatTime(project.updatedAt)}</small>
              <b>${escapeHtml(project.delivery ? "已有交付" : project.status || "已保存")}</b>
            </button>
          `;
        })
        .join("")
    : `<div class="empty-list">还没有客户项目。先用当前档案新建一个。</div>`;
}

function deliveryList(items, emptyText = "暂无") {
  if (!Array.isArray(items) || !items.length) return `<p class="delivery-empty">${escapeHtml(emptyText)}</p>`;
  return `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`;
}

function deliveryLink(url, label = "查看原内容") {
  if (!webHref(url)) return `<span class="delivery-missing">链接待补</span>`;
  return `<a href="${webHref(url)}" target="_blank" rel="noreferrer">${escapeHtml(label)} ↗</a>`;
}

function displayPublicMetrics(value) {
  if (!value) return "公开数据待补";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    const labels = {
      followers: "粉丝",
      views: "播放",
      likes: "点赞",
      comments: "评论",
      saves: "收藏",
      shares: "分享",
      danmaku: "弹幕",
    };
    const entries = Object.entries(value).filter(([, item]) => item !== null && item !== undefined);
    return entries.length
      ? entries.map(([key, item]) => `${labels[key] || key}${formatNumber(item)}`).join("、")
      : "公开数据待补";
  }
  return String(value);
}

function renderDeliveryReport(delivery) {
  state.delivery = delivery || null;
  $("#printDelivery").disabled = !delivery;
  if (!delivery) {
    $("#deliveryReport").className = "delivery-report empty-state";
    $("#deliveryReport").textContent =
      "保存客户后点击“生成整套交付”。报告会把事实、分析和待核验项分开，方便你讲解和后续复用。";
    $("#deliveryEvidenceState").textContent = "尚未生成；生成时读取当前雷达的真实证据。";
    return;
  }
  const cover = delivery.cover || {};
  const summary = delivery.executiveSummary || {};
  const diagnosis = delivery.diagnosis || {};
  const creators = delivery.benchmarkCreators || [];
  const contents = delivery.benchmarkContent || [];
  const plans = delivery.sevenDayPlan || [];
  const scripts = delivery.scripts || [];
  const safetyAudit = delivery.safetyAudit || [];
  const actions = delivery.actionPlan || [];
  const evidenceSnapshot = state.activeProject?.evidenceSnapshot || {};
  $("#deliveryEvidenceState").textContent =
    `已生成：本轮扫描${evidenceSnapshot.scannedCandidates ?? "—"}条、匹配${evidenceSnapshot.matchedCandidates ?? contents.length}条；交付${creators.length}个对标博主、${contents.length}条内容、${plans.length}天选题、${scripts.length}条口播。`;
  $("#deliveryReport").className = "delivery-report";
  $("#deliveryReport").innerHTML = `
    <header class="delivery-cover">
      <span>AI CONTENT ACQUISITION · CLIENT EDITION</span>
      <h1>${escapeHtml(cover.title || "短视频获客启动方案")}</h1>
      <p>${escapeHtml(cover.subtitle || "")}</p>
      <div><strong>${escapeHtml(cover.clientName || state.activeProject?.profile?.name || "")}</strong><time>${escapeHtml(cover.generatedAt || new Date().toLocaleDateString("zh-CN"))}</time></div>
    </header>

    <section class="delivery-section summary-section">
      <span class="delivery-index">01</span>
      <div>
        <h2>执行摘要</h2>
        <blockquote>${escapeHtml(summary.conclusion || "")}</blockquote>
        <div class="delivery-summary-grid">
          <div><span>最大机会</span><strong>${escapeHtml(summary.biggestOpportunity || "")}</strong></div>
          <div><span>未来7天优先级</span><strong>${escapeHtml(summary.priority || "")}</strong></div>
        </div>
      </div>
    </section>

    <section class="delivery-section">
      <span class="delivery-index">02</span>
      <div>
        <h2>业务与账号诊断</h2>
        <div class="delivery-diagnosis-grid">
          <div><span>一句话定位</span><strong>${escapeHtml(diagnosis.positioning || "")}</strong></div>
          <div><span>优先付费用户</span><strong>${escapeHtml(diagnosis.targetBuyer || "")}</strong></div>
          <div class="wide"><span>当前最大阻碍</span><strong>${escapeHtml(diagnosis.currentProblem || "")}</strong></div>
        </div>
        <div class="delivery-three-columns">
          <div><h3>事实依据</h3>${deliveryList(diagnosis.evidence, "当前证据不足")}</div>
          <div><h3>分析假设</h3>${deliveryList(diagnosis.assumptions, "暂无额外假设")}</div>
          <div><h3>需要确认</h3>${deliveryList(diagnosis.questionsToVerify, "暂无待确认项")}</div>
        </div>
      </div>
    </section>

    <section class="delivery-section">
      <span class="delivery-index">03</span>
      <div>
        <h2>对标博主</h2>
        <p class="delivery-caption">只借业务路径、选题机制和证据形式，不复制人设与独特表达。</p>
        <div class="delivery-card-grid">
          ${creators.length ? creators.map((item) => `
            <article class="delivery-evidence-card">
              <div class="delivery-card-head"><strong>${escapeHtml(item.name || "账号待核验")}</strong><span>${escapeHtml(item.platform || "")} · ${escapeHtml(String(item.followers ?? "未公开/待核验"))}</span></div>
              <p><b>相关原因</b>${escapeHtml(item.whyRelevant || "")}</p>
              <p><b>值得借鉴</b>${escapeHtml(item.learn || "")}</p>
              <p><b>不要照搬</b>${escapeHtml(item.avoid || "")}</p>
              <small>依据：${escapeHtml(item.evidence || "待补")}</small>
              ${deliveryLink(item.url, "打开主页")}
            </article>
          `).join("") : `<p class="delivery-empty">真实对标不足，需要继续采集。</p>`}
        </div>
      </div>
    </section>

    <section class="delivery-section">
      <span class="delivery-index">04</span>
      <div>
        <h2>对标内容拆解</h2>
        <div class="delivery-content-list">
          ${contents.length ? contents.map((item, index) => `
            <article>
              <span class="content-number">${String(index + 1).padStart(2, "0")}</span>
              <div>
                <h3>${escapeHtml(item.title || "")}</h3>
                <p class="delivery-meta">${escapeHtml(item.platform || "")} · @${escapeHtml(item.author || "")} · 适配分 ${escapeHtml(String(item.score ?? "待评估"))} · ${escapeHtml(displayPublicMetrics(item.publicMetrics))}</p>
                <p><b>有效机制：</b>${escapeHtml(item.whyItWorks || "")}</p>
                <p><b>借鉴结构：</b>${escapeHtml(item.borrowMechanism || "")}</p>
                <p><b>你的改法：</b>${escapeHtml(item.adaptation || "")}</p>
                ${deliveryLink(item.url)}
              </div>
            </article>
          `).join("") : `<p class="delivery-empty">当前没有足够的真实对标内容。</p>`}
        </div>
      </div>
    </section>

    <section class="delivery-section">
      <span class="delivery-index">05</span>
      <div>
        <h2>未来7天选题计划</h2>
        <div class="seven-day-grid">
          ${plans.map((item) => `
            <article>
              <div><span>DAY ${escapeHtml(item.day)}</span><b>${escapeHtml(item.intent || "")}</b></div>
              <h3>${escapeHtml(item.topic || "")}</h3>
              <p class="plan-hook">${escapeHtml(item.hook || "")}</p>
              ${deliveryList(item.outline)}
              <small>承接：${escapeHtml(item.cta || "")}</small>
            </article>
          `).join("")}
        </div>
      </div>
    </section>

    <section class="delivery-section">
      <span class="delivery-index">06</span>
      <div>
        <h2>3条完整口播初稿（拍前核验）</h2>
        <div class="delivery-script-list">
          ${scripts.map((item, index) => `
            <article>
              <div class="script-label">SCRIPT ${index + 1} · ${escapeHtml(item.objective || "")}</div>
              <h3>${escapeHtml(item.cover || "")}</h3>
              <p class="script-title">${escapeHtml(item.title || "")}</p>
              <strong>开头：${escapeHtml(item.hook || "")}</strong>
              <pre>${escapeHtml(item.script || "")}</pre>
              <p><b>结尾承接：</b>${escapeHtml(item.cta || "")}</p>
              <div class="fact-check"><b>拍摄前确认</b>${deliveryList(item.factCheck, "无额外事实项")}</div>
            </article>
          `).join("")}
        </div>
        <div class="safety-audit">
          <h3>事实审稿记录</h3>
          <p>已独立检查口播中的第一人称经历、案例、数字结果与稀缺性表达。</p>
          ${deliveryList(safetyAudit, "未发现需要改写的未经确认说法")}
        </div>
      </div>
    </section>

    <section class="delivery-section">
      <span class="delivery-index">07</span>
      <div>
        <h2>行动清单与交付边界</h2>
        <div class="delivery-action-grid">
          ${actions.map((item) => `
            <div><span>${escapeHtml(item.period || "")}</span><strong>${escapeHtml(item.action || "")}</strong><small>成功信号：${escapeHtml(item.successSignal || "")}</small></div>
          `).join("")}
        </div>
        <div class="scope-boundary"><h3>本次不包含</h3>${deliveryList(delivery.scopeBoundary)}</div>
      </div>
    </section>
  `;
}

function selectDeliveryProject(id) {
  const project = state.projects.find((item) => item.id === id);
  if (!project) return;
  state.activeProject = project;
  fillDeliveryForm(project);
  renderDeliveryProjects();
  renderDeliveryReport(project.delivery);
}

function newDeliveryProject() {
  state.activeProject = blankDeliveryProject();
  fillDeliveryForm(state.activeProject);
  renderDeliveryProjects();
  renderDeliveryReport(null);
  $("#deliveryName").focus();
}

async function saveDeliveryProject(button = $("#saveDeliveryProject"), quiet = false) {
  const project = collectDeliveryProject();
  if (!project.profile.name || !project.profile.offer || !project.profile.customer) {
    throw new Error("请至少填写项目名称、目标付费用户和产品服务。");
  }
  setButtonLoading(button, true, "保存中…");
  try {
    const result = await api("/api/projects", {
      method: "POST",
      body: JSON.stringify(project),
    });
    state.activeProject = result.project;
    const index = state.projects.findIndex((item) => item.id === result.project.id);
    if (index >= 0) state.projects[index] = result.project;
    else state.projects.unshift(result.project);
    fillDeliveryForm(result.project);
    renderDeliveryProjects();
    if (!quiet) toast("客户项目已保存在本机。");
    return result.project;
  } finally {
    setButtonLoading(button, false);
  }
}

async function generateDelivery() {
  const button = $("#generateDelivery");
  try {
    const project = collectDeliveryProject();
    if (!project.profile.name || !project.profile.offer || !project.profile.customer) {
      return toast("请至少填写项目名称、目标付费用户和产品服务。", "error");
    }
    setButtonLoading(button, true, "正在生成整套交付…");
    $("#deliveryEvidenceState").textContent = "正在重评本空间最多60条线索、生成报告并进行独立事实审稿，通常需要2–3分钟。";
    $("#deliveryReport").className = "delivery-report";
    $("#deliveryReport").innerHTML = $("#loadingTemplate").innerHTML;
    const { project: saved, delivery } = await api("/api/deliveries/generate", {
      method: "POST",
      body: JSON.stringify({ project }),
    });
    state.activeProject = saved;
    const index = state.projects.findIndex((item) => item.id === saved.id);
    if (index >= 0) state.projects[index] = saved;
    else state.projects.unshift(saved);
    fillDeliveryForm(saved);
    renderDeliveryProjects();
    renderDeliveryReport(delivery);
    toast("标准交付已生成并自动保存。");
  } catch (error) {
    renderDeliveryReport(state.activeProject?.delivery || null);
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function syncDeliveryRadar() {
  const button = $("#syncDeliveryRadar");
  const project = collectDeliveryProject();
  if (!project.profile.name || !project.profile.industry || !project.profile.customer || !project.profile.offer) {
    return toast("请先填写项目名称、赛道、目标付费用户和产品服务。", "error");
  }
  setButtonLoading(button, true, "正在打开客户空间…");
  try {
    const saved = await saveDeliveryProject($("#saveDeliveryProject"), true);
    const space = await api("/api/workspaces", {
      method: "POST", body: JSON.stringify({ projectId: saved.id }),
    });
    enterSpace(space.id, "profile");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function printDelivery() {
  if (!state.delivery) return;
  document.body.classList.add("printing-delivery");
  window.print();
  setTimeout(() => document.body.classList.remove("printing-delivery"), 500);
}

function exportReport() {
  const report = state.report;
  if (!report) return;
  const lines = [
    `# 每日对标雷达晨报`,
    "",
    `生成时间：${formatTime(report.generatedAt)}`,
    `监测赛道：${state.config?.niche || ""}`,
    `数据状态：${report.statusLabel}`,
    "",
    "## 今日优先拍",
    "",
  ];
  for (const [index, item] of (report.shootNow || []).entries()) {
    lines.push(
      `### ${index + 1}. ${item.title}`,
      `- 平台：${item.platformLabel}`,
      `- 账号：${item.author}`,
      `- 适配分：${item.score}`,
      `- 标签：${item.labels.join("、")}`,
      `- 开头：${item.hook || ""}`,
      `- 链接：${item.url || ""}`,
      "",
    );
  }
  lines.push("## 趋势信号", "", ...(report.trends || []).map((item) => `- ${item.name}：${item.count}条，${item.direction}`));
  const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `每日对标雷达-${new Date().toISOString().slice(0, 10)}.md`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function updateStudioProgress(step) {
  $$(".studio-progress span").forEach((item, index) => {
    item.classList.toggle("active", index < step);
    item.classList.toggle("current", index === step - 1);
  });
}

function setStudioSourceDuration(value = 0) {
  state.studio.sourceDuration = Number(value) || 0;
  const option = $('#studioDuration option[value="source"]');
  const canMatchSource = state.studio.sourceDuration > 0 && state.studio.sourceDuration <= 600;
  option.disabled = !canMatchSource;
  option.textContent = !state.studio.sourceDuration
    ? "跟随原视频（采集后可选）"
    : canMatchSource
      ? `跟随原视频（${Math.round(state.studio.sourceDuration)}秒）`
      : `原视频${Math.round(state.studio.sourceDuration / 60)}分钟（等长改写最多10分钟）`;
  if (!canMatchSource && $("#studioDuration").value === "source") {
    $("#studioDuration").value = "60";
  }
}

function studioSourceFromSelected() {
  const item = selectedCandidate();
  if (!item) {
    toast("请先在推荐首页或内容线索池选择一条内容。", "error");
    return;
  }
  $("#studioSourceUrl").value = item.url || "";
  $("#studioSourceText").value = item.transcript || item.hook || item.title || "";
  setStudioSourceDuration(0);
  state.studio.result = null;
  renderStudioResult(null);
  $("#studioScriptStatus").textContent = `已带入：${item.title}`;
  switchView("studio");
  updateStudioProgress(1);
  toast("已把雷达内容带入口播生产线。");
}

async function extractStudioSource() {
  const button = $("#studioExtractSource");
  const url = $("#studioSourceUrl").value.trim();
  if (!url) return toast("请先粘贴对标链接。", "error");
  setButtonLoading(button, true, "正在读取作品文案…");
  $("#studioScriptStatus").textContent = "正在查找已有原文和抖音官方作品文本，需要本机转写时可能耗时几分钟…";
  try {
    const { source } = await api("/api/studio/source", {
      method: "POST",
      body: JSON.stringify({ url }),
    });
    $("#studioSourceText").value = source.text || source.title || "";
    setStudioSourceDuration(source.duration);
    state.studio.result = null;
    renderStudioResult(null);
    $("#studioScriptStatus").textContent =
      `已取得文案：${source.title || "抖音视频"}${source.duration ? `（${formatDuration(source.duration)}）` : ""}${source.method ? ` · ${source.method}` : ""}` +
      (state.studio.sourceDuration > 600 ? "。完整原文已保留；改写目标最多10分钟。" : "");
    toast(state.studio.sourceDuration > 600
      ? "完整语音文案已采集；请选择较短的改写时长。"
      : "抖音视频语音文案已采集，可直接编辑或一键改写。");
  } catch (error) {
    $("#studioScriptStatus").textContent = `采集失败：${error.message}`;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function currentStudioScript() {
  const editor = $("#studioRewrittenText");
  return editor ? editor.value.trim() : String(state.studio.result?.script || "").trim();
}

function selectedStudioDuration() {
  return resolveStudioDuration(
    $("#studioDuration").value,
    state.studio.sourceDuration,
  );
}

function syncStudioRewrittenText() {
  if (!state.studio.result) return;
  state.studio.result.script = $("#studioRewrittenText").value;
  state.studio.result.subtitleLines = [];
}

function renderStudioResult(result) {
  if (!result) {
    $("#studioRewrittenText").value = "";
    return;
  }
  $("#studioRewrittenText").value = result.script || "";
  $("#studioCoverText").value = result.cover || result.title || "";
  $("#studioAudioTitle").textContent = result.title || "原创口播";
  $("#studioAvatarCaption").textContent = result.cover || result.title || "原创口播";
  updateStudioCoverPreview();
  updateStudioProgress(2);
}

async function generateStudioScript() {
  const button = $("#studioGenerateScript");
  const sourceText = $("#studioSourceText").value.trim();
  if (!sourceText) return toast("请先粘贴原文、转写或核心选题。", "error");
  setButtonLoading(button, true, "正在编辑改写…");
  $("#studioScriptStatus").textContent = "正在重做开头、正文结构和口播表达…";
  try {
    const { result } = await api("/api/studio/script", {
      method: "POST",
      body: JSON.stringify({
        source: {
          url: $("#studioSourceUrl").value.trim(),
          title: sourceText.split(/\n/)[0].slice(0, 100),
          text: sourceText,
        },
        durationSeconds: selectedStudioDuration(),
        goal: $("#studioGoal").value,
        tone: $("#studioTone").value,
      }),
    });
    state.studio.result = result;
    $("#studioScriptStatus").textContent = "改写文案已生成，可直接在上方文本框继续修改";
    renderStudioResult(result);
    toast("改写文案已生成。");
  } catch (error) {
    $("#studioScriptStatus").textContent = "生成失败，请检查输入后重试";
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function populateStudioVoices() {
  const select = $("#studioVoice");
  if (!("speechSynthesis" in window)) {
    select.innerHTML = `<option value="">当前浏览器不支持语音试听</option>`;
    return;
  }
  const previous = select.value;
  const voices = window.speechSynthesis.getVoices();
  const preferred = voices.filter((voice) => /zh|Chinese|中文/i.test(`${voice.lang} ${voice.name}`));
  const list = preferred.length ? preferred : voices;
  select.innerHTML = list.length
    ? list.map((voice) => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.name)} · ${escapeHtml(voice.lang)}</option>`).join("")
    : `<option value="">系统默认中文音色</option>`;
  if (list.some((voice) => voice.name === previous)) select.value = previous;
}

function previewStudioVoice() {
  const script = currentStudioScript();
  if (!script) return toast("请先生成或填写改写文案。", "error");
  if (!("speechSynthesis" in window)) return toast("当前浏览器不支持本地语音试听。", "error");
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(script);
  const voiceName = $("#studioVoice").value;
  utterance.voice = window.speechSynthesis.getVoices().find((voice) => voice.name === voiceName) || null;
  utterance.lang = utterance.voice?.lang || "zh-CN";
  utterance.rate = Number($("#studioRate").value) || 1;
  utterance.onstart = () => {
    $(".studio-audio-stage").classList.add("playing");
    updateStudioProgress(2);
  };
  utterance.onend = () => $(".studio-audio-stage").classList.remove("playing");
  utterance.onerror = () => $(".studio-audio-stage").classList.remove("playing");
  window.speechSynthesis.speak(utterance);
}

function stopStudioVoice() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  $(".studio-audio-stage").classList.remove("playing");
}

function setStudioVoiceSample(file, duration) {
  if (!file) return;
  if (state.studio.sampleAudioUrl) URL.revokeObjectURL(state.studio.sampleAudioUrl);
  state.studio.sampleAudioUrl = URL.createObjectURL(file);
  $("#studioVoiceSamplePreview").src = state.studio.sampleAudioUrl;
  $("#studioVoiceSampleCard").hidden = false;
  $("#studioVoiceSampleCard small").textContent =
    `已录制 ${duration.toFixed(1)} 秒，仅作为音色训练样本`;
}

function setStudioCloneAudioFile(file, title = "") {
  if (!file) return;
  if (state.studio.audioUrl) URL.revokeObjectURL(state.studio.audioUrl);
  state.studio.cloneAudioFile = file;
  state.studio.audioUrl = URL.createObjectURL(file);
  $("#studioAudioPreview").src = state.studio.audioUrl;
  $("#studioCloneAudioCard").hidden = false;
  $("#studioAudioPreview").onloadedmetadata = () => {
    const duration = Number($("#studioAudioPreview").duration) || 0;
    const target = selectedStudioDuration();
    state.studio.cloneAudioDuration = duration;
    $("#studioCloneAudioCard small").textContent =
      `实际 ${duration.toFixed(1)} 秒 · 目标约 ${target} 秒，请试听确认`;
    if (duration < target * 0.75) {
      $("#studioCloneStatus").textContent =
        `配音只有 ${duration.toFixed(1)} 秒，建议重新生成接近 ${target} 秒的改写文案`;
    }
    updateStudioAvatarAudioChoice();
  };
  $("#studioAudioTitle").textContent = title || file.name;
  const cloneChoice = $('input[name="studioAvatarAudioSource"][value="clone"]');
  cloneChoice.checked = true;
  updateStudioAvatarAudioChoice();
  updateStudioProgress(3);
}

function setStudioOtherAudioFile(file, title = "") {
  if (!file) return;
  if (state.studio.otherAudioUrl) URL.revokeObjectURL(state.studio.otherAudioUrl);
  state.studio.otherAudioFile = file;
  state.studio.otherAudioUrl = URL.createObjectURL(file);
  $("#studioOtherAudioPreview").src = state.studio.otherAudioUrl;
  $("#studioOtherAudioPreview").hidden = false;
  $("#studioOtherAudioPreview").onloadedmetadata = () => {
    state.studio.otherAudioDuration =
      Number($("#studioOtherAudioPreview").duration) || 0;
    updateStudioAvatarAudioChoice();
  };
  const otherChoice = $('input[name="studioAvatarAudioSource"][value="other"]');
  otherChoice.checked = true;
  updateStudioAvatarAudioChoice();
  if (title) $("#studioOtherAudioChoiceStatus").textContent = title;
  updateStudioProgress(3);
}

function handleStudioOtherAudio(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  setStudioOtherAudioFile(file, `已上传：${file.name}`);
  toast("其他已授权配音已载入，可试听后用于数字人合成。");
}

async function generateStudioOtherVoice() {
  const button = $("#studioGenerateOtherVoice");
  const script = currentStudioScript();
  if (!script) return toast("请先生成或填写改写文案。", "error");
  setButtonLoading(button, true, "正在生成其他音色…");
  try {
    const response = await fetch(scoped("/api/studio/speech/system"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: script,
        voice: $("#studioOtherVoice").value,
        rate: Number($("#studioRate").value) || 1,
      }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "其他音色配音生成失败。");
    }
    const blob = await response.blob();
    const voiceLabel =
      $("#studioOtherVoice").selectedOptions?.[0]?.textContent || "其他音色";
    const file = new File([blob], `${voiceLabel}.mp3`, {
      type: blob.type || "audio/mpeg",
    });
    setStudioOtherAudioFile(file, `${voiceLabel} · 已生成并可试听`);
    toast("其他音色配音已生成，请试听确认。");
  } catch (error) {
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function updateStudioAvatarAudioChoice() {
  const source =
    $('input[name="studioAvatarAudioSource"]:checked')?.value || "clone";
  const usingOther = source === "other";
  $("#studioOtherAudioPanel").hidden = !usingOther;
  $("#studioCloneAudioChoiceStatus").textContent = state.studio.cloneAudioFile
    ? "已生成并可试听"
    : "请先在上一步生成并试听";
  $("#studioOtherAudioChoiceStatus").textContent = state.studio.otherAudioFile
    ? `已上传：${state.studio.otherAudioFile.name}`
    : "可选中文系统音色，或上传已授权配音";
  const selectedFile = usingOther
    ? state.studio.otherAudioFile
    : state.studio.cloneAudioFile;
  const selectedDuration = usingOther
    ? state.studio.otherAudioDuration
    : state.studio.cloneAudioDuration;
  $("#studioAvatarStatus").textContent = selectedFile
    ? `已选择${usingOther ? "其他音色配音" : "我的克隆音色配音"}${selectedDuration ? ` · ${selectedDuration.toFixed(1)} 秒` : ""}，请上传参考视频`
    : usingOther
      ? "请选择其他音色生成配音，或上传已授权配音"
      : "请先生成并试听我的克隆音色配音";
}

function selectedStudioAvatarAudio() {
  const source =
    $('input[name="studioAvatarAudioSource"]:checked')?.value || "clone";
  return {
    source,
    file:
      source === "other"
        ? state.studio.otherAudioFile
        : state.studio.cloneAudioFile,
  };
}

function recorderExtension(mimeType = "") {
  if (/ogg/i.test(mimeType)) return "ogg";
  if (/mp4|m4a/i.test(mimeType)) return "m4a";
  return "webm";
}

async function trainStudioVoice(file, duration) {
  const button = $("#studioRecordVoice");
  const form = new FormData();
  form.append("audio", file);
  form.append("consent", "true");
  form.append(
    "demoText",
    (currentStudioScript() || "你好，这是我的专属口播音色。").slice(0, 260),
  );
  setButtonLoading(button, true, "正在克隆音色…");
  $("#studioCloneStatus").textContent = `已录制 ${duration.toFixed(1)} 秒，正在训练音色…`;
  try {
    const result = await api("/api/studio/speech/clone", {
      method: "POST",
      body: form,
    });
    state.studio.voiceReady = [2, 4].includes(Number(result.status?.status));
    $("#studioCloneStatus").textContent = state.studio.voiceReady
      ? `音色克隆完成 · 剩余训练次数 ${result.status.availableTrainingTimes}`
      : "音色仍在训练，请稍后再试";
    if (state.studio.voiceReady) toast("你的音色已经克隆完成。");
  } catch (error) {
    $("#studioCloneStatus").textContent = error.message;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
    button.textContent = "重新现场录音";
  }
}

function stopStudioRecording() {
  const recorder = state.studio.recorder;
  if (recorder?.state === "recording") recorder.stop();
}

async function toggleStudioRecording() {
  stopStudioVoice();
  if (state.studio.recorder?.state === "recording") {
    stopStudioRecording();
    return;
  }
  if (!state.studio.capabilities?.speech?.ready) {
    return toast("豆包语音服务还没有配置完成。", "error");
  }
  if (!$("#studioVoiceConsent").checked) {
    return toast("请先确认声音授权。", "error");
  }
  if (!navigator.mediaDevices?.getUserMedia || !("MediaRecorder" in window)) {
    return toast("当前浏览器不支持现场录音，请改用上传音频。", "error");
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    const supportedTypes = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/mp4",
    ];
    const mimeType =
      supportedTypes.find((type) => MediaRecorder.isTypeSupported(type)) || "";
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    state.studio.recorder = recorder;
    state.studio.recordStream = stream;
    state.studio.recordChunks = [];
    state.studio.recordStartedAt = Date.now();
    recorder.ondataavailable = (event) => {
      if (event.data?.size) state.studio.recordChunks.push(event.data);
    };
    recorder.onstop = async () => {
      clearInterval(state.studio.recordTimer);
      state.studio.recordTimer = null;
      stream.getTracks().forEach((track) => track.stop());
      const duration = (Date.now() - state.studio.recordStartedAt) / 1000;
      const blob = new Blob(state.studio.recordChunks, {
        type: recorder.mimeType || "audio/webm",
      });
      const file = new File(
        [blob],
        `现场录音.${recorderExtension(blob.type)}`,
        { type: blob.type || "audio/webm" },
      );
      state.studio.recorder = null;
      state.studio.recordStream = null;
      $("#studioRecordVoice").classList.remove("recording");
      $(".studio-audio-stage").classList.remove("playing");
      if (duration < 5) {
        $("#studioRecordVoice").textContent = "重新开始录音";
        $("#studioCloneStatus").textContent = "录音不足 5 秒，请重新录制";
        return toast("录音至少需要 5 秒，建议连续录制 15—30 秒。", "error");
      }
      setStudioVoiceSample(file, duration);
      await trainStudioVoice(file, duration);
    };
    recorder.start(500);
    const button = $("#studioRecordVoice");
    button.classList.add("recording");
    button.textContent = "停止并克隆音色";
    $(".studio-audio-stage").classList.add("playing");
    state.studio.recordTimer = setInterval(() => {
      const seconds = (Date.now() - state.studio.recordStartedAt) / 1000;
      $("#studioCloneStatus").textContent =
        seconds < 15
          ? `正在录音 ${seconds.toFixed(1)} 秒 · 建议至少录到 15 秒`
          : `正在录音 ${seconds.toFixed(1)} 秒 · 可以停止`;
      if (seconds >= 30) stopStudioRecording();
    }, 250);
  } catch (error) {
    state.studio.recordStream?.getTracks().forEach((track) => track.stop());
    $("#studioRecordVoice").classList.remove("recording");
    $("#studioCloneStatus").textContent = "未取得麦克风权限";
    toast("无法使用麦克风，请允许浏览器访问麦克风。", "error");
  }
}

async function generateStudioCloudVoice() {
  const button = $("#studioGenerateCloudVoice");
  const script = currentStudioScript();
  if (!script) return toast("请先生成或填写改写文案。", "error");
  if (!state.studio.capabilities?.speech?.ready) {
    return toast("豆包语音服务还没有配置完成。", "error");
  }
  setButtonLoading(button, true, "正在生成配音…");
  $("#studioCloneStatus").textContent = "豆包正在用你的音色生成口播…";
  try {
    const response = await fetch(scoped("/api/studio/speech"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: script,
        rate: Number($("#studioRate").value) || 1,
      }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "克隆配音生成失败。");
    }
    const blob = await response.blob();
    const file = new File([blob], "豆包克隆配音.mp3", {
      type: blob.type || "audio/mpeg",
    });
    setStudioCloneAudioFile(file, "豆包克隆配音 · 已生成");
    const download = $("#studioAudioDownload");
    download.href = state.studio.audioUrl;
    download.hidden = false;
    state.studio.voiceReady = true;
    $("#studioCloneStatus").textContent = "克隆配音已生成，请在下方播放器完整试听";
    toast("克隆配音已生成，可以试听后进入数字人步骤。");
  } catch (error) {
    $("#studioCloneStatus").textContent = error.message;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

async function refreshStudioSpeechStatus() {
  if (!state.studio.capabilities?.speech?.ready) return;
  try {
    const { status } = await api("/api/studio/speech/status");
    state.studio.voiceReady = [2, 4].includes(Number(status.status));
    $("#studioCloneStatus").textContent = state.studio.voiceReady
      ? `已有可用克隆音色 · 剩余训练次数 ${status.availableTrainingTimes}`
      : status.status === 1
        ? "音色正在训练中"
        : "音色槽位已就绪，请现场录音完成克隆";
  } catch (error) {
    $("#studioCloneStatus").textContent = error.message;
  }
}

function handleStudioPortrait(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  if (state.studio.portraitUrl) URL.revokeObjectURL(state.studio.portraitUrl);
  state.studio.portraitUrl = URL.createObjectURL(file);
  const preview = $("#studioAvatarVideo");
  preview.src = state.studio.portraitUrl;
  preview.style.display = "block";
  $(".studio-avatar-placeholder").style.display = "none";
  $("#studioAvatarResultCard").hidden = true;
  preview.onloadedmetadata = () => {
    state.studio.portraitDuration = Number(preview.duration) || 0;
    const selectedAudio = selectedStudioAvatarAudio();
    const audioDuration =
      selectedAudio.source === "other"
        ? state.studio.otherAudioDuration
        : state.studio.cloneAudioDuration;
    $("#studioAvatarStatus").textContent =
      `${file.name} · 视频 ${state.studio.portraitDuration.toFixed(1)} 秒` +
      (audioDuration > state.studio.portraitDuration
        ? ` · 将自动往返循环到配音的 ${audioDuration.toFixed(1)} 秒`
        : " · 已载入");
  };
  $("#studioAvatarStatus").textContent = `${file.name} · 正在读取视频时长`;
  updateStudioProgress(3);
}

async function pollStudioAvatar(taskId) {
  for (let attempt = 0; attempt < 130; attempt += 1) {
    const { result } = await api(`/api/studio/avatar/status?taskId=${encodeURIComponent(taskId)}`);
    const progress = Math.max(0, Math.min(100, Number(result.progress) || 0));
    $("#studioAvatarStatus").textContent = `火山引擎正在生成视频 · ${progress}%`;
    if (result.resultUrl) {
      showStudioAvatarResult(taskId);
      updateStudioProgress(4);
      return result;
    }
    if (/fail|error/i.test(String(result.status || ""))) {
      throw new Error(result.message || "视频生成失败，请更换素材后重试。");
    }
    await new Promise((resolve) => setTimeout(resolve, 7000));
  }
  throw new Error("视频仍在生成，请稍后再次查询。");
}

function showStudioAvatarResult(taskId) {
  const mediaUrl =
    scoped(`/api/studio/avatar/media?taskId=${encodeURIComponent(taskId)}`);
  const video = $("#studioAvatarResultVideo");
  video.src = mediaUrl;
  video.load();
  video.oncanplay = () => {
    $("#studioAvatarStatus").textContent = "视频已生成，可以在下方播放预览";
  };
  video.onerror = () => {
    $("#studioAvatarStatus").textContent =
      "生成结果已返回，正在准备浏览器兼容版本，请稍后点击播放器重试";
  };
  const download = $("#studioAvatarDownload");
  download.href = `${mediaUrl}&download=1`;
  $("#studioAvatarResultCard").hidden = false;
  $("#studioAvatarStatus").textContent =
    "视频已生成，正在准备浏览器兼容预览（不会再次调用生成服务）…";
  localStorage.setItem(spaceKey("studio-avatar-task-id"), taskId);
}

function showLatestStudioAvatarResult() {
  const mediaUrl = scoped("/api/studio/avatar/latest");
  const video = $("#studioAvatarResultVideo");
  video.src = mediaUrl;
  video.load();
  video.oncanplay = () => {
    $("#studioAvatarStatus").textContent =
      "已恢复生成视频，可以在下方播放预览";
  };
  video.onerror = () => {
    $("#studioAvatarStatus").textContent =
      "本地视频仍无法播放，请使用预览区右上角下载";
  };
  $("#studioAvatarDownload").href = `${mediaUrl}&download=1`;
  $("#studioAvatarResultCard").hidden = false;
  $("#studioAvatarStatus").textContent = "正在恢复刚才生成的视频…";
  updateStudioProgress(4);
}

async function restoreLatestStudioAvatarResult() {
  try {
    const latest = await api("/api/studio/avatar/latest/status");
    if (latest.available) showLatestStudioAvatarResult();
  } catch {
    // There is no local recovery video yet.
  }
}

async function restoreStudioAvatarTask() {
  const taskId = localStorage.getItem(spaceKey("studio-avatar-task-id"));
  if (!taskId) {
    await restoreLatestStudioAvatarResult();
    return;
  }
  try {
    const { result } = await api(
      `/api/studio/avatar/status?taskId=${encodeURIComponent(taskId)}`,
    );
    if (result.resultUrl) {
      showStudioAvatarResult(taskId);
      return;
    }
    if (!/fail|error/i.test(String(result.status || ""))) {
      $("#studioAvatarStatus").textContent = "正在恢复上次未完成的视频任务…";
      await pollStudioAvatar(taskId);
    }
  } catch {
    await restoreLatestStudioAvatarResult();
  }
}

async function requestStudioAvatar() {
  const button = $("#studioGenerateAvatar");
  if (!$("#studioCoverText").value.trim()) return toast("请先填写封面标题。", "error");
  const video = $("#studioPortraitFile").files?.[0];
  const selectedAudio = selectedStudioAvatarAudio();
  const audio = selectedAudio.file;
  if (!video) return toast("请先上传或录制参考口播视频。", "error");
  if (!audio) {
    return toast(
      selectedAudio.source === "other"
        ? "请先上传其他已授权的完整配音。"
        : "请先用我的克隆音色生成完整配音。",
      "error",
    );
  }
  if (!$("#studioAvatarConsent").checked) {
    return toast("请确认人物与声音授权。", "error");
  }
  if (!state.studio.capabilities?.avatar?.ready) {
    return toast("数字人服务还没有配置 API Key。页面下方有接入清单。", "error");
  }
  const form = new FormData();
  form.append("video", video);
  form.append("audio", audio);
  form.append("audioSource", selectedAudio.source);
  form.append("consent", "true");
  form.append("alignAudio", "true");
  form.append("reverseLoop", "true");
  setButtonLoading(button, true, "上传并提交中…");
  $("#studioAvatarResultCard").hidden = true;
  $("#studioAvatarStatus").textContent = "正在安全上传视频和音频…";
  try {
    const { task } = await api("/api/studio/avatar", {
      method: "POST",
      body: form,
    });
    localStorage.setItem(spaceKey("studio-avatar-task-id"), task.taskId);
    $("#studioAvatarStatus").textContent = "任务已提交，正在排队生成…";
    toast("视频改口型任务已提交。");
    await pollStudioAvatar(task.taskId);
    toast("数字人口播已生成。");
  } catch (error) {
    $("#studioAvatarStatus").textContent = error.message;
    toast(error.message, "error");
  } finally {
    setButtonLoading(button, false);
  }
}

function studioSubtitleLines() {
  const result = state.studio.result || {};
  const currentScript = currentStudioScript();
  if (currentScript !== String(result.script || "").trim()) {
    return currentScript
      .split(/(?<=[。！？!?；;])/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  const provided = Array.isArray(result.subtitleLines) ? result.subtitleLines.filter(Boolean) : [];
  if (provided.length) return provided;
  return currentScript
    .split(/(?<=[。！？!?；;])/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function srtTime(seconds) {
  const totalMs = Math.round(Math.max(0, seconds) * 1000);
  const value = Math.floor(totalMs / 1000);
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const whole = Math.floor(value % 60);
  const milliseconds = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(whole).padStart(2, "0")},${String(milliseconds).padStart(3, "0")}`;
}

function buildStudioSrt() {
  const lines = studioSubtitleLines();
  const duration = Number(state.studio.result?.durationSeconds || selectedStudioDuration());
  const totalWeight = lines.reduce((sum, line) => sum + Math.max(4, String(line).length), 0) || 1;
  let cursor = 0;
  return lines.map((line, index) => {
    const slice = duration * (Math.max(4, String(line).length) / totalWeight);
    const start = cursor;
    cursor += slice;
    return `${index + 1}\n${srtTime(start)} --> ${srtTime(cursor)}\n${line}`;
  }).join("\n\n");
}

function downloadBlob(content, type, filename) {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function downloadStudioSrt() {
  if (!currentStudioScript()) return toast("请先填写或生成口播文案。", "error");
  downloadBlob(`\uFEFF${buildStudioSrt()}`, "text/plain;charset=utf-8", "口播字幕.srt");
  updateStudioProgress(4);
}

function updateStudioCoverPreview() {
  const title = $("#studioCoverText").value.trim() || "你的封面标题";
  const preview = $("#studioCoverPreview");
  preview.querySelector("strong").textContent = title;
  preview.style.setProperty("--studio-accent", $("#studioAccentColor").value);
}

function coverLines(context, text, maxWidth) {
  const chars = [...String(text || "")];
  const lines = [];
  let line = "";
  for (const char of chars) {
    const next = line + char;
    if (context.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = char;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 4);
}

function downloadStudioCover() {
  if (!$("#studioCoverText").value.trim()) return toast("请先填写封面标题。", "error");
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1440;
  const context = canvas.getContext("2d");
  const accent = $("#studioAccentColor").value;
  const gradient = context.createLinearGradient(0, 0, 1080, 1440);
  gradient.addColorStop(0, "#101928");
  gradient.addColorStop(1, "#26344a");
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = accent;
  context.fillRect(78, 90, 160, 12);
  context.font = "700 38px PingFang SC, Microsoft YaHei, sans-serif";
  context.fillText("AI 获客口播", 78, 180);
  context.font = "900 106px PingFang SC, Microsoft YaHei, sans-serif";
  context.fillStyle = "#ffffff";
  const lines = coverLines(context, $("#studioCoverText").value || state.studio.result.cover, 900);
  lines.forEach((line, index) => context.fillText(line, 78, 410 + index * 140));
  context.fillStyle = accent;
  context.fillRect(78, 1040, 924, 4);
  context.font = "600 34px PingFang SC, Microsoft YaHei, sans-serif";
  context.fillText(state.studio.result?.title || "每日对标雷达", 78, 1135);
  context.fillStyle = "#aeb8c5";
  context.font = "500 28px PingFang SC, Microsoft YaHei, sans-serif";
  context.fillText("选题雷达 × 原创口播 × 数字人生产线", 78, 1220);
  canvas.toBlob((blob) => {
    if (blob) downloadBlob(blob, "image/png", "口播封面.png");
  }, "image/png");
  updateStudioProgress(4);
}

function downloadStudioPackage() {
  const result = state.studio.result || {};
  if (!currentStudioScript()) return toast("请先填写或生成口播文案。", "error");
  const markdown = [
    `# ${result.title || "原创口播素材包"}`,
    "",
    `- 封面：${$("#studioCoverText").value.trim()}`,
    `- 建议字幕字号：${$("#studioSubtitleSize").value}`,
    `- 建议时长：${result.durationSeconds || selectedStudioDuration()} 秒`,
    `- 前三秒：${result.hook || ""}`,
    `- 结尾动作：${result.cta || ""}`,
    "",
    "## 完整口播",
    "",
    currentStudioScript(),
    "",
    "## 字幕",
    "",
    ...studioSubtitleLines().map((line) => `- ${line}`),
    "",
    "## 画面建议",
    "",
    ...(result.visualNotes || []).map((line) => `- ${line}`),
    "",
    "## 原创保护",
    "",
    ...(result.originalityProtection || []).map((line) => `- ${line}`),
    "",
    "## 拍摄前事实核验",
    "",
    ...(result.factCheck || []).map((line) => `- ${line}`),
  ].join("\n");
  downloadBlob(`\uFEFF${markdown}`, "text/markdown;charset=utf-8", "口播素材包.md");
  updateStudioProgress(4);
}

function renderStudioCapabilities(capabilities) {
  state.studio.capabilities = capabilities;
  const entries = [
    ["文案", capabilities.copywriting],
    ["配音", capabilities.speech],
    ["数字人", capabilities.avatar],
    ["自动发布", capabilities.publishing],
  ];
  $("#studioCapabilityGrid").innerHTML = entries.map(([label, item]) => `
    <div class="${item.ready ? "ready" : ""}">
      <span>${escapeHtml(label)}</span>
      <strong>${item.ready ? "已就绪" : "待接入"}</strong>
      <small>${escapeHtml(item.provider)}</small>
      <p>${escapeHtml(item.note)}</p>
    </div>
  `).join("");
  $("#studioSpeechBadge").textContent = capabilities.speech.ready ? "云端配音服务已配置" : "浏览器试听免 Key";
  $("#studioAvatarBadge").textContent = capabilities.avatar.ready ? "凭据已配置" : "等待服务接入";
}

function bindEvents() {
  $(".brand").addEventListener("click", (event) => {
    event.preventDefault();
    switchView("daily");
  });
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
  $$("[data-jump]").forEach((button) =>
    button.addEventListener("click", () => switchView(button.dataset.jump, button.dataset.filter)),
  );
  $("#runRadar").addEventListener("click", (event) => runRadar(event.currentTarget));
  $("#runRadarSidebar").addEventListener("click", (event) => runRadar(event.currentTarget));
  $("#scanDouyin").addEventListener("click", (event) => scanDouyin(event.currentTarget));
  for (const id of ["openBrowserSearch", "openBrowserSearchFromPool"]) {
    $(`#${id}`).addEventListener("click", () => {
      switchView("operations");
      douyinOps.show("ideas");
    });
  }
  $("#exportReport").addEventListener("click", exportReport);
  $("#saveConfig").addEventListener("click", (event) => saveConfig(event.currentTarget));
  $("#saveProfile").addEventListener("click", (event) => saveConfig(event.currentTarget));
  $("#generateRewrite").addEventListener("click", generateRewrite);
  $("#studioUseRadar").addEventListener("click", studioSourceFromSelected);
  $("#studioExtractSource").addEventListener("click", extractStudioSource);
  $("#studioSourceUrl").addEventListener("input", () => setStudioSourceDuration(0));
  $("#studioGenerateScript").addEventListener("click", generateStudioScript);
  $("#studioRewrittenText").addEventListener("input", syncStudioRewrittenText);
  $("#studioPreviewVoice").addEventListener("click", previewStudioVoice);
  $("#studioStopVoice").addEventListener("click", stopStudioVoice);
  $("#studioRecordVoice").addEventListener("click", toggleStudioRecording);
  $("#studioGenerateCloudVoice").addEventListener("click", generateStudioCloudVoice);
  $$('input[name="studioAvatarAudioSource"]').forEach((input) =>
    input.addEventListener("change", updateStudioAvatarAudioChoice),
  );
  $("#studioGenerateOtherVoice").addEventListener("click", generateStudioOtherVoice);
  $("#studioOtherAudioFile").addEventListener("change", handleStudioOtherAudio);
  $("#studioPortraitFile").addEventListener("change", handleStudioPortrait);
  $("#studioGenerateAvatar").addEventListener("click", requestStudioAvatar);
  $("#studioDownloadSrt").addEventListener("click", downloadStudioSrt);
  $("#studioDownloadCover").addEventListener("click", downloadStudioCover);
  $("#studioDownloadPackage").addEventListener("click", downloadStudioPackage);
  $("#studioCoverText").addEventListener("input", updateStudioCoverPreview);
  $("#studioAccentColor").addEventListener("input", updateStudioCoverPreview);
  $("#studioRate").addEventListener("input", () => {
    $("#studioRateValue").textContent = `${Number($("#studioRate").value).toFixed(1)}×`;
  });
  $("#reviewData").addEventListener("click", reviewData);
  $("#videoFile").addEventListener("change", handleVideoFileChange);
  $("#resetVideoDiagnosis").addEventListener("click", () => {
    resetVideoDiagnosisContext({ keepFile: false, keepPurpose: false });
    toast("已清空本次视频诊断。");
  });
  $("#prefillVideoContext").addEventListener("click", prefillVideoContext);
  $("#generateVideoDiagnosis").addEventListener("click", generateVideoDiagnosis);
  $("#videoPurposeChoices").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-purpose]");
    if (!button) return;
    state.videoDiagnosis.purpose = button.dataset.purpose;
    $$("#videoPurposeChoices button").forEach((item) => item.classList.toggle("active", item === button));
  });
  $("#newDeliveryProject").addEventListener("click", newDeliveryProject);
  $("#saveDeliveryProject").addEventListener("click", async (event) => {
    try {
      await saveDeliveryProject(event.currentTarget);
    } catch (error) {
      toast(error.message, "error");
    }
  });
  $("#generateDelivery").addEventListener("click", generateDelivery);
  $("#syncDeliveryRadar").addEventListener("click", syncDeliveryRadar);
  $("#printDelivery").addEventListener("click", printDelivery);
  $("#openImport").addEventListener("click", () => $("#candidateDialog").showModal());
  $("#saveCandidate").addEventListener("click", saveCandidate);
  $("#poolSearch").addEventListener("input", renderPool);
  $("#minScore").addEventListener("change", renderPool);
  $("#poolTimeWindow").addEventListener("change", renderPool);
  $("#poolMediaType").addEventListener("change", renderPool);
  $("#configTodayKeywords").addEventListener("input", updateConfigCounts);
  $("#configRecentKeywords").addEventListener("input", updateConfigCounts);
  $("#configAccounts").addEventListener("input", updateConfigCounts);
  ["configAccountName", "configBio", "configAccountUrls"].forEach((id) => {
    $(`#${id}`).addEventListener("input", renderOwnAccountPreview);
  });
  $("#accountSearch").addEventListener("input", renderAccounts);
  $("#accountFilter").addEventListener("change", renderAccounts);
  $("#homeWindowTabs").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-window]");
    if (!button) return;
    state.homeWindow = button.dataset.window;
    $$("#homeWindowTabs button").forEach((item) => item.classList.toggle("active", item === button));
    renderDaily();
  });
  $("#poolFilters").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-filter]");
    if (!button) return;
    state.poolFilter = button.dataset.filter;
    if (state.poolFilter === "all") $("#poolTimeWindow").value = "all";
    $$("#poolFilters button").forEach((item) => item.classList.toggle("active", item === button));
    renderPool();
  });
  document.addEventListener("click", (event) => {
    if (event.target.closest("#openSelectedBenchmark")) {
      switchView("operations");
      douyinOps.show("bench", selectedCandidate()?.externalId || selectedCandidate()?.url);
    }
    const button = event.target.closest(".choose-candidate");
    if (button) chooseCandidate(button.dataset.id);
    const watchButton = event.target.closest(".watch-account");
    if (watchButton) toggleWatchAccount(watchButton);
    const projectButton = event.target.closest(".delivery-project-item");
    if (projectButton) selectDeliveryProject(projectButton.dataset.projectId);
  });
}

function updateModelView({ enabled, configured, model }) {
  state.modelConfigured = Boolean(enabled && configured);
  $("#saveProfile").textContent = state.modelConfigured ? "保存并AI重匹配现有线索" : "保存个人档案";
  for (const label of $$("#modelStatus, [data-model-label]")) {
    label.textContent = state.modelConfigured ? model + " 已配置" : enabled ? "模型尚未配置" : "模型已停用";
  }
  $(".pulse").classList.toggle("ready", state.modelConfigured);
  $(".pulse").classList.toggle("error", !state.modelConfigured);
}

async function init() {
  mountSpaces({ api, reload: loadReport, updateModel: updateModelView,
    updateTimes: times => { state.config.schedule = times; }, toast });
  douyinOps = mountDouyinOperations($("#douyinOperations"), {
    api,
    refreshRadar: loadReport,
    useStudio({ url, text, title }) {
      $("#studioSourceUrl").value = url || "";
      $("#studioSourceText").value = text || "";
      setStudioSourceDuration(0);
      state.studio.result = null;
      renderStudioResult(null);
      $("#studioScriptStatus").textContent = `已带入：${title || "抖音作品"}`;
      switchView("studio");
      updateStudioProgress(1);
    },
  });
  bindEvents();
  bindFeatureFinder();
  populateStudioVoices();
  if ("speechSynthesis" in window) window.speechSynthesis.onvoiceschanged = populateStudioVoices;
  state.selected = localStorage.getItem(spaceKey("radar-selected"));
  const opsTab = new URLSearchParams(location.search).get("抖音");
  if (opsTab == null && new URLSearchParams(location.search).get("view") === "studio") switchView("studio");
  if (opsTab == null && new URLSearchParams(location.search).get("view") === "profile") switchView("profile");
  if (opsTab != null) {
    switchView("operations");
    douyinOps.show(opsTab);
  }
  try {
    const [health, configResult, projectResult, studioCapabilities] = await Promise.all([
      api("/api/health"),
      api("/api/radar/config"),
      api("/api/projects"),
      api("/api/studio/capabilities"),
    ]);
    updateModelView({ configured: health.modelConfigured, enabled: true, model: health.model });
    state.config = configResult.config;
    state.projects = projectResult.items || [];
    state.activeProject = state.projects[0] || blankDeliveryProject();
    populateConfig();
    fillDeliveryForm(state.activeProject);
    renderDeliveryProjects();
    renderDeliveryReport(state.activeProject.delivery);
    renderStudioCapabilities(studioCapabilities);
    void refreshStudioSpeechStatus();
    renderStudioResult(null);
    updateStudioCoverPreview();
    updateStudioAvatarAudioChoice();
    restoreStudioAvatarTask();
    await loadReport();
  } catch (error) {
    $("#shootNowGrid").className = "shoot-grid";
    $("#shootNowGrid").innerHTML = `<div class="empty-list">${escapeHtml(error.message)}</div>`;
    toast(error.message, "error");
  }
}

init();
