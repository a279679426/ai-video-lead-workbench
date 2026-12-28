export function collectVisibleDouyinPage(options) {
  const url = new URL(document.URL);
  if (url.protocol !== "https:" || !(url.hostname === "douyin.com" || url.hostname.endsWith(".douyin.com"))) {
    return { error: "请先切换到抖音网页。" };
  }
  const text = (node) => (node?.innerText || "").trim();
  const visible = (node) => {
    if (!node.getClientRects().length) return false;
    const style = getComputedStyle(node);
    return style.visibility === "visible" && style.display !== "none";
  };
  const idOf = (value) => (String(value || "").match(/(?:\/video\/|modal_id=|^)(\d{10,25})(?:\D|$)/) || [])[1] || "";
  const pageWorkId = idOf(url.searchParams.get("modal_id")) || idOf(url.pathname.match(/^\/video\/\d+\/?$/)?.[0]);
  if (pageWorkId && options?.kind !== "search") {
    const listSelector = '[data-e2e="comment-list"], #comment-list';
    const rowSelector = '[data-e2e="comment-item"], [data-e2e="comment-list-item"], [data-testid="comment-item"], #comment-list [data-id]';
    const commentLists = [...document.querySelectorAll(listSelector)].filter(visible);
    const activeFeed = [...document.querySelectorAll('[data-e2e="feed-active-video"]')]
      .find(visible)?.closest('[data-e2e="feed-item"]');
    const list = commentLists.find((node) => activeFeed?.contains(node)) || commentLists[0];
    const scope = list || activeFeed || document;
    const owner = list?.closest('[data-e2e="feed-item"]') || activeFeed || document;
    const comments = [...scope.querySelectorAll(rowSelector)].filter(visible).map((node) => {
      // A root comment can contain reply rows. Read its own header and body, then handle replies as separate rows.
      const ownPart = (selector) => [...node.querySelectorAll(selector)].find((part) => part.closest(rowSelector) === node);
      const header = ownPart(".comment-item-info-wrap");
      const next = header?.nextElementSibling;
      const body = ownPart('[data-e2e="comment-content"], [data-e2e="comment-item-content"], [data-testid="comment-content"], [class*="comment-text"]')
        || next?.querySelector(":scope > span");
      const author = header?.querySelector('a[href*="/user/"], [data-e2e="comment-user-name"]')
        || ownPart('a[href*="/user/"], [data-e2e="comment-user-name"]');
      const stats = ownPart(".comment-item-stats-container");
      const likes = text(ownPart('[data-e2e="comment-like-count"], [data-e2e="comment-digg-count"]'))
        || [...(stats?.querySelectorAll("span") || [])].map(text).find((value) => /^[\d.,]+\s*[万wW]?$/.test(value)) || null;
      const platformReplied = text(ownPart(".comment-item-tag")) === "作者回复过";
      const authorIsCreator = text(header).split("\n").some((label) => label === "作者");
      return {
        id: node.getAttribute("data-comment-id") || node.getAttribute("data-id") || "", text: text(body),
        author: text(author?.querySelector('[data-click-from="title"]') || author).split("\n")[0], likes, platformReplied, authorIsCreator,
      };
    }).filter((row) => row.text).slice(0, 80);
    const empty = !comments.length && /暂无评论|还没有评论/u.test(text(list || owner.querySelector('[data-e2e="comment-panel"]')));
    if (!comments.length && !empty) return { error: "没有识别到可见评论。请先展开评论区，等评论出现后再采集。" };
    return {
      kind: "comments", pageUrl: url.href, comments, empty,
      title: text(owner.querySelector('[data-e2e="video-desc"]')) || text(owner.querySelector("h1")),
    };
  }
  if (/^\/user\/[\w.-]+\/?$/u.test(url.pathname)) {
    const own = url.pathname.replace(/\/$/, "") === "/user/self";
    const privateTab = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')]
      .some((node) => /私密作品|喜欢|收藏|稍后再看/u.test(text(node)));
    if (privateTab) return { error: "请切换到公开「作品」页签后再读取主页。" };
    const followers = text(document.querySelector('[data-e2e="user-info-fans"]')).match(/[\d.,]+\s*[万wW]?/u)?.[0] || null;
    const list = document.querySelector('[data-e2e="user-post-list"]');
    const items = [...(list?.querySelectorAll('a[href*="/video/"]') || [])].filter(visible).slice(0, 20).map((node) => ({
      itemId: idOf(node.href), title: node.getAttribute("title") || node.querySelector("img[alt]")?.alt || "",
      lines: text(node).split("\n").map((line) => line.trim()).filter(Boolean),
    })).filter((item) => item.itemId);
    if (followers === null && !items.length) return { error: "这个主页没有可识别的粉丝数或公开作品。" };
    return { kind: "profile", own, pageUrl: url.href, title: document.title, followers, items };
  }
  const search = decodeURIComponent(url.pathname).match(/\/search\/(.+)/);
  if (!search) return { error: "请打开抖音搜索结果或作品详情。" };
  const items = {};
  const cards = document.querySelectorAll('[id^="waterfall_item_"], [data-aweme-id], [data-item-id], a[href*="/video/"], a[href*="modal_id="]');
  for (const node of cards) {
    if (!visible(node)) continue;
    const card = node.closest('[id^="waterfall_item_"], [data-aweme-id], [data-item-id]') || node;
    const childLink = card.matches("a") ? card : card.querySelector('a[href*="/video/"], a[href*="modal_id="]');
    const itemId = idOf(card.id.replace(/^waterfall_item_/, "")) || idOf(card.dataset.awemeId)
      || idOf(card.dataset.itemId) || idOf(childLink?.href);
    if (!itemId || items[itemId]) continue;
    const lines = text(card).split("\n").map((line) => line.trim()).filter(Boolean);
    const duration = lines.findIndex((line) => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(line));
    const authorIndex = lines.findIndex((line) => line.startsWith("@"));
    const title = text(card.querySelector('[data-e2e="search-result-video-desc"], [data-e2e="video-desc"]'))
      || text(card.querySelector(".search-result-card .videoImage")?.nextElementSibling?.firstElementChild?.firstElementChild)
      || (duration === 0 && lines.length >= 3 ? lines[2] : childLink?.title ||
        lines.find((line) => line.length >= 6 && !line.startsWith("@")));
    if (!title) continue;
    items[itemId] = {
      itemId, title, duration: duration < 0 ? "" : lines[duration],
      author: authorIndex < 0 ? "" : lines[authorIndex].replace(/^@\s*/, ""),
      publishedLabel: authorIndex < 0 ? "" : (lines[authorIndex + 1] || "").replace(/^[·\s]+/, ""),
      likes: duration === 0 && /^[\d.,]+\s*[万wW]?$/.test(lines[1] || "") ? lines[1] : null,
    };
    if (Object.keys(items).length === 30) break;
  }
  return Object.keys(items).length
    ? { kind: "search", keyword: search[1], pageUrl: url.href, items: Object.values(items) }
    : { error: "页面上尚未识别到作品编号。请切换到「视频」或打开作品详情。" };
}
