import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openWorkbench } from "../lib/database.mjs";
import { workspaceModel, workspaceSchedule } from "../lib/workspace-services.mjs";
import { isolatedServer } from "./isolated-server.mjs";
import { loadRuntimeEnv } from "../lib/env.mjs";

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-db-"));
  fs.mkdirSync(path.join(dir, "data"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("migration refuses malformed records, backs up exact originals, restarts without reimport", t => {
  const dir = temp(t);
  const file = path.join(dir, "data", "projects.json");
  fs.writeFileSync(file, "[null]");
  assert.throws(() => openWorkbench(dir), /projects.json/);
  assert.equal(fs.readFileSync(file, "utf8"), "[null]");
  const original = '[{"id":"legacy"}]\n';
  fs.writeFileSync(file, original);
  const first = openWorkbench(dir);
  const backup = path.join(dir, "data/backups");
  assert.ok(fs.readdirSync(backup).some(folder => {
    const name = path.join(backup, folder, "projects.json");
    return fs.existsSync(name) && fs.readFileSync(name, "utf8") === original;
  }));
  assert.equal(first.scope("default").store("projects").read()[0].id, "legacy");
  first.scope("default").store("projects").write([{ id: "next" }]);
  first.close();
  const second = openWorkbench(dir);
  assert.equal(second.scope("default").store("projects").read()[0].id, "next");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  second.close();
});

test("rolling archive preserves overflow by type and workspace, restoring one lead swaps the oldest", t => {
  const database = openWorkbench(temp(t));
  t.after(database.close);
  const a = database.scope("default");
  const b = database.scope(database.create("B").id);
  const rows = count => Array.from({length: count}, (_, i) => ({ id: String(i), title: "样本" + i }));
  a.store("radar-candidates").write(rows(2030));
  a.store("douyin-operations").write({ reports: rows(31), accountSnapshots: rows(181), comments: { x: rows(501) } });
  a.store("collector-state").write({ platforms: {}, runs: rows(101) });
  assert.equal(a.history().total, 34);
  const first = a.history({ kind: "candidates" });
  assert.equal(first.items.length, 25);
  assert.equal(a.history({ kind: "candidates", before: first.items.at(-1).id }).items.length, 5);
  const [record] = a.history({query: "样本2001"}).items;
  assert.equal(b.history().total, 0);
  assert.throws(() => b.restore(record.id), /未找到/);
  a.restore(record.id);
  assert.equal(a.store("radar-candidates").read()[0].id, "2001");
  assert.equal(a.history().total, 34);
  assert.throws(() => a.transaction(() => {
    a.store("radar-candidates").write(rows(2100));
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(a.history().total, 34);
  assert.equal(a.store("radar-candidates").read()[0].id, "2001");
});

test("model source never reads the sibling project or leaks the primary key to dedicated endpoints", t => {
  const dir = temp(t);
  const nested = path.join(dir, "x", "mvp");
  fs.mkdirSync(nested, {recursive:true});
  fs.mkdirSync(path.join(dir, "人生重启OS_app"));
  fs.writeFileSync(path.join(dir, "人生重启OS_app/.env.local"), "RADAR_SIBLING_TEST=secret");
  assert.equal(loadRuntimeEnv(nested).RADAR_SIBLING_TEST, undefined);
  const db = openWorkbench(dir);
  t.after(db.close);
  const {id} = db.create("新客户");
  fs.writeFileSync(path.join(dir, ".env." + id + ".local"), "MODEL_BASE_URL=https://invalid.example");
  const b = workspaceModel(dir, { MODEL_API_KEY: "test" }, db.scope(id));
  assert.equal(b.client.config.configured, false);
  assert.equal(b.status().dedicated, true);
});

test("model limit reserves concurrent calls, counts usage and price, and isolates other spaces", async t => {
  const dir = temp(t);
  const db = openWorkbench(dir);
  t.after(db.close);
  const env = { MODEL_API_KEY: "test", MODEL_INPUT_PER_MILLION: 2, MODEL_OUTPUT_PER_MILLION: 5 };
  const a = workspaceModel(dir, env, db.scope("default"));
  const b = workspaceModel(dir, env, db.scope(db.create("B").id));
  t.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{message: {content: "{}"}}], usage: {prompt_tokens: 2000, completion_tokens: 1000},
  }));
  a.save({enabled:true, dailyLimit:1});
  const results = await Promise.allSettled([a.client.generateJson({}), a.client.generateMultimodalJson({})]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].reason.status, 429);
  assert.equal(a.status().today.price, 0.009);
  assert.equal(b.status().today.calls, 0);
  b.save({enabled:false,dailyLimit:0});
  await assert.rejects(b.client.generateJson({}), {status:403});
  assert.equal(b.client.config.configured, false);
});

test("Shanghai schedules are opt-in, persist daily claims, stop on verification and still save the report", async t => {
  const db = openWorkbench(temp(t));
  t.after(db.close);
  const a = db.scope("default");
  a.store("radar-config").write({ platforms: { douyin: {enabled:true} }, todayKeywords:["测试","另外"] });
  let calls = 0, failures = 0;
  const opts = {
    operations: { monitorTick: async () => {}, act: async (_, body) => {
      calls++;
      assert.equal(body.provider, "browser");
      throw Object.assign(new Error("需要验证"), {status:424});
    } },
    readConfig: a.store("radar-config").read, readCandidates: () => [],
    recordFailure: () => failures++, busy: () => false,
  };
  const planner = workspaceSchedule(a, opts);
  const day = new Date("2026-12-15T00:02:00Z");
  await planner.tick(day);
  assert.equal(calls, 0);
  planner.save({scan:true, report:true, scanAt:"06:00", reportAt:"08:00", provider:"browser"});
  await planner.tick(new Date("2026-12-14T21:59:00Z"));
  assert.equal(calls, 0);
  await planner.tick(day);
  await workspaceSchedule(a, opts).tick(day);
  assert.equal(calls, 1);
  assert.equal(failures, 1);
  assert.equal(planner.status().jobs.length, 2);
  assert.equal(a.history({kind:"daily"}).total, 1);
  assert.equal(a.history().items[0].body.title, "2026-12-15 晨报");
});

test("extension binding, pairing, projects, comments and scheduled preferences are scoped per client", async t => {
  const {base, post} = await isolatedServer(t);
  const {id} = await (await post("/api/workspaces", {name:"客户二"})).json();
  const suffix = "?workspace=" + id;
  const get = async path => (await fetch(base + path)).json();
  const {key} = await (await post("/api/ops/chrome-pair" + suffix, {})).json();
  const capture = await fetch(base + "/api/ops/chrome-capture", {
    method:"POST", headers:{Origin:"chrome-extension://" + "a".repeat(32), "X-Douyin-Capture":key},
    body: JSON.stringify({kind:"comments", pageUrl:"https://www.douyin.com/video/7471252140422401337", comments:[{text:"怎么做？"}]}),
  });
  assert.equal(capture.status, 200);
  assert.equal((await capture.json()).workspace, "客户二");
  assert.equal(Object.keys((await get("/api/ops")).comments).length, 0);
  assert.equal(Object.keys((await get("/api/ops" + suffix)).comments).length, 1);
  await post("/api/projects" + suffix, {profile:{offer:"新服务"}});
  assert.equal((await get("/api/projects")).items.length, 0);
  assert.equal((await get("/api/projects" + suffix)).items.length, 1);
  await post("/api/workspace/schedule" + suffix, { provider:"auto", scan:false, report:true, scanAt:"20:15", reportAt:"21:15" });
  assert.equal((await get("/api/workspaces")).schedule.report, false);
  assert.equal((await get("/api/workspaces" + suffix)).schedule.report, true);
  assert.equal((await fetch(base + "/api/projects?workspace=missing")).status, 404);
});

test("automatic backups retain seven verified days without removing the original import", t => {
  const root = temp(t);
  fs.writeFileSync(path.join(root, "data/projects.json"), "[]");
  const db = openWorkbench(root);
  t.after(db.close);
  for (let day = 10; day <= 18; day++) db.dailyBackup("2026-12-" + day);
  const folder = path.join(root, "data", "backups");
  const days = fs.readdirSync(path.join(folder, "daily")).sort();
  assert.equal(days.length, 7);
  assert.equal(days[0], "2026-12-12.sqlite");
  assert.ok(fs.readdirSync(folder).some(name => name.startsWith("before-sqlite-")));
  assert.ok(fs.statSync(path.join(folder, "daily", days[0])).size > 0);
});
