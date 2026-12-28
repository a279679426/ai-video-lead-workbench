const pages = {
  overview: "今日看板", comments: "评论工作台", radar: "赛道雷达", bench: "对标分析",
  pulse: "大盘风向", ideas: "选题收藏", audience: "我的观众", account: "账号与连接", avatar: "站内分身",
};
const descriptions = {
  overview: "查看新收录的作品、待跟进的问题和最近一份分析。",
  comments: "粘贴作品链接，读取网页可见的评论，或者导入你手头的评论正文。",
  radar: "输入赛道关键词，看同批作品反复在讲什么，以及哪些观众问题值得拍。",
  bench: "选 1–5 条抖音作品，把开头、表达和评论放在一张报告里看。",
  pulse: "用同一组关键词反复抽样，观察关注点变化。每份报告保留抽样范围。",
  ideas: "同步抖音收藏，或把浏览器里搜到的作品存下来，带入现有口播生产线。",
  audience: "从已收录的自己作品和评论中，找出受众反复提的问题。",
  account: "连接专用 Chrome 和抖音官方 CLI，刷新自己主页和作品。",
  avatar: "查看本地保存的分身资料，也可以打开抖音创作者中心核对。",
};
const analysisTabs = ["radar", "bench", "pulse", "audience"];
const boardScreens = [
  ["all", "全览"], ["metrics", "账号概况"], ["comments", "最新评论"],
  ["topics", "观众关心点"], ["works", "自有作品"],
];
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const count = (value) => value == null ? "—" : Number(value).toLocaleString("zh-CN");
const when = (value) => value ? new Date(value).toLocaleString("zh-CN", { hour12: false }) : "—";
const link = (id) => /^\d{10,25}$/.test(id) ? `https://www.douyin.com/video/${id}` : "#";
const button = (label, action, attributes = "") =>
  `<button type="button" class="ops-button" data-action="${action}" ${attributes}>${label}</button>`;
const blank = (text) => `<p class="ops-empty">${text}</p>`;

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function reportMarkdown(report) {
  return [
    `# ${report.title}`, when(report.createdAt),
    `作品样本 ${report.works.length} 条，评论样本 ${report.commentCount} 条。`,
    ...report.samples.map((row) => `- ${row.keyword}：${row.count} 条作品，${row.withLikes} 条有点赞字段${row.source ? `，${row.source}` : ""}`),
    ...report.comparison.map((row) => `- ${row.keyword}：本次 ${row.current} 条，上次 ${row.previous ?? "暂无"}`),
    ...report.works.map((row) => `- [${row.title}](${link(row.id)}) · 评论样本 ${row.commentSamples} 条${row.hook ? ` · 开头「${row.hook}」` : ""}`),
    ...report.topics.map((row) => `- ${row.name}：${row.count} 条，来自 ${row.workCount} 条作品`),
    ...report.topics.flatMap((row) => row.examples.map((example) => `  > ${example.text}`)),
    ...(report.ai ? ["## AI 归纳", ...Object.entries(report.ai).map(([key, value]) =>
      `- ${key}：${typeof value === "string" ? value : JSON.stringify(value)}`)] : []),
    ...report.errors.map((error) => `- 待补：${error}`),
  ].join("\n");
}

function commonTerms(works) {
  const segmenter = new Intl.Segmenter("zh-CN", { granularity: "word" });
  const skip = new Set(["这个", "就是", "什么", "如何", "怎么", "自己", "今天", "真的", "一个", "可以", "你们", "视频", "分享"]);
  const frequency = new Map();
  for (const work of works) {
    const words = new Set([...segmenter.segment(work.title)]
      .filter((item) => item.isWordLike && item.segment.length >= 2 && !/^\d+$/.test(item.segment) && !skip.has(item.segment))
      .map((item) => item.segment.toLowerCase()));
    for (const word of words) frequency.set(word, (frequency.get(word) || 0) + 1);
  }
  return [...frequency].filter(([, amount]) => amount > 1).sort((a, b) => b[1] - a[1]).slice(0, 8);
}

export function mountDouyinOperations(root, { api, refreshRadar, useStudio }) {
  let data;
  let tab = "overview";
  let masked = localStorage.getItem("douyin-privacy") === "1";
  let selectedWork = "";
  let commentLimit = 60;
  function selectCommentWork(id) {
    selectedWork = id;
    commentLimit = 60;
    Object.assign(commentFilters, { scope: "all", status: "all", topic: "" });
  }
  let searchResults = [];
  let estimate;
  let reportId = new URLSearchParams(location.search).get("报告") || "";
  let busy = false;
  let loading;
  let formRevision = 0;
  root.addEventListener("input", () => { formRevision += 1; });
  let voiceUrl = "";
  let commentToolsOpen;
  let boardScreen = 0;
  let boardPaused = false;
  let boardCycleAt = 0;
  const commentFilters = { scope: "all", status: "all", topic: "" };
  const $ = (selector) => root.querySelector(selector);
  const rpc = (action, payload = {}) => api(`/api/ops/${action}`, { method: "POST", body: JSON.stringify(payload) });

  root.innerHTML = `
    <div class="ops-shell">
      <header class="ops-heading">
        <div><h2 id="ops-title"></h2><p id="ops-description"></p></div>
        <div class="ops-actions">
          ${button("录屏打码", "mask", 'aria-pressed="false"')}
        </div>
      </header>
      <nav class="ops-tabs" aria-label="抖音运营功能">
        ${Object.entries(pages).map(([key, title]) => button(title, "tab", `data-tab="${key}"`)).join("")}
      </nav>
      <div id="ops-notice" class="ops-notice" role="status" aria-live="polite" hidden></div>
      <div id="ops-progress" aria-live="polite"></div>
      <div id="ops-content"><p class="ops-empty">正在读取工作台数据…</p></div>
    </div>`;

  function message(text, error = false) {
    const node = $("#ops-notice");
    node.hidden = !text;
    node.textContent = text || "";
    node.classList.toggle("ops-error", error);
  }

  const input = (name, label, hint = "", value = "") =>
    `<label>${label}<input name="${name}" placeholder="${hint}" value="${escape(value)}"></label>`;
  const option = (value, label, active = false) => `<option value="${escape(value)}"${active ? " selected" : ""}>${escape(label)}</option>`;
  const workOptions = () => option("", "选择作品", !selectedWork) + works()
    .map((item) => option(item.id, item.title, item.id === selectedWork)).join("");
  const formLabel = (text) => `<button class="ops-button primary" type="submit">${text}</button>`;
  const tool = (page, title, hint) => `<button type="button" class="ops-tile" data-action="tab" data-tab="${page}"><strong>${title}</strong><span>${hint}</span></button>`;
  const works = () => Object.values(data.works).sort((a, b) => String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")));
  const safeAuthor = (name) => {
    if (!masked || !name) return name || "未署名";
    let code = 0;
    for (const char of name) code = (code * 31 + char.codePointAt(0)) >>> 0;
    return `评论用户 ${code.toString(36).slice(-4).toUpperCase()}`;
  };
  const safeText = (text) => masked ? text.replace(/@[\p{L}\p{N}_-]+/gu, "［已隐去］") : text;
  const statusText = { running: "进行中", done: "已完成", partial: "已保存，有待补项", failed: "失败", cancelled: "已取消" };

  function overview() {
    const owned = works().filter((work) => work.own);
    const comments = owned.flatMap((work) => data.comments[work.id] || []);
    const last = data.accountSnapshots[0];
    const prior = data.accountSnapshots[1];
    const delta = last && prior ? last.count - prior.count : null;
    const reports = data.reports.slice(0, 4);
    const ready = data.connectors.cli.loggedIn;
    return `<div class="ops-board" data-screen="${boardScreens[boardScreen][0]}">
      <div class="ops-screen-toolbar" aria-label="大屏轮播控制">
        <strong>${boardScreens[boardScreen][1]}</strong><div class="ops-actions">
        ${button("上一屏", "board-prev")}${button("下一屏", "board-next")}
        ${button(boardPaused ? "继续轮播" : "暂停轮播", "board-pause")}
        ${button("退出大屏", "fullscreen")}</div>
      </div>
      <section class="ops-lead" data-board-block="home"><div><h3>先找一条值得拍的内容</h3><p>从关键词、收藏或观众提问入手。</p></div>
      <div class="ops-actions">${button("进入大屏", "fullscreen")}${button("更新我的作品和评论", "monitor-refresh")}</div></section>
      ${data.monitoring?.lastResult ? `<p class="ops-meta" data-board-block="metrics">最近更新 ${when(data.monitoring.lastAttemptAt)} · ${escape(data.monitoring.lastResult)}</p>` : ""}
      <div class="ops-tiles" data-board-block="home">${tool("radar", "搜索赛道", "从关键词发现作品")}
      ${tool("comments", "看评论", "导入评论或读取作品评论")}
      ${tool("bench", "做对标", "比较几条视频的表达与反馈")}
      ${tool("ideas", "打开选题收藏", "将灵感带入口播改写")}</div>
      <div class="ops-metrics" data-board-block="metrics">
        <div><span>最新粉丝数</span><strong>${count(last?.count)}</strong><small>${last ? when(last.capturedAt) : "到账户页读取主页"}</small></div>
        <div><span>较上次变化</span><strong>${delta > 0 ? "+" : ""}${count(delta)}</strong><small>${prior ? escape(prior.day) : "等待第二次记录"}</small></div>
        <div><span>待跟进问题</span><strong>${count(comments.filter((row) => row.followup === "待跟进" || row.question && row.followup !== "已处理" && !row.platformReplied && !row.authorIsCreator).length)}</strong><small>${comments.length} 条自有作品评论</small></div>
        <div><span>已记录自有作品</span><strong>${count(owned.length)}</strong><small>${ready ? "CLI 已授权" : "可在账号页同步"}</small></div>
      </div>
      <div class="ops-grid" data-board-block="topics">
        <article class="ops-panel"><h3>观众在问什么</h3>${renderTopics(data.ownTopics.slice(0, 5))}${button("查看自有作品评论", "own-comments")}</article>
        <article class="ops-panel"><h3>最近的报告</h3>${reports.length ? reports.map(reportLink).join("") : blank("跑一次赛道雷达或对标分析，报告会出现在这里。")}</article>
      </div>
      <div class="ops-grid" data-board-block="works">
        <article class="ops-panel"><h3>自有作品的评论</h3>${owned.length ? `<ul class="ops-list">${owned.slice(0, 5).map((work) => {
          const rows = data.comments[work.id] || [];
          const recent = rows.filter((row) => Date.now() - Date.parse(row.addedAt) <= 86_400_000).length;
          return `<li><button class="ops-history" type="button" data-action="work-comments" data-id="${work.id}">
            <b class="ops-work-title">${escape(work.title)}</b><small>${rows.length} 条样本 · 近 24 小时新收录 ${recent} 条</small>
          </button></li>`;
        }).join("")}</ul>` : blank("同步自己的作品后，这里会显示每条作品新收录的评论。")}</article>
        <article class="ops-panel"><h3>站内分身</h3><p>${data.avatar.savedAt ? `已记录 ${escape(data.avatar.scenes?.join("、") || "分身档案")}` : "尚无本机记录"}${data.avatar.savedAt ? ` · ${when(data.avatar.savedAt)}` : ""}</p>
        ${button("查看分身档案", "tab", 'data-tab="avatar"')}</article>
      </div>
      <article class="ops-panel" data-board-block="comments"><h3>最近收录的评论</h3>${comments.length ? `<ul class="ops-list">${comments
        .sort((a, b) => b.addedAt.localeCompare(a.addedAt)).slice(0, 4).map((row) =>
          `<li>${escape(safeText(row.text))}<small>${escape(safeAuthor(row.author))} · ${escape(data.works[row.workId]?.title || "")} · ${when(row.addedAt)}</small></li>`).join("")}</ul>` : blank("还没有收录评论。")}</article>
    </div>`;
  }

  function renderTopics(topics) {
    if (!topics?.length) return blank("等收录评论后再统计主题。");
    return `<ul class="ops-list">${topics.map((topic) => `<li><b>${escape(topic.name)}</b><small>${topic.count} 条评论 · ${topic.workCount} 条作品${topic.questionCount ? ` · ${topic.questionCount} 个提问` : ""}</small>
      ${topic.examples?.[0] ? `<p>「${escape(topic.examples[0].text)}」</p>` : ""}</li>`).join("")}</ul>`;
  }

  function commentView() {
    const all = Object.values(data.comments).flat();
    const authorCounts = new Map();
    if (commentFilters.status === "active") {
      for (const { author } of all) {
        if (author) authorCounts.set(author, (authorCounts.get(author) || 0) + 1);
      }
    }
    const rows = (selectedWork ? data.comments[selectedWork] || [] : all).filter((item) => {
      if (commentFilters.scope === "own" && !data.works[item.workId]?.own) return false;
      if (commentFilters.topic && item.topic !== commentFilters.topic) return false;
      return commentFilters.status === "all" || (commentFilters.status === "questions" && item.question) ||
        (commentFilters.status === "todo" && item.followup !== "已处理" && !item.platformReplied && !item.authorIsCreator) ||
        (commentFilters.status === "followup" && item.followup === "待跟进") ||
        (commentFilters.status === "new" && Date.now() - Date.parse(item.addedAt) <= 86_400_000) ||
        (commentFilters.status === "active" && item.author &&
          authorCounts.get(item.author) >= 3);
    }).sort((a, b) => b.addedAt.localeCompare(a.addedAt));
    return `<details class="ops-panel ops-comment-tools"${(commentToolsOpen ?? !all.length) ? " open" : ""}>
      <summary>采集或导入评论</summary>
      <div class="ops-grid">
        <form data-form="comments"><h3>从抖音读取</h3>
          <input name="selected" type="hidden" value="${escape(selectedWork)}">
          ${input("id", "作品链接或 ID", "支持抖音分享链接", selectedWork)}${formLabel("从 Chrome 读取可见评论")}</form>
        <form data-form="import-comments"><h3>导入已有评论</h3>${input("id", "作品链接或 ID", "", selectedWork)}
          <label>评论正文（每次最多 250 条，每行一条或 JSON 数组）<textarea name="text" rows="3" required></textarea></label>
          <label class="ops-check"><input type="checkbox" name="own"> 这是我发布的作品</label>${formLabel("保存评论样本")}</form>
      </div>
    </details>
    <article class="ops-panel ops-comment-panel"><header class="ops-row"><h3>评论样本 <small>${rows.length} 条</small></h3>
      <div class="ops-actions">
        <label>作品<select data-filter="work">${workOptions()}</select></label>
        <label>作品范围<select data-filter="scope">${option("all", "全部作品", commentFilters.scope === "all")}${option("own", "自己的作品", commentFilters.scope === "own")}</select></label>
        <label>评论状态<select data-filter="status">${[["all","全部评论"],["questions","提问"],["todo","待处理"],["followup","待跟进"],["new","最近收录"],["active","常互动昵称"]].map(([id, label]) => option(id, label, commentFilters.status === id)).join("")}</select></label>
        <label>主题<select data-filter="topic">${option("", "所有主题")}${data.topics.map((item) => option(item.name, item.name, commentFilters.topic === item.name)).join("")}</select></label>
      </div></header>
      ${rows.slice(0, commentLimit).map((row) => `<details class="ops-comment"><summary>
        <b>${escape(safeText(row.text))}</b><small>${escape(safeAuthor(row.author))} · ${escape(row.source)} · ${row.authorIsCreator ? "作品作者" : escape(row.topic)}${row.platformReplied ? " · 抖音显示已回复" : ""}${row.followup ? ` · ${escape(row.followup)}` : ""}</small></summary>
        <form data-form="followup">
          <input name="id" type="hidden" value="${row.workId}"><input name="commentId" type="hidden" value="${row.id}">
          <label>跟进状态<select name="status">${["","待跟进","已处理"].map((item) => option(item, item || "未标记", row.followup === item)).join("")}</select></label>
          <label>回复草稿<textarea name="draft" rows="2" maxlength="300">${escape(row.draft || "")}</textarea></label>
          ${data.snippets.length ? `<label>使用常用回复<select data-snippet>${option("", "选择一句回复")}${data.snippets.map((item) => option(item, item)).join("")}</select></label>` : ""}
          <div class="ops-actions">${formLabel("保存跟进")}${button("复制当前草稿", "copy-draft")}
          <a href="${link(row.workId)}" target="_blank" rel="noopener noreferrer">去抖音原作品回复</a></div>
        </form></details>`).join("") || blank("当前筛选下还没有评论样本。")}
      ${rows.length > commentLimit ? button(`查看更多评论（剩余 ${rows.length - commentLimit} 条）`, "more-comments") : ""}
    </article>
    <article class="ops-panel"><h3>常用回复</h3><form data-form="snippet">${input("text", "添加一句常用回复")}${formLabel("添加")}</form>
    <div class="ops-actions">${data.snippets.map((item) => button(`移除「${escape(item)}」`, "remove-snippet", `data-text="${escape(item)}"`)).join("")}</div></article>`;
  }

  function analysisView() {
    const selected = estimate?.plan || {};
    const keywordField = ["radar", "pulse"].includes(tab);
    const report = data.reports.find((item) => item.id === reportId && item.kind === tab) || data.reports.find((item) => item.kind === tab);
    const history = data.reports.filter((item) => item.kind === tab);
    return `<div class="ops-grid ops-analysis-grid">
      <article class="ops-panel"><h3>设置分析范围</h3>
        <form data-form="estimate">
          <input name="kind" type="hidden" value="${tab}">
          ${keywordField ? `<label>关键词（最多 5 个）<textarea name="keywords" rows="3" placeholder="${tab === "pulse" ? "留空使用默认大类词" : "例如 AI剪辑、口播提词"}">${escape(selected.keywords?.join("、") || "")}</textarea></label>
          <label>发布时间<select name="days">${option(7, "近 7 天", selected.days !== 1)}${option(1, "近 1 天", selected.days === 1)}</select></label>` : ""}
          ${tab === "bench" ? `<label>作品链接（每行一个，最多 5 条）<textarea name="ids" rows="4" required>${escape((selected.ids || (selectedWork ? [selectedWork] : [])).map(link).join("\n"))}</textarea></label>` : ""}
          ${tab !== "audience" ? `<label>作品和评论来源<select name="sampleSource">${option("refresh", "尝试刷新抖音数据", !selected.localOnly)}${option("local", "只用本机已收录样本", selected.localOnly)}</select></label>` : ""}
          ${["radar", "bench"].includes(tab) ? `<label class="ops-check" data-live-comments${selected.localOnly ? " hidden" : ""}><input name="withComments" type="checkbox"${selected.withComments || tab === "bench" && !estimate ? " checked" : ""}> 同时尝试读取网页可见评论</label>` : ""}
          <label class="ops-check"><input name="withAI" type="checkbox"${selected.withAI ? " checked" : ""}${!data.connectors.model ? " disabled" : ""}> 用已配置的模型归纳建议（会调用模型）</label>
          ${formLabel("预估本次调用")}
        </form>
        ${estimate ? `<div class="ops-estimate"><p>搜索 ${estimate.searches} 次 · 作品文本最多 ${estimate.textReads} 次 · 评论最多 ${estimate.commentReads} 次 · 模型 ${estimate.modelCalls} 次</p>
          ${estimate.modelCalls ? "<p>可选模型费用以服务商账单为准。</p>" : ""}<button type="button" class="ops-button primary" data-action="start">确认开始分析</button></div>` : ""}
        <h3>历史报告</h3>${history.length ? history.map(reportLink).join("") : blank("分析完成后在这里查看。")}
      </article>
      <article class="ops-panel"><h3>分析结果</h3>${report ? renderReport(report) : blank("先设好范围，点「预估本次调用」。")}</article>
    </div>`;
  }

  const reportLink = (item) => `<button type="button" class="ops-history" data-action="report" data-id="${item.id}" data-tab="${item.kind}"><b>${escape(item.title)}</b><small>${when(item.createdAt)}</small></button>`;
  function renderReport(report) {
    const terms = report.kind === "radar" ? commonTerms(report.works) : [];
    const sponsored = report.kind === "audience" ? report.works.filter((work) => /商单|广告合作/u.test(work.title)) : [];
    return `<div class="ops-report">
      <header class="ops-row"><div><h4>${escape(report.title)}</h4><p>${report.works.length} 条作品 · ${report.commentCount} 条评论样本</p></div>
        <div class="ops-actions">${report.works.length ? button("用这份报告做口播", "studio-report", `data-id="${report.id}"`) : ""}
        ${button("导出 Markdown", "export-report", `data-id="${report.id}"`)}</div></header>
      ${report.errors.length ? `<details class="ops-gap"><summary>${report.errors.length} 项数据待补</summary>${report.errors.map((error) => `<p>${escape(error)}</p>`).join("")}</details>` : ""}
      ${report.samples.length ? `<h4>关键词抽样</h4><ul class="ops-list">${report.samples.map((row) =>
        `<li>${escape(row.keyword)} · ${row.count} 条 · ${row.withLikes} 条有点赞字段${row.source ? ` · ${escape(row.source)}` : ""}${row.undatedCount ? ` · ${row.undatedCount} 条日期待补` : ""}${!row.sortApplied && row.source === "Playwright 浏览器" ? " · 网页默认顺序" : ""}</li>`).join("")}</ul>` : ""}
      ${report.comparison.length ? `<h4>和上次比较</h4><ul class="ops-list">${report.comparison.map((row) =>
        `<li>${escape(row.keyword)} · 本次 ${row.current} 条 · 上次 ${count(row.previous)} 条${row.likesDelta == null ? "" : ` · 抽样点赞差 ${count(row.likesDelta)}`}</li>`).join("")}</ul>` : ""}
      ${terms.length ? `<h4>作品标题里反复出现的词</h4><ul class="ops-keywords">${terms.map(([word, amount]) =>
        `<li><b>${escape(word)}</b> ${amount} 条作品</li>`).join("")}</ul>` : ""}
      ${sponsored.length ? `<h4>商单与其他作品</h4><p>按标题里的「商单」或「广告合作」区分。
        标记商单 ${sponsored.length} 条，收录评论 ${sponsored.reduce((sum, item) => sum + item.commentSamples, 0)} 条；
        其他作品 ${report.works.length - sponsored.length} 条。</p>` : ""}
      ${report.accountDays?.length ? `<h4>发片与粉丝记录</h4><ul class="ops-list">${report.accountDays.map((day) =>
        `<li>${escape(day.day)} · 粉丝 ${count(day.followers)}${day.change == null ? "" : ` · 较 ${escape(day.previous)} 变化 ${count(day.change)}`}${day.published ? ` · 记录到 ${day.published} 条新作品` : ""}</li>`).join("")}</ul>` : ""}
      ${report.topics.length ? `<h4>评论主题和样本</h4>${renderTopics(report.topics)}` : ""}
      ${report.works.length ? `<h4>来源作品</h4><ul class="ops-list">${report.works.map((work) =>
        `<li><a class="ops-work-title" title="${escape(work.title)}" href="${link(work.id)}" target="_blank" rel="noopener noreferrer">${escape(work.title)}</a>
        <small>${escape(work.author || "作者待补")} · 点赞 ${count(work.likes)} · ${work.commentSamples} 条评论样本${work.textSize ? ` · ${escape(work.transcriptMethod || "原文")} ${work.textSize} 字符` : ""}</small>
        ${work.hook ? `<p>原文首句「${escape(work.hook)}」</p>` : ""}
        <div class="ops-actions">${button("带入口播", "studio", `data-id="${work.id}"`)}${button("收藏选题", "bookmark", `data-id="${work.id}"`)}</div></li>`).join("")}</ul>` : ""}
      ${report.ai ? `<h4>AI 归纳</h4>${Object.entries(report.ai).map(([key, value]) => {
        const labels = { summary: "结论", comparisons: "作品拆解", ideas: "选题建议", drafts: "回复草稿" };
        const list = Array.isArray(value) ? value : [value];
        return `<h5>${escape(labels[key] || key)}</h5><ul class="ops-list">${list.map((item) =>
          `<li>${escape(typeof item === "string" ? item : Object.values(item || {}).join(" · "))}</li>`).join("")}</ul>`;
      }).join("")}` : ""}
    </div>`;
  }

  function workCard(work, saved = false) {
    return `<article class="ops-item"><a class="ops-work-title" title="${escape(work.title)}" href="${link(work.id)}" target="_blank" rel="noopener noreferrer"><strong>${escape(work.title)}</strong></a>
      <small>${escape(work.author || "")} · 点赞 ${count(work.likes)} · ${escape(work.keyword || (work.favorite ? "抖音收藏" : "已入库"))}</small>
      <div class="ops-actions">
        ${button("看评论", "work-comments", `data-id="${work.id}"`)}
        ${button("带入口播", "studio", `data-id="${work.id}"`)}
        ${button("做对标", "benchmark", `data-id="${work.id}"`)}
        ${!saved ? button("收藏", "bookmark", `data-id="${work.id}"`) : ""}
      </div>
      ${saved ? `<form data-form="ideas"><input type="hidden" name="id" value="${work.id}">
      ${input("note", "选题备注", "为什么值得留", data.ideas[work.id]?.note)}<div class="ops-actions">${formLabel("保存备注")}${button("移出收藏", "unbookmark", `data-id="${work.id}"`)}</div></form>` : ""}
    </article>`;
  }

  function ideasView() {
    const saved = Object.keys(data.ideas).map((id) => data.works[id]).filter(Boolean);
    return `<article class="ops-panel"><header class="ops-row"><h3>搜作品</h3>${button("同步抖音收藏", "sync-favorites")}</header>
      <form data-form="search" class="ops-inline">${input("keyword", "抖音关键词", "例如 AI剪辑")}
        <label>数据来源<select name="provider">${option("auto", "自动选择")}${option("browser", "Playwright 浏览器")}${option("official", "官方搜索 OpenAPI")}</select></label>
        ${formLabel("搜索并写入线索池")}</form>
      <div class="ops-item-grid">${searchResults.map((id) => data.works[id]).filter(Boolean).map((work) => workCard(work)).join("")}</div>
    </article><article class="ops-panel"><header class="ops-row"><h3>我的选题收藏 <small>${saved.length} 条</small></h3>${button("导出收藏", "export-ideas")}</header>
      <form data-form="ideas" class="ops-inline">${input("id", "粘贴作品链接或 ID")}${input("note", "备注（可选）")}${formLabel("添加收藏")}</form>
      <details class="ops-import-details"><summary>批量导入从抖音复制的链接</summary>
        <form data-form="bulk-ideas"><label>一行粘贴一个作品链接或分享文案<textarea name="links" rows="4" required></textarea></label>${formLabel("批量收藏")}</form>
      </details>
      <div class="ops-item-grid">${saved.map((work) => workCard(work, true)).join("") || blank("搜到合适的视频后点「收藏」，也可以粘贴作品链接。")}</div>
    </article>`;
  }

  function accountView() {
    const owned = works().filter((work) => work.own);
    const snapshots = data.accountSnapshots.slice(0, 30);
    const schedule = data.monitoring || { enabled: false, minutes: 60 };
    return `<div class="ops-grid">
      <article class="ops-panel"><h3>浏览器采集</h3>
        <p>用工作台专用 Chrome 搜抖音、读取网页可见的评论和主页数据。</p>
        <p class="ops-meta">${data.connectors.browser ? "Playwright 已安装" : "Playwright 待安装"} · 官方搜索 ${data.connectors.openApi ? "已配置凭证" : "待开通授权"}</p>
        ${button("打开专用 Chrome 登录", "browser-open")}
      </article>
      <article class="ops-panel"><h3>抖音官方 CLI</h3>
        <p>${data.connectors.cli.loggedIn ? "已授权，可同步作品和收藏。" : "可扫码授权，用来读取作品、收藏和口播文本。网页登录与这项授权分别办理。"}</p>
        <div class="ops-actions">${button("显示登录二维码", "cli-begin")}${button("检查授权", "cli-status")}${button("同步我的作品", "sync-own")}${button("同步抖音收藏", "sync-favorites")}</div>
        <div id="ops-qr"></div>
      </article>
    </div>
    <div class="ops-grid">
      <article class="ops-panel"><h3>采集已打开的 Chrome 页面</h3>
        <p>扩展只写入绑定码所属的空间，切换工作台页面不会改变绑定。换客户时，请复制新空间的绑定码。在已登录的 Chrome 打开搜索结果、作品评论区或「我」的公开作品页，点「短视频工作台 · 抖音采集」扩展。</p>
        ${button("复制扩展绑定码", "chrome-pair")}
        <details class="ops-import-details"><summary>首次加载扩展</summary>
          <p>在普通 Chrome 打开扩展程序页，选择「加载已解压的扩展程序」，指定本项目的 <code>mvp/browser-extension</code> 文件夹。再从工作台复制绑定码，粘贴进扩展。</p>
        </details>
      </article>
      <article class="ops-panel"><h3>定时更新我的看板</h3>
        <p>工作台运行时刷新自己主页和最多 5 条作品的可见评论。遇到平台验证，本轮停止并显示原因。</p>
        <div class="ops-actions">${button("设置定时任务", "schedule")}${button("立即更新", "monitor-refresh")}</div>
        ${schedule.lastResult ? `<p class="ops-meta">${when(schedule.lastAttemptAt)} · ${escape(schedule.lastResult)}</p>` : ""}
      </article>
    </div>
    <article class="ops-panel"><h3>自己的主页和粉丝变化</h3>
      <form data-form="profile" class="ops-inline">${input("url", "我的抖音主页链接", "https://www.douyin.com/user/…", data.profileUrl)}
        ${formLabel("读取主页并记录快照")}</form>
      ${snapshots.length ? `<table class="ops-table"><thead><tr><th>日期</th><th>粉丝数</th><th>较上次变化</th></tr></thead><tbody>${snapshots.map((item, i) =>
        `<tr><td>${escape(item.day)}</td><td>${count(item.count)}</td><td>${snapshots[i + 1] ? count(item.count - snapshots[i + 1].count) : "—"}</td></tr>`).join("")}</tbody></table>`
        : blank("读到主页实际显示的粉丝数后，会按天积累记录。")}
    </article>
    <article class="ops-panel"><h3>自己的作品 <small>${owned.length} 条</small></h3><div class="ops-item-grid">
      ${owned.slice(0, 24).map((work) => workCard(work)).join("") || blank("同步作品或读取自己的主页后，在这里打开作品和评论。")}
    </div></article>`;
  }

  function avatarView() {
    const avatar = data.avatar;
    return `<article class="ops-panel"><header class="ops-row"><h3>本地分身档案</h3>
      <a href="https://creator.douyin.com/" target="_blank" rel="noopener noreferrer">打开抖音创作者中心核对</a></header>
      <p>现版 CLI 的站内分身查询已下线。这里可以保存你确认的人设、场景和音色。</p>
      <form data-form="avatar">
        <label>人设<textarea name="profile" rows="4">${escape(avatar.profile || "")}</textarea></label>
        ${input("voice", "音色名称", "例如：我的原声", avatar.voice)}
        <fieldset><legend>已确认开启的场景</legend>${["私信", "评论", "群聊"].map((scene) =>
          `<label class="ops-check"><input type="checkbox" name="scenes" value="${scene}"${avatar.scenes?.includes(scene) ? " checked" : ""}> ${scene}</label>`).join("")}</fieldset>
      ${formLabel("保存分身档案")}
      </form>
      <label class="ops-upload">试听本地音频<input id="ops-voice-file" type="file" accept="audio/*"></label><audio id="ops-voice" controls hidden></audio>
      ${avatar.savedAt ? `<p class="ops-meta">最近保存 ${when(avatar.savedAt)}</p>` : ""}
    </article>`;
  }

  function updateProgress() {
    const box = $("#ops-progress");
    const task = data?.tasks?.[0];
    const visible = task && (task.state === "running" || task.plan.kind === tab || tab === "overview");
    box.innerHTML = visible ? `<div class="ops-progress"><b>${escape(task.title)} · ${statusText[task.state] || ""}</b><span>${escape(task.stage)}</span>
      ${task.state === "running" ? button("取消分析", "cancel", `data-id="${task.id}"`) :
        ["done", "partial"].includes(task.state) ? button("查看报告", "report", `data-id="${task.id}" data-tab="${task.plan.kind}"`) : ""}</div>` : "";
  }

  function render() {
    $("#ops-title").textContent = pages[tab];
    $("#ops-description").textContent = descriptions[tab];
    root.querySelectorAll(".ops-tabs button").forEach((node) => {
      if (node.dataset.tab === tab) node.setAttribute("aria-current", "page");
      else node.removeAttribute("aria-current");
    });
    $('[data-action="mask"]').setAttribute("aria-pressed", String(masked));
    if (!data) return;
    const views = { overview, comments: commentView, ideas: ideasView, account: accountView, avatar: avatarView };
    $("#ops-content").innerHTML = analysisTabs.includes(tab) ? analysisView() : views[tab]();
    updateProgress();
  }

  async function refresh(redraw = true) {
    if (!loading) loading = api("/api/ops").finally(() => { loading = null; });
    data = await loading;
    if (redraw) render();
    else updateProgress();
  }

  function updateLocation() {
    if (!root.classList.contains("active")) return;
    const url = new URL(location.href);
    url.searchParams.set("抖音", tab);
    if (reportId && analysisTabs.includes(tab)) url.searchParams.set("报告", reportId);
    else url.searchParams.delete("报告");
    history.replaceState(history.state, "", url);
  }

  function localTab(next, report = "") {
    if (!Object.hasOwn(pages, next)) return;
    tab = next;
    reportId = report;
    updateLocation();
    estimate = null;
    render();
  }

  function show(next, work) {
    if (work) selectedWork = String(work).match(/\d{10,25}/)?.[0] || "";
    if (next) localTab(next, !data ? reportId : "");
    else if (data) updateLocation();
    if (loading) return;
    const revision = formRevision;
    const firstLoad = !data;
    const page = tab;
    refresh(false).then(() => {
      if (firstLoad || (formRevision === revision && tab === page && !busy)) render();
    }).catch((error) => message(error.message, true));
  }

  async function actInteractive(callback, waiting) {
    if (busy) return;
    busy = true;
    root.setAttribute("aria-busy", "true");
    message(waiting);
    try { await callback(); }
    catch (error) { message(error.message || "操作失败", true); }
    finally { busy = false; root.setAttribute("aria-busy", "false"); }
  }

  root.addEventListener("submit", (event) => {
    const form = event.target;
    if (!form.dataset.form) return;
    event.preventDefault();
    const fields = new FormData(form);
    const body = Object.fromEntries(fields);
    const action = form.dataset.form;
    actInteractive(async () => {
      if (action === "estimate") {
        estimate = await rpc("estimate", {
          ...body, ids: String(body.ids || "").split("\n"), withComments: fields.has("withComments"),
          withAI: fields.has("withAI"), localOnly: body.sampleSource === "local",
        });
        message("已计算本次调用。"); render();
        return;
      }
      if (action === "comments") body.id ||= body.selected;
      if (action === "bulk-ideas") {
        const lines = [...new Set(String(body.links || "").split("\n").map((line) => line.trim()).filter(Boolean))].slice(0, 20);
        let added = 0;
        const problems = [];
        for (const line of lines) {
          try {
            await rpc("ideas", { id: line });
            added += 1;
          } catch (error) { problems.push(error.message); }
        }
        await refresh();
        message(`已收藏 ${added} 条。${problems.length ? ` ${problems.length} 条待检查。 ${problems[0]}` : ""}`, problems.length > 0);
        return;
      }
      if (action === "import-comments") {
        body.own = fields.has("own");
        if (body.text.trim().startsWith("[")) {
          try { body.rows = JSON.parse(body.text); } catch { throw new Error("JSON 格式有误，可以改成每行一条。"); }
        }
      }
      if (action === "avatar") body.scenes = fields.getAll("scenes");
      const result = await rpc(action, body);
      if (action === "search") {
        searchResults = result.works.map((work) => work.id);
        void refreshRadar().catch(() => {});
        message(`搜索到 ${searchResults.length} 条，线索池新增 ${result.counts.inserted} 条。`);
      } else if (action === "import-comments") {
        selectCommentWork(result.id);
        message(`已保存，这条作品现有 ${result.count} 条评论样本。`);
      } else if (action === "comments") {
        selectCommentWork(result.id);
        message(result.status === "unavailable" ? "未读到评论正文，可手动导入评论样本。"
          : result.status === "empty" ? "网页显示暂无评论。" : `本次读到 ${result.count} 条可见评论。`);
      } else {
        message(action === "profile" ? `更新 ${result.count} 条作品，粉丝数 ${count(result.followers)}。` : "已保存。");
      }
      await refresh();
    }, action === "comments" || action === "search" ? "正在读取抖音数据…" : "正在处理…");
  });

  root.addEventListener("change", (event) => {
    const target = event.target;
    if (target.dataset.filter) {
      commentLimit = 60;
      if (target.dataset.filter === "work") selectedWork = target.value;
      else commentFilters[target.dataset.filter] = target.value;
      render();
    }
    if (target.hasAttribute("data-snippet") && target.value) target.closest("form").elements.draft.value = target.value;
    if (target.name === "sampleSource") {
      const liveComments = target.form.querySelector("[data-live-comments]");
      if (liveComments) liveComments.hidden = target.value === "local";
    }
    if (target.id === "ops-voice-file" && target.files[0]) {
      if (voiceUrl) URL.revokeObjectURL(voiceUrl);
      voiceUrl = URL.createObjectURL(target.files[0]);
      $("#ops-voice").src = voiceUrl;
      $("#ops-voice").hidden = false;
    }
    if (target.closest('[data-form="estimate"]') && estimate) {
      estimate = null;
      $(".ops-estimate")?.remove();
    }
  });

  root.addEventListener("toggle", (event) => {
    if (event.target.matches(".ops-comment-tools")) commentToolsOpen = event.target.open;
  }, true);

  root.addEventListener("click", (event) => {
    const control = event.target.closest("button[data-action]");
    if (!control) return;
    const { action, id } = control.dataset;
    if (action === "own-comments") {
      selectCommentWork("");
      commentFilters.scope = "own";
      localTab("comments");
      return;
    }
    if (action === "more-comments") { commentLimit += 60; render(); return; }
    if (action === "tab") { localTab(control.dataset.tab); message(""); return; }
    if (action === "schedule") {
      document.querySelector('.space-switch [data-space-tab="schedule"]').click();
      return;
    }
    if (action === "mask") {
      masked = !masked;
      localStorage.setItem("douyin-privacy", masked ? "1" : "0");
      render(); return;
    }
    if (action === "fullscreen") {
      const operation = document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen();
      operation.catch(() => message("当前窗口不支持全屏，可用浏览器的全屏功能。", true));
      return;
    }
    if (action === "board-prev" || action === "board-next") {
      stepBoard(action === "board-prev" ? -1 : 1);
      return;
    }
    if (action === "board-pause") {
      boardPaused = !boardPaused;
      boardCycleAt = Date.now();
      control.textContent = boardPaused ? "继续轮播" : "暂停轮播";
      return;
    }
    if (action === "report") {
      localTab(control.dataset.tab, id);
      return;
    }
    if (action === "benchmark" || action === "work-comments") {
      selectCommentWork(id);
      localTab(action === "benchmark" ? "bench" : "comments");
      return;
    }
    if (action === "export-report") {
      const report = data.reports.find((item) => item.id === id);
      if (report) download(`${report.title}.md`, reportMarkdown(report));
      return;
    }
    if (action === "export-ideas") {
      const lines = Object.entries(data.ideas).map(([videoId, idea]) =>
        `- [${data.works[videoId]?.title || videoId}](${link(videoId)}) ${idea.note}`);
      download("抖音选题收藏.md", ["# 抖音选题收藏", ...lines].join("\n"));
      return;
    }
    if (action === "studio-report") {
      const report = data.reports.find((item) => item.id === id);
      if (!report) return;
      const text = [
        `选题研究：${report.title}`,
        typeof report.ai?.summary === "string" ? report.ai.summary : "",
        ...report.topics.flatMap((item) => item.examples.slice(0, 2).map((example) =>
          `观众问题（${item.name}）：${example.text}，来源 ${link(example.workId)}`)),
        ...report.works.map((work) => `参考作品：${work.title} ${link(work.id)}${work.hook ? `，开头：${work.hook}` : ""}`),
      ].filter(Boolean).join("\n");
      useStudio({ url: link(report.works[0].id), text, title: report.title });
      return;
    }
    actInteractive(async () => {
      if (action === "refresh") { await refresh(); message("已刷新本机数据。"); return; }
      if (action === "monitor-refresh") {
        const result = await rpc(action);
        await refresh();
        message(result.lastResult || "已更新。");
        return;
      }
      if (action === "chrome-pair") {
        const result = await rpc(action);
        await navigator.clipboard.writeText(result.key);
        message("已复制。请粘贴到「短视频工作台 · 抖音采集」扩展。");
        return;
      }
      if (action === "browser-open") { await rpc(action); message("已打开专用 Chrome。若出现登录或验证提示，请在该窗口完成。"); return; }
      if (action === "copy-draft") {
        await navigator.clipboard.writeText(control.closest("form").elements.draft.value);
        message("草稿已复制。"); return;
      }
      if (action === "studio") {
        const work = data.works[id];
        if (!work) return;
        useStudio({ url: link(id), text: work.transcript, title: work.title });
        return;
      }
      if (action === "start") {
        const plan = estimate?.plan;
        if (!plan) return;
        const task = await rpc("start", { ...plan, keywords: plan.keywords.join("、") });
        if (tab === plan.kind) {
          reportId = task.id;
          updateLocation();
        }
        estimate = null;
        message("分析已开始，完成后会保存到历史报告。");
      } else if (action === "cancel") {
        await rpc("cancel", { id });
        message("已请求取消。");
      } else if (action === "cli-begin" || action === "cli-complete") {
        const result = await rpc("cli-login", { step: action === "cli-begin" ? "begin" : "complete" });
        if (result.loggedIn) {
          message("CLI 已授权，可以同步作品和收藏。");
          await refresh();
        } else if (result.qrImage?.startsWith("data:image/png;base64,")) {
          $("#ops-qr").innerHTML = `<p>请用抖音扫码并确认授权。</p><img width="176" height="176" src="${escape(result.qrImage)}" alt="抖音官方 CLI 登录二维码">${button("已扫码，检查结果", "cli-complete")}`;
          message("等待扫码。");
        } else {
          message("等待扫码确认，请扫描刚才的二维码，再点检查结果。");
        }
        return;
      } else if (action === "cli-status") {
        const result = await rpc(action);
        message(result.loggedIn ? "CLI 已授权。" : "CLI 尚未授权，请按需扫码。");
      } else if (action === "sync-own" || action === "sync-favorites") {
        const result = await rpc("sync", { kind: action === "sync-own" ? "own" : "favorites" });
        message(`已同步 ${result.count} 条。`);
        void refreshRadar().catch(() => {});
      } else if (action === "bookmark" || action === "unbookmark") {
        await rpc("ideas", { id, remove: action === "unbookmark", note: data.ideas[id]?.note || "" });
        message(action === "bookmark" ? "已存入选题收藏。" : "已移出收藏。");
      } else if (action === "remove-snippet") {
        await rpc("snippet", { text: control.dataset.text, remove: true });
        message("已移除常用回复。");
      }
      await refresh();
    }, "正在处理…");
  });

  setInterval(() => {
    if (!root.classList.contains("active") || document.hidden || busy || !data?.tasks?.some((task) => task.state === "running")) return;
    refresh(false).then(() => {
      if (!data.tasks.some((task) => task.state === "running")) {
        if (analysisTabs.includes(tab)) render();
        void refreshRadar().catch(() => {});
      }
    }).catch((error) => message(error.message, true));
  }, 1800);

  setInterval(() => {
    if (tab !== "overview" || !root.classList.contains("active") || document.hidden || busy || !data) return;
    const boardState = (value) => JSON.stringify([
      value.monitoring, value.accountSnapshots, value.comments, value.avatar, value.connectors.cli,
      value.reports[0]?.id, Object.values(value.works).filter((work) => work.own)
        .map(({ id, title, publishedAt }) => [id, title, publishedAt]),
    ]);
    const previous = boardState(data);
    refresh(false).then(() => {
      if (tab === "overview" && !busy && boardState(data) !== previous) render();
    }).catch(() => message("本机工作台暂时无法连接，保留上次数据显示。", true));
  }, 10000);

  function stepBoard(direction) {
    boardScreen = (boardScreen + direction + boardScreens.length) % boardScreens.length;
    boardCycleAt = Date.now();
    $(".ops-board").dataset.screen = boardScreens[boardScreen][0];
    $(".ops-screen-toolbar strong").textContent = boardScreens[boardScreen][1];
  }

  document.addEventListener("fullscreenchange", () => {
    boardScreen = 0;
    boardPaused = false;
    boardCycleAt = Date.now();
    if (tab === "overview") render();
  });

  setInterval(() => {
    if (tab === "overview" && document.fullscreenElement === root && !boardPaused && !document.hidden &&
      Date.now() - boardCycleAt >= 14000) stepBoard(1);
  }, 1000);

  render();
  return { show };
}
