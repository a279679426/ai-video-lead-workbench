import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "./env.mjs";
import { createModelClient, ModelError } from "./model.mjs";
import { douyinSearchPlan } from "./douyin-search.mjs";
import { buildDailyReport } from "./radar.mjs";

export function localClock(now = new Date()) {
  const date = new Date(now.getTime() + 8 * 3600000).toISOString();
  return { day: date.slice(0, 10), time: date.slice(11, 16) };
}

export function workspaceModel(root, env, space) {
  const { db, id } = space;
  const file = path.join(root, ".env." + id + ".local");
  const dedicated = fs.existsSync(file);
  const local = dedicated ? parseEnv(fs.readFileSync(file, "utf8")) : env;
  // A separate file must never cause the main API key to be sent to another endpoint.
  const settings = space.store("model-controls", { enabled: true, dailyLimit: 0 });
  const total = (day) => db.prepare(`SELECT count(*) calls,
    count(*) FILTER (WHERE status='failed') failures, count(input) measured,
    coalesce(sum(input),0) input, coalesce(sum(output),0) output,
    count(price) priced, sum(price) price FROM usage WHERE space=? AND day=?`).get(id, day);
  function start(name) {
    return space.transaction(() => {
      const { enabled, dailyLimit } = settings.read();
      const { day } = localClock();
      if (!enabled) throw new ModelError("当前空间已停用模型调用。", 403);
      if (dailyLimit && total(day).calls >= dailyLimit) throw new ModelError("已达到当前空间的每日模型请求上限。", 429);
      return db.prepare("INSERT INTO usage(space,day,model,status) VALUES(?,?,?,'pending')").run(id, day, name).lastInsertRowid;
    });
  }
  function finish(ticket, usage) {
    const valid = n => Number.isSafeInteger(n) && n >= 0;
    const input = usage?.prompt_tokens ?? usage?.input_tokens;
    const output = usage?.completion_tokens ?? usage?.output_tokens;
    const known = valid(input) && valid(output);
    const rates = [local.MODEL_INPUT_PER_MILLION, local.MODEL_OUTPUT_PER_MILLION];
    const priced = known && rates.every(n => String(n ?? "").trim() && Number.isFinite(Number(n)) && Number(n) >= 0);
    const price = priced ? (input * rates[0] + output * rates[1]) / 1e6 : null;
    db.prepare("UPDATE usage SET status='ok',input=?,output=?,price=? WHERE id=?")
      .run(known ? input : null, known ? output : null, price, ticket);
  }
  function fail(ticket) {
    db.prepare("UPDATE usage SET status='failed' WHERE id=?").run(ticket);
  }
  const client = createModelClient(local, { start, finish, fail });
  const configured = client.config.configured;
  Object.defineProperty(client.config, "configured", { get: () => configured && settings.read().enabled });
  function status() {
    return { ...settings.read(), configured, model: client.config.model, dedicated,
      today: total(localClock().day), recent: db.prepare(`SELECT day,count(*) calls,sum(price) price,
      count(price) priced,sum(input) input,sum(output) output FROM usage WHERE space=? GROUP BY day ORDER BY day DESC LIMIT 30`).all(id) };
  }
  function save({ enabled, dailyLimit }) {
    if (typeof enabled !== "boolean" || !Number.isInteger(dailyLimit) || dailyLimit < 0 || dailyLimit > 100000) {
      throw new ModelError("每日模型调用上限应为 0 到 100000 的整数。", 400);
    }
    settings.write({ enabled, dailyLimit });
    return status();
  }
  return { client, status, save };
}

export function workspaceSchedule(space, { operations, readConfig, readCandidates, recordFailure, busy }) {
  const { db, id } = space;
  const preferences = space.store("schedule", { scan: false, report: false, provider: "auto" });
  const opsStore = space.store("douyin-operations");
  const latest = db.prepare("SELECT kind,day,status,message,updated FROM jobs WHERE space=? ORDER BY updated DESC LIMIT 12");
  function status() {
    return { ...preferences.read(), monitoring: opsStore.read().monitoring || {}, times: readConfig().schedule || {}, jobs: latest.all(id) };
  }
  function save(input) {
    if (!["auto", "browser", "official"].includes(input.provider) ||
        ![input.scanAt, input.reportAt].every(v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v)) ||
        typeof input.scan !== "boolean" || typeof input.report !== "boolean") {
      throw new ModelError("请检查采集方式和时间。", 400);
    }
    const config = readConfig();
    if (input.scan && (!config.platforms?.douyin?.enabled || !douyinSearchPlan(config).length)) {
      throw new ModelError("请先启用抖音并保存至少一个检索词。", 400);
    }
    space.transaction(() => {
      if (typeof input.monitor === "boolean") {
        if (![30, 60, 120].includes(input.minutes)) throw new ModelError("请检查刷新间隔。", 400);
        const ops = opsStore.read();
        ops.monitoring = { ...ops.monitoring, enabled: input.monitor, minutes: input.minutes };
        opsStore.write(ops);
      }
      preferences.write({ scan: input.scan, report: input.report, provider: input.provider });
      space.store("radar-config").write({ ...config, schedule: { scanAt: input.scanAt, reportAt: input.reportAt } });
    });
    return status();
  }
  let running = false;
  async function tick(now = new Date()) {
    if (running || busy()) return;
    running = true;
    try {
      const { day, time } = localClock(now);
      for (const kind of ["scan", "report"]) {
        const config = readConfig();
        const prefs = preferences.read();
        const at = config.schedule?.[kind + "At"] || (kind === "scan" ? "06:00" : "08:00");
        if (!prefs[kind] || time < at) continue;
        const claim = db.prepare("INSERT OR IGNORE INTO jobs VALUES(?,?,?,'running','进行中',?)")
          .run(id, kind, day, now.toISOString());
        if (!claim.changes) continue;
        let message, state = "done";
        try {
          if (kind === "scan") {
            const plan = douyinSearchPlan(config, now);
            if (!config.platforms?.douyin?.enabled || !plan.length) throw new Error("未启用抖音或未配置关键词。");
            let inserted = 0;
            for (const query of plan) {
              if (!preferences.read().scan) throw new Error("采集已关闭。");
              try {
                const result = await operations.act("search", { ...query, provider: prefs.provider });
                inserted += result.counts.inserted;
              } catch (error) {
                recordFailure({ platform: "douyin", keyword: query.keyword, ok: false, provider: prefs.provider,
                  error: error.message, authRequired: error.status === 424 });
                throw error;
              }
            }
            message = "完成 " + plan.length + " 组搜索，新增 " + inserted + " 条。";
          } else {
            const report = buildDailyReport(readCandidates(), config, now);
            space.archive("daily", { title: day + " 晨报", generatedAt: report.generatedAt,
              summary: report.summary, featuredToday: report.featuredToday, featuredRecent: report.featuredRecent });
            message = "已存入历史归档，今日推荐 " + report.featuredToday.length + " 条。";
          }
        } catch (error) {
          state = "failed";
          message = String(error.message || "任务失败").slice(0, 240);
        }
        db.prepare("UPDATE jobs SET status=?,message=?,updated=? WHERE space=? AND kind=? AND day=?")
          .run(state, message, new Date().toISOString(), id, kind, day);
      }
      await operations.monitorTick();
    } finally { running = false; }
  }
  return { tick, status, save };
}
