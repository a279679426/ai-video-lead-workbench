const active = new URL(location.href).searchParams.get("workspace") ?? "default";
export const spaceKey = name => active === "default" ? name : active + ":" + name;
export function scoped(path) {
  const url = new URL(path, location.origin);
  url.searchParams.set("workspace", active);
  return url.pathname + url.search;
}

export function enterSpace(id, view = "") {
  const url = new URL("/", location.origin);
  url.searchParams.set("workspace", id);
  if (view) url.searchParams.set("view", view);
  location.assign(url);
}

const labels = { daily: "晨报", candidates: "线索", comments: "评论", reports: "分析报告", runs: "采集日志", fans: "粉丝快照" };

export function mountSpaces({ api, reload, updateModel, updateTimes, toast }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $("#spaceDialog");
  const msg = $("#spaceNotice");
  const panel = $("#spacePanel");
  const select = $("#spaceSelect");
  let tab = "spaces";
  let revision = 0;
  const post = (path, data) => api(path, { method: "POST", body: JSON.stringify(data) });
  function notice(text, failed = false) {
    msg.hidden = !text;
    msg.textContent = text;
    msg.classList.toggle("error", failed);
  }

  function display(data) {
    const current = data.items.find(item => item.id === active);
    select.replaceChildren(...data.items.map(item => new Option(item.name, item.id, false, item.id === active)));
    select.disabled = false;
    $("#spaceTitle").textContent = current.name;
    document.title = current.name + " · 每日对标雷达";
    const plan = data.schedule;
    $("#planSummary").textContent = [
      plan.scan && "采集 " + plan.times.scanAt, plan.report && "晨报 " + plan.times.reportAt,
      plan.monitoring?.enabled && "看板每 " + plan.monitoring.minutes + " 分钟",
    ].filter(Boolean).join(" · ") || "定时采集、晨报和看板刷新均已关闭";
  }

  function spaces(data) {
    panel.innerHTML = `<h3>新建工作空间</h3>
      <form class="space-inline"><input name="name" placeholder="例如  旅行账号" maxlength="60" required aria-label="空间名称">
      <button class="button primary">创建并进入</button></form>
      <p>各空间独立保存档案、线索、评论、报告、客户和视频。抖音 CLI、浏览器登录和云端服务凭据仍由本机共用。</p>
      <p>已有客户可从「客户交付」打开客户空间。切换前请保存手头的编辑。</p>
      <h3>切换空间</h3><div id="spaceList"></div>`;
    for (const item of data.items) {
      const button = document.createElement("button");
      button.className = "space-entry";
      button.textContent = item.name + (active === item.id ? "  ·  当前" : "  →");
      button.disabled = active === item.id;
      button.onclick = () => enterSpace(item.id);
      $("#spaceList").append(button);
    }
    onSubmit(async form => enterSpace((await post("/api/workspaces", { name: form.name })).id));
  }

  function onSubmit(callback) {
    const form = panel.querySelector("form");
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = form.querySelector("button");
      submit.disabled = true;
      notice("");
      try { await callback(Object.fromEntries(new FormData(form))); }
      catch (error) { notice(error.message, true); }
      finally { submit.disabled = false; }
    };
  }

  function model(data) {
    const m = data.model;
    const t = m.today;
    panel.innerHTML = `<h3 id="spaceModelName"></h3>
      <div class="space-stats"><div>今日请求<b>${t.calls}</b></div><div>输入 / 输出 Token<b>${t.input} / ${t.output}</b></div>
      <div>预估费用<b>${t.priced ? "¥" + t.price.toFixed(4) : "暂无单价"}</b></div></div>
      <p>今日失败 ${t.failures} 次，${t.measured} 次返回用量，${t.priced} 次可计价。只统计文本与视频诊断模型，实际费用以服务商账单为准。</p>
      <form><label class="space-check"><input name="enabled" type="checkbox" ${m.enabled ? "checked" : ""}>允许本空间调用模型</label>
      <label>每日请求上限（含失败请求，0 表示不限）<input type="number" name="limit" min="0" max="100000" required value="${m.dailyLimit}"></label>
      <button class="button primary">保存模型设置</button></form>
      <details><summary>独立密钥与计价设置</summary>
      <p>在 mvp 目录新建 <code>.env.${active}.local</code>，填写 MODEL_API_KEY、MODEL_BASE_URL 和 MODEL_NAME，重启生效。可用 MODEL_INPUT_PER_MILLION 和 MODEL_OUTPUT_PER_MILLION 填写每百万 Token 的人民币单价。独立配置不会继承工作台密钥。</p></details>
      <h3>最近使用记录</h3>`;
    $("#spaceModelName").textContent = (m.dedicated ? "独立配置" : "工作台配置") + " · " + (m.configured ? m.model : "未配置密钥");
    for (const row of m.recent) appendLine(row.day + " · " + row.calls + " 次请求 · " + (row.priced ? "已计价部分 ¥" + row.price.toFixed(4) : "无计价数据"));
    if (!m.recent.length) appendLine("本空间还没有模型调用。");
    onSubmit(async form => {
      const saved = await post("/api/workspace/model", { enabled: !!form.enabled, dailyLimit: Number(form.limit) });
      updateModel(saved);
      notice("已更新本空间的模型设置。");
    });
  }

  function appendLine(text) {
    const line = document.createElement("p");
    line.textContent = text;
    panel.append(line);
  }

  function schedule(data) {
    const s = data.schedule;
    const m = s.monitoring || {};
    panel.innerHTML = `<form>
      <label class="space-check"><input name="scan" type="checkbox" ${s.scan ? "checked" : ""}>每天按已保存的抖音关键词采集</label>
      <div class="space-inline"><label>采集时间<input type="time" name="scanAt" required></label>
      <label>采集渠道<select name="provider"><option value="auto">自动选择</option><option value="browser">Playwright 浏览器</option><option value="official">官方搜索 OpenAPI</option></select></label></div>
      <label class="space-check"><input name="report" type="checkbox" ${s.report ? "checked" : ""}>每天用已有线索生成晨报，存入历史归档</label>
      <label>晨报时间<input name="reportAt" type="time" required></label>
      <label class="space-check"><input name="monitor" type="checkbox" ${m.enabled ? "checked" : ""}>定时更新当前抖音账号的作品和评论</label>
      <label>看板刷新间隔<select name="minutes"><option value="30">30 分钟</option><option value="60">60 分钟</option><option value="120">120 分钟</option></select></label>
      <p>自动选择优先使用官方搜索，未配置时使用 Playwright。按北京时间执行，服务重启会补跑当天错过的任务。无需调用 AI。浏览器采集可能打开专用 Chrome，遇到验证会停止本轮。</p>
      <button class="button primary">保存定时任务</button></form><h3>最近执行</h3>`;
    const fields = panel.querySelector("form").elements;
    fields.scanAt.value = s.times.scanAt || "06:00";
    fields.reportAt.value = s.times.reportAt || "08:00";
    fields.provider.value = s.provider;
    fields.minutes.value = String(m.minutes || 60);
    if (m.lastResult) appendLine("看板 · " + m.lastResult);
    for (const job of s.jobs) appendLine(job.day + (job.kind === "scan" ? " 采集 · " : " 晨报 · ") + job.message);
    if (!s.jobs.length && !m.lastResult) appendLine("还没有执行记录。");
    onSubmit(async form => {
      const saved = await post("/api/workspace/schedule", { ...form, scan: !!form.scan, report: !!form.report,
        monitor: !!form.monitor, minutes: Number(form.minutes) });
      updateTimes(saved.times);
      display({ ...data, schedule: saved });
      notice("定时任务已保存。");
    });
  }

  function history() {
    panel.innerHTML = `<form class="space-inline"><select aria-label="归档类型" name="kind"><option value="">全部类型</option></select>
      <input name="query" aria-label="归档关键词" placeholder="搜索历史内容"><button class="button secondary">查询</button></form>
      <p id="archiveCount"></p><div id="archiveRows"></div><button class="button secondary" id="moreArchive" hidden>加载更多</button>`;
    const form = panel.querySelector("form");
    const list = $("#archiveRows");
    const more = $("#moreArchive");
    for (const [key, name] of Object.entries(labels)) form.elements.kind.add(new Option(name, key));
    let before, request = 0;
    async function load(reset) {
      const version = ++request;
      const params = new URLSearchParams(new FormData(form));
      if (!reset && before) params.set("before", before);
      more.disabled = true;
      try {
        const result = await api("/api/workspace/archive?" + params);
        if (version !== request || !list.isConnected) return;
        if (reset) list.replaceChildren();
        $("#archiveCount").textContent = result.total ? "找到 " + result.total + " 条记录" : "暂无匹配记录。每天的晨报和超过容量的旧记录会保存在这里。";
        for (const { id, kind, body, saved } of result.items) {
          before = id;
          const row = document.createElement("details");
          const summary = document.createElement("summary");
          summary.textContent = labels[kind] + " · " + String(body.title || body.text || body.keyword || body.day || id).slice(0, 80);
          const text = document.createElement("pre");
          text.textContent = kind === "daily" ? ["今日推荐", ...body.featuredToday.map(x => x.title + "  " + (x.url || "")),
            "近期推荐", ...body.featuredRecent.map(x => x.title + "  " + (x.url || ""))].join("\n") : JSON.stringify(body, null, 2);
          const download = document.createElement("button");
          download.className = "button secondary";
          download.textContent = "导出记录";
          download.onclick = () => {
            const link = document.createElement("a");
            link.download = labels[kind] + "-" + id + ".json";
            link.href = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }));
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
          };
          row.append(summary, new Date(saved).toLocaleString("zh-CN"), text, download);
          if (kind === "candidates") {
            const restore = document.createElement("button");
            restore.className = "button primary";
            restore.textContent = "恢复到线索池";
            restore.onclick = async () => {
              try {
                await post("/api/workspace/restore", { id });
                await reload();
                await load(true);
                notice("线索已恢复，可在内容线索池的历史全部中查看。");
              } catch (error) { notice(error.message, true); }
            };
            row.append(restore);
          }
          list.append(row);
        }
        more.hidden = !result.more;
      } finally { more.disabled = false; }
    }
    onSubmit(() => load(true));
    more.onclick = () => load(false).catch(error => notice(error.message, true));
    load(true).catch(error => notice(error.message, true));
  }

  async function open(key) {
    tab = key;
    const current = ++revision;
    if (!dialog.open) dialog.showModal();
    notice("");
    dialog.scrollTop = 0;
    panel.textContent = "正在读取…";
    for (const btn of dialog.querySelectorAll("[data-space-tab]")) btn.setAttribute("aria-pressed", String(btn.dataset.spaceTab === key));
    try {
      const data = await api("/api/workspaces");
      if (current !== revision) return;
      display(data);
      ({ spaces, model, schedule, history })[tab](data);
    } catch (error) { panel.textContent = ""; notice(error.message, true); }
  }
  select.onchange = () => enterSpace(select.value);
  document.querySelectorAll("[data-space-tab]").forEach(btn => btn.onclick = () => open(btn.dataset.spaceTab));
  $("#closeSpace").onclick = () => dialog.close();
  api("/api/workspaces").then(display).catch(error => {
    toast(error.message, "error");
    select.replaceChildren(new Option("此空间不可用", ""), new Option("返回我的工作台", "default"));
    select.disabled = false;
  });
  return open;
}
