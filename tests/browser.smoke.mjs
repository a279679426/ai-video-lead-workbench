import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { chromium } from "playwright";
import { isolatedServer } from "./isolated-server.mjs";

test("desktop and mobile navigation, manual leads and Douyin comments", async (t) => {
  const { base } = await isolatedServer(t);
  const browser = await chromium.launch({ channel: process.env.DOUYIN_BROWSER_CHANNEL || "chrome", headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(response.url() + " " + response.status());
  });
  await page.goto(base + "/?抖音=overview", { waitUntil: "networkidle" });
  const nav = (view) => page.locator('.nav-item[data-view="' + view + '"]').click();
  const tab = (key) => page.locator('.ops-tabs [data-tab="' + key + '"]').click();
  const views = await page.locator(".nav-item").evaluateAll(list => list.map(n => n.dataset.view));
  const tabs = await page.locator(".ops-tabs button").evaluateAll(list => list.map(n => n.dataset.tab));
  assert.equal(views.length, 11);
  assert.equal(tabs.length, 9);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const view of views) {
      await nav(view);
      await page.locator('[data-view-panel="' + view + '"].active').waitFor();
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
      if (scroll > width) errors.push([view, width, scroll]);
    }
    await nav("operations");
    for (const key of tabs) {
      await tab(key);
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
      if (scroll > width) errors.push([key, width, scroll]);
    }
  }
  await nav("pool");
  await page.locator("#openImport").click();
  await page.locator("#candidateTitle").fill("人工测试线索");
  const id = "7471252140422401337";
  await page.locator("#candidateUrl").fill("https://www.douyin.com/video/" + id);
  await page.locator("#saveCandidate").click();
  await page.locator("#poolGrid").getByText("人工测试线索").waitFor();
  await page.locator("#poolTimeWindow").selectOption("today");
  assert.equal(await page.locator("#poolGrid .signal-card").count(), 0);
  await page.locator('#poolFilters [data-filter="all"]').click();
  await page.locator("#poolGrid").getByText(/发布时间待核验/).waitFor();
  await page.locator("#findFeature").click();
  await page.locator("#featureQuery").fill("评论工作台");
  await page.locator("#featureQuery").press("Enter");
  const form = page.locator('form[data-form="import-comments"]');
  await form.locator('[name="id"]').fill(id);
  await page.waitForLoadState("networkidle");
  assert.equal(await form.locator('[name="id"]').inputValue(), id);
  await form.locator("textarea").fill(Array.from({length: 61}, (_, i) => "评论" + i + "怎么做？").join("\n"));
  await form.locator('[name="own"]').check();
  await form.locator("button").click();
  await page.locator('[data-action="more-comments"]').click();
  assert.equal(await page.locator(".ops-comment").count(), 61);
  assert.equal(await page.locator('[data-filter="work"]').inputValue(), id);
  await tab("overview");
  await page.getByText("61 条自有作品评论").waitFor();
  await tab("bench");
  await page.locator('[name="sampleSource"]').selectOption("local");
  await page.locator('form[data-form="estimate"] button').click();
  await page.locator('[data-action="start"]').click();
  await page.locator('#ops-progress [data-action="report"]').waitFor();
  const reportUrl = new URL(page.url());
  assert.equal(reportUrl.searchParams.get("抖音"), "bench");
  assert.ok(reportUrl.searchParams.get("报告"));
  await page.reload({ waitUntil: "networkidle" });
  await page.locator("#ops-content").getByText(/人工测试线索/).first().waitFor();
  await page.locator(".brand").click();
  assert.equal(new URL(page.url()).searchParams.has("抖音"), false);
  await nav("studio");
  await page.locator("#studioRewrittenText").fill("测试第一句。第二句。");
  await page.locator("#studioCoverText").fill("手工封面");
  await page.locator("#studioSubtitleSize").selectOption({ label: "大号" });
  await page.locator("#studioDuration").selectOption("60");
  await page.evaluate(() => {
    window.speechSynthesis.speak = utterance => { window.spoken = utterance.text; };
    window.speechSynthesis.cancel = () => { window.spoken = ""; };
  });
  await page.locator("#studioPreviewVoice").click();
  assert.equal(await page.evaluate(() => window.spoken), "测试第一句。第二句。");
  await page.locator("#studioStopVoice").click();
  assert.equal(await page.evaluate(() => window.spoken), "");
  async function download(button) {
    const pending = page.waitForEvent("download");
    await page.locator(button).click();
    return fs.readFileSync(await (await pending).path(), "utf8");
  }
  const srt = await download("#studioDownloadSrt");
  assert.match(srt, /00:01:00,000/);
  assert.match(srt, /第二句/);
  const kit = await download("#studioDownloadPackage");
  assert.match(kit, /手工封面/);
  assert.match(kit, /大号/);
  assert.deepEqual(errors, []);
});

test("workspace controls, multi-tab data isolation, archive recovery and refresh", async (t) => {
  const items = Array.from({ length: 2001 }, (_, i) => ({
    platform: "douyin", id: String(i), title: "线索" + i, source: "live-browser",
  }));
  const { base } = await isolatedServer(t, {}, { "radar-candidates": items });
  const browser = await chromium.launch({channel:"chrome",headless:true});
  t.after(() => browser.close());
  const context = await browser.newContext({viewport:{width:390,height:844}});
  const first = await context.newPage();
  const other = await context.newPage();
  const errors = [];
  for (const page of [first, other]) {
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(12000);
    await page.goto(base, {waitUntil:"networkidle"});
  }
  await first.click('.space-switch [data-space-tab="history"]');
  await first.click("#archiveRows summary");
  await first.click("#archiveRows .primary");
  await first.getByText(/线索已恢复/).waitFor();
  await first.click('#spaceDialog [data-space-tab="spaces"]');
  await first.fill('#spacePanel [name="name"]', "新空间测试");
  await first.click('#spacePanel .primary');
  await first.waitForURL(/workspace=/);
  await first.waitForLoadState("networkidle");
  const id = new URL(first.url()).searchParams.get("workspace");
  assert.equal(await first.inputValue("#spaceSelect"), id);
  assert.equal(await other.inputValue("#spaceSelect"), "default");
  assert.equal(await first.textContent("#metricScanned"), "0");
  assert.equal(await other.textContent("#metricScanned"), "2000");
  await first.click('.space-switch [data-space-tab="model"]');
  await first.fill('#spacePanel [name="limit"]', "13");
  await first.click('#spacePanel .primary');
  await first.getByText("已更新本空间的模型设置。").waitFor();
  await first.click('#spaceDialog [data-space-tab="schedule"]');
  await first.check('#spacePanel [name="report"]');
  await first.fill('#spacePanel [name="reportAt"]', "23:59");
  await first.click('#spacePanel .primary');
  await first.getByText("定时任务已保存。").waitFor();
  assert.equal(await first.evaluate(() => document.querySelector("#spaceDialog").scrollWidth <= document.querySelector("#spaceDialog").clientWidth), true);
  await first.reload({waitUntil:"networkidle"});
  await first.click('.space-switch [data-space-tab="model"]');
  assert.equal(await first.inputValue('#spacePanel [name="limit"]'), "13");
  await first.click("#closeSpace");
  await first.click('.nav-item[data-view="pool"]');
  await first.click("#openImport");
  await first.fill("#candidateTitle", "空间独有作品");
  await first.click("#saveCandidate");
  await first.getByText("空间独有作品").first().waitFor();
  assert.equal(await first.textContent("#metricScanned"), "1");
  await other.reload({waitUntil:"networkidle"});
  assert.equal(await other.textContent("#metricScanned"), "2000");
  await other.click('.space-switch [data-space-tab="model"]');
  assert.equal(await other.inputValue('#spacePanel [name="limit"]'), "0");
  await other.click("#closeSpace");
  await other.click('.nav-item[data-view="delivery"]');
  await other.click("#newDeliveryProject");
  await other.fill("#deliveryName", "客户测试");
  await other.fill("#deliveryNiche", "摄影");
  await other.fill("#deliveryCustomer", "新手");
  await other.fill("#deliveryOffer", "课程");
  await other.click("#syncDeliveryRadar");
  await other.waitForURL(/view=profile/);
  await other.waitForLoadState("networkidle");
  assert.equal(await other.inputValue("#configNiche"), "摄影");
  assert.equal(await other.textContent("#metricScanned"), "0");
  assert.equal(await first.textContent("#metricScanned"), "1");
  assert.deepEqual(errors, []);
});
