import { collectVisibleDouyinPage } from "./visible-page.js";

const key = document.querySelector("#key");
const button = document.querySelector("#collect");
const status = document.querySelector("#status");
const saved = await chrome.storage.local.get("workbenchKey");
if (saved.workbenchKey) key.value = saved.workbenchKey;

button.addEventListener("click", async () => {
  try {
    const token = key.value.trim();
    if (!/^[a-f\d]{48}$/.test(token)) throw new Error("请先从工作台复制绑定码。");
    button.disabled = true;
    status.textContent = "正在读取当前页面…";
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!/https:\/\/(?:[\w.-]+\.)?douyin\.com\//i.test(tab?.url || "")) throw new Error("请先切换到抖音页面。");
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: collectVisibleDouyinPage });
    if (!result || result.error) throw new Error(result?.error || "这张页面暂时无法读取。");
    const response = await fetch("http://127.0.0.1:4317/api/ops/chrome-capture", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Douyin-Capture": token },
      body: JSON.stringify(result),
    });
    const outcome = await response.json();
    if (!response.ok) throw new Error(outcome.error || "采集结果未能写回工作台。");
    await chrome.storage.local.set({ workbenchKey: token });
    if (result.kind === "search") status.textContent = `已读取 ${outcome.count} 条作品，线索池新增 ${outcome.inserted} 条。`;
    else if (result.kind === "profile") status.textContent = `已更新 ${outcome.count} 条公开作品${outcome.followers == null ? "" : "及粉丝快照"}。`;
    else status.textContent = `已读取 ${outcome.read} 条评论，当前作品共有 ${outcome.count} 条样本。`;
    if (outcome.workspace) status.textContent += ` 已写入「${outcome.workspace}」。`;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
