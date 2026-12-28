import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { collectVisibleDouyinPage } from "../browser-extension/visible-page.js";
import { parseCount } from "./collector.mjs";
import { ModelError } from "./model.mjs";

const require = createRequire(import.meta.url);
const origin = "https://www.douyin.com";
const discovery = `${origin}/jingxuan`;
const videoCard = '[id^="waterfall_item_"], [data-e2e="search-result"] a[href*="/video/"], [data-aweme-id]';
const commentRow = '[data-e2e="comment-item"], [data-e2e="comment-list-item"], [data-testid="comment-item"], #comment-list [data-id]';

export function normalizeBrowserWorks(rawCards) {
  const results = new Map();
  for (const card of rawCards) {
    if (!/^\d{10,25}$/.test(card.itemId || "")) continue;
    const lines = card.lines || [];
    const time = lines.find((line) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(line));
    const authorIndex = lines.findIndex((line) => line.startsWith("@"));
    const isSearchCard = /^\d{1,2}:\d{2}(?::\d{2})?$/.test(lines[0]) && lines.length >= 5;
    const title = (isSearchCard ? lines[2] : card.title ||
      lines.find((line) => line.length > 3 && !line.startsWith("@") && line !== time)) || "";
    results.set(card.itemId, {
      itemId: card.itemId,
      title: title || `抖音作品 ${card.itemId}`,
      author: lines[authorIndex]?.slice(1) || (isSearchCard ? lines[3].replace(/^@/, "") : ""),
      url: `${origin}/video/${card.itemId}`,
      duration: time || "",
      publishedLabel: (authorIndex >= 0 ? lines[authorIndex + 1] : isSearchCard ? lines[4] : "") || "",
      likes: isSearchCard ? parseCount(lines[1]) : null,
    });
  }
  return [...results.values()];
}

async function checkedPage(page) {
  const gate = await page.evaluate(() => ({
    title: document.title,
    text: (document.body?.innerText || "").slice(0, 1200),
    verification: Boolean(document.querySelector('iframe[src*="captcha"], [id*="captcha-verify"]')),
  }));
  if (gate.verification || /验证码中间页|安全验证|访问过于频繁|请完成验证|拖动滑块|进行安全验证/u.test(gate.title + gate.text)) {
    throw new ModelError("抖音网页要求安全验证。请在工作台专用 Chrome 中完成验证后重试。", 424);
  }
  if (/登录后查看|登录后继续|登录后解锁/u.test(gate.text)) {
    throw new ModelError("这部分页面要求登录。请在工作台专用 Chrome 中扫码后重试。", 424);
  }
}

export function createDouyinBrowser({ rootDir, env }) {
  const profile = path.join(rootDir, "data", "douyin-browser-profile");
  let contextPromise;
  const attentionPages = new Map();

  function available() {
    try { return Boolean(require.resolve("playwright")); } catch { return false; }
  }

  function getContext() {
    if (!available()) throw new ModelError("本机缺少 Playwright。请安装工作台依赖后重试。", 503);
    if (!contextPromise) {
      fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
      const { chromium } = require("playwright");
      contextPromise = chromium.launchPersistentContext(profile, {
        channel: env.DOUYIN_BROWSER_CHANNEL || "chrome", headless: false, locale: "zh-CN",
        viewport: null, timeout: 20_000,
      }).then((context) => {
        context.on("close", () => { contextPromise = undefined; attentionPages.clear(); });
        return context;
      }).catch(() => {
        contextPromise = undefined;
        throw new ModelError("无法打开工作台专用 Chrome。请检查 Chrome 是否已安装，或关闭上一次遗留的专用窗口。", 503);
      });
    }
    return contextPromise;
  }

  async function open() {
    const context = await getContext();
    const waiting = [...attentionPages.values()].findLast((page) => !page.isClosed());
    if (waiting) {
      await waiting.bringToFront();
      return;
    }
    const home = context.pages().find((page) => page.url().replace(/\/$/, "") === discovery);
    if (home) {
      await home.bringToFront();
      return;
    }
    const page = context.pages().find((item) => item.url() === "about:blank") || await context.newPage();
    await page.goto(discovery, { waitUntil: "domcontentloaded", timeout: 20_000 });
    await page.bringToFront();
  }

  async function browse(url, run, navigate = (page) => page.goto(url, { waitUntil: "domcontentloaded", timeout: 25_000 })) {
    const context = await getContext();
    const target = new URL(url);
    const samePage = (page) => {
      try {
        const current = new URL(page.url());
        const route = (url) => decodeURIComponent(url.pathname).replace(/^\/jingxuan(?=\/)/, "").replace(/\/$/, "");
        return current.origin === target.origin && route(current) === route(target);
      } catch { return false; }
    };
    const waiting = attentionPages.get(url);
    const existing = waiting && !waiting.isClosed() ? waiting : context.pages().findLast(samePage);
    const page = existing || await context.newPage();
    let needsAttention = false;
    try {
      if (existing) await checkedPage(page);
      if (!existing || !samePage(page)) await navigate(page);
      const result = await run(page);
      attentionPages.delete(url);
      return result;
    } catch (error) {
      if (error.status === 424) {
        // Keep the exact page open so the user can resolve the visible prompt.
        needsAttention = true;
        attentionPages.set(url, page);
        await page.bringToFront().catch(() => {});
      }
      if (error instanceof ModelError) throw error;
      throw new ModelError("抖音网页加载或读取超时。请检查专用 Chrome 里的页面状态。", 502);
    } finally {
      if (!needsAttention && !existing) await page.close().catch(() => {});
    }
  }

  async function search(keyword, { limit = 15, sortType = 0 } = {}) {
    const target = `${discovery}/search/${encodeURIComponent(keyword)}?type=general`;
    const navigateFromSearchBox = async (page) => {
      if (!page.url().startsWith(discovery)) {
        await page.goto(discovery, { waitUntil: "domcontentloaded", timeout: 20_000 });
      }
      const input = page.getByPlaceholder("搜索你感兴趣的内容").first();
      await input.waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
      await checkedPage(page);
      if (!(await input.isVisible())) throw new ModelError("抖音精选搜索框未加载。请在专用 Chrome 打开精选首页后重试。", 422);
      await input.fill(keyword);
      await input.press("Enter");
      await page.waitForURL((url) => url.origin === origin && decodeURIComponent(url.pathname).includes(`/search/${keyword}`), { timeout: 10000 }).catch(() => {});
      await checkedPage(page);
      if (!decodeURIComponent(new URL(page.url()).pathname).includes(`/search/${keyword}`)) {
        throw new ModelError("抖音搜索页没有打开，请检查专用 Chrome 的搜索框。", 422);
      }
    };
    return browse(target, async (page) => {
      await page.locator(videoCard).first().waitFor({ timeout: 8000 }).catch(() => {});
      await checkedPage(page);
      let sortApplied = sortType === 0;
      if (sortType) {
        const filter = page.getByText("筛选", { exact: true }).first();
        if (await filter.isVisible()) {
          await filter.click({ timeout: 2500 });
          const options = sortType === 2 ? ["最新发布"] : ["最多点赞", "点赞最多"];
          for (const label of options) {
            const option = page.getByText(label, { exact: true }).first();
            if (await option.isVisible()) {
              await option.click({ timeout: 2500 });
              await page.locator(videoCard).first().waitFor({ timeout: 4000 }).catch(() => {});
              sortApplied = true;
              break;
            }
          }
        }
      }
      const capture = await page.evaluate(collectVisibleDouyinPage, { kind: "search" });
      const items = (capture.items || []).slice(0, limit);
      if (!items.length) {
        const text = await page.locator("body").innerText({ timeout: 2500 });
        if (!/没有找到|暂无搜索结果|没有相关结果/u.test(text)) {
          throw new ModelError("浏览器未识别到抖音搜索卡片。请打开专用 Chrome 检查页面。", 422);
        }
      }
      return { items, sortApplied };
    }, navigateFromSearchBox);
  }

  async function comments(id) {
    return browse(`${origin}/video/${id}`, async (page) => {
      await page.locator(`[data-e2e="comment-list"], ${commentRow}, [data-e2e="comment-tab"]`)
        .first().waitFor({ timeout: 8000 }).catch(() => {});
      await checkedPage(page);
      const active = page.locator('[data-e2e="feed-item"]').filter({ has: page.locator('[data-e2e="feed-active-video"]') });
      const activeEntry = active.locator('[data-e2e="feed-comment-icon"]').filter({ visible: true }).first();
      const entry = page.locator('[data-e2e="comment-tab"]:visible, [data-e2e="video-comment"]:visible').first();
      const openPanel = page.locator(`${commentRow}, [data-e2e="comment-list"]`).filter({ visible: true }).first();
      if (!(await openPanel.isVisible())) {
        if (await activeEntry.isVisible()) await activeEntry.click({ timeout: 2500 });
        else if (await entry.isVisible()) await entry.click({ timeout: 2500 });
      }
      await page.locator(commentRow).first().waitFor({ timeout: 5500 }).catch(() => {});
      await checkedPage(page);
      const capture = await page.evaluate(collectVisibleDouyinPage, { kind: "comments" });
      const finalUrl = new URL(capture.pageUrl || page.url());
      const capturedId = finalUrl.searchParams.get("modal_id") || finalUrl.pathname.match(/^\/video\/(\d+)\/?$/)?.[1];
      if (capturedId !== id) return { title: "", comments: [], status: "unavailable" };
      const rows = (capture.comments || []).slice(0, 50);
      const empty = capture.empty || (!rows.length && await page.getByText(/暂无评论|还没有评论/u).first().isVisible());
      return { title: capture.title || "", comments: rows, status: rows.length ? "visible" : empty ? "empty" : "unavailable" };
    });
  }

  async function profileData(url) {
    return browse(url, async (page) => {
      await page.locator('[data-e2e="user-post-list"], [data-e2e="user-info-fans"]').first().waitFor({ timeout: 8000 }).catch(() => {});
      await checkedPage(page);
      const detail = await page.evaluate(collectVisibleDouyinPage);
      if (detail.kind !== "profile") throw new ModelError(detail.error || "这个主页没有返回可识别的公开账号信息。", 422);
      return { items: normalizeBrowserWorks(detail.items), title: detail.title, followers: parseCount(detail.followers) };
    });
  }

  return { available, open, search, comments, profileData };
}
