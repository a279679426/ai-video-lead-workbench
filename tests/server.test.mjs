import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { isolatedServer } from "./isolated-server.mjs";

test("manual import uses full pool capacity and HTTP preserves split UTF-8 characters", async (t) => {
  const prior = Array.from({length: 1001}, (_, i) => ({ id: String(i), platform: "douyin", source: "live-browser" }));
  const { dir, base, post } = await isolatedServer(t, {}, { "radar-candidates": prior });
  const file = path.join(dir, "data/radar-candidates.json");
  const response = await post("/api/radar/candidates", { title: "手动录入" });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).report.items.length, 1002);
  assert.equal(JSON.parse(fs.readFileSync(file)).length, 1001); // Legacy JSON stays unchanged.
  assert.equal((await (await fetch(base + "/api/radar/report")).json()).report.items.length, 1002);
  const body = Buffer.from(JSON.stringify({ profile: { offer: "中文😄" } }));
  const split = body.indexOf("中") + 1;
  const req = http.request(base + "/api/projects", { method: "POST" });
  const responsePromise = once(req, "response");
  req.write(body.subarray(0, split));
  await delay(15);
  req.end(body.subarray(split));
  const [result] = await responsePromise;
  result.setEncoding("utf8");
  let raw = "";
  for await (const chunk of result) raw += chunk;
  assert.equal(JSON.parse(raw).project.profile.offer, "中文😄");
});

test("local API origin checks preserve Chrome pairing and video suffix ranges", async (t) => {
  const { dir, base } = await isolatedServer(t);
  const denied = await fetch(base + "/api/projects", { headers: { Origin: "https://example.org" } });
  assert.equal(denied.status, 403);
  const origin = "chrome-extension://" + "a".repeat(32);
  const options = await fetch(base + "/api/ops/chrome-capture", { method: "OPTIONS", headers: { Origin: origin } });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get("Access-Control-Allow-Origin"), origin);
  fs.writeFileSync(path.join(dir, "data/generated-videos/sample.mp4"), "0".repeat(1024) + "abcd");
  const range = (Range) => fetch(base + "/api/studio/avatar/latest", { headers: { Range } });
  const suffix = await range("bytes=-3");
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get("Content-Range"), "bytes 1025-1027/1028");
  assert.equal(await suffix.text(), "bcd");
  assert.equal((await range("bytes=-0")).status, 416);
  assert.equal(await (await range("bytes=1024-1025")).text(), "ab");
});

test("rematch bounds scoring, preserves missing signals and refuses stale config writes", async (t) => {
  let active = 0, peak = 0, onRequest;
  let observedProfile;
  const model = http.createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const input = JSON.parse(JSON.parse(text).messages[1].content);
    observedProfile = input.profile;
    if (input.candidates) {
      peak = Math.max(peak, ++active);
      onRequest?.();
      await delay(20);
      active--;
    }
    const output = input.candidates ? {items: input.candidates.map(({ id }) => ({ id, audienceFit: 0 }))} : { todayKeywords: ["新词"] };
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(output) } }] }));
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  t.after(() => model.close());
  const { base, post } = await isolatedServer(t, {
    MODEL_API_KEY: "local-test", MODEL_BASE_URL: "http://127.0.0.1:" + model.address().port,
  }, { "radar-candidates": Array.from({length: 125}, (_, i) => ({
    id: String(i), platform: "douyin", signals: { offerFit: 70 },
  })) });
  const original = { niche: "测试", targetCustomer: "客户", recentKeywords: ["保留"], platforms: { douyin: { enabled: true } } };
  const get = async path => (await fetch(base + path)).json();
  await post("/api/radar/config", original);
  const first = await post("/api/radar/rematch", {});
  assert.equal(first.status, 200);
  assert.deepEqual((await first.json()).config.keywords, ["新词", "保留"]);
  assert.deepEqual((await get("/api/radar/report")).report.items[0].signals, { offerFit: 70, audienceFit: 0 });
  assert.ok(peak <= 3);
  const started = new Promise(resolve => { onRequest = resolve; });
  const pending = post("/api/radar/rematch", {});
  await started;
  await post("/api/radar/config", { ...original, niche: "更新" });
  assert.equal((await pending).status, 409);
  assert.equal((await get("/api/radar/config")).config.niche, "更新");
  const previous = { ...original, accountProfile: { importedProfileText: "上个客户的资料" }, watchAccounts: ["上个客户"] };
  await post("/api/radar/config", previous);
  const customerProfile = { name:"客户 A", industry: "摄影", customer: "新客户", offer: "课程" };
  const blocked = await post("/api/radar/rematch", { customerProfile });
  assert.equal(blocked.status, 409);
  const { project } = await (await post("/api/projects", { profile: customerProfile })).json();
  const { id } = await (await post("/api/workspaces", { projectId: project.id })).json();
  assert.ok(id);
  assert.equal((await (await post("/api/workspaces", { projectId: project.id })).json()).id, id);
  const switched = await post("/api/radar/rematch?workspace=" + id, {});
  assert.equal(switched.status, 200);
  assert.equal(JSON.stringify(observedProfile).includes("上个客户"), false);
  assert.equal((await get("/api/radar/config?workspace=" + id)).config.niche, "摄影");
  assert.equal((await get("/api/radar/report?workspace=" + id)).report.items.length, 0);
  assert.deepEqual((await get("/api/radar/config")).config, previous);
});
