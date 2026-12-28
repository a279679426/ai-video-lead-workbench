import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ModelError } from "./model.mjs";

const execFileAsync = promisify(execFile);
const validId = (value) => typeof value === "string" && /^\d{10,25}$/.test(value);

export function cliBody(result) {
  const data = result?.data;
  const service = data?.result || data;
  const payload = service?.data?.data || service?.data || service;
  if (result?.ok !== true || [data, service, payload].some((part) =>
    [part?.err_no, part?.error_code].some((code) => code != null && Number(code) !== 0),
  )) {
    const code = result?.error?.code;
    if (code === "AUTH_REQUIRED") throw new ModelError("抖音官方 CLI 需要扫码授权。", 424);
    throw new ModelError("抖音官方 CLI 未能返回请求的数据。请检查授权和作品可用状态。", 502);
  }
  return payload;
}

export function normalizeCliWorks(payload) {
  const records = Array.isArray(payload) ? payload : [
    payload?.ItemIds, payload?.item_ids, payload?.items, payload?.item_list, payload?.video_list,
    payload?.aweme_list, payload?.ItemList, payload?.FavoriteList, payload?.list,
  ].find(Array.isArray);
  if (!records) throw new ModelError("抖音 CLI 的作品列表返回格式无法识别。", 502);
  return records.flatMap((record) => {
    const item = record?.aweme_info || record?.item || record;
    const itemId = typeof item === "string" ? item : item?.item_id || item?.aweme_id || item?.ItemId;
    if (!validId(itemId)) return [];
    const seconds = Number(item?.create_time);
    return [{
      itemId,
      title: item?.title || item?.desc || "",
      author: item?.author?.nickname || item?.nickname || "",
      publishedAt: seconds > 0 && seconds < 10_000_000_000 ? new Date(seconds * 1000).toISOString() : null,
      transcript: item?.high_quality_text || "",
      likes: item?.statistics?.digg_count ?? null,
      comments: item?.statistics?.comment_count ?? null,
      url: `https://www.douyin.com/video/${itemId}`,
    }];
  });
}

export function createDouyinCli(env) {
  const binary = env.DOUYIN_OPEN_CLI_BIN || path.join(os.homedir(), ".local", "bin", "douyin-open-cli");
  const installed = () => fs.existsSync(binary);

  async function run(args) {
    if (!installed()) throw new ModelError("本机尚未安装抖音官方 CLI。", 424);
    let stdout;
    try {
      ({ stdout } = await execFileAsync(binary, args, { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 }));
    } catch (error) {
      if (!error.stdout) throw new ModelError("抖音官方 CLI 运行失败或超时。", 502);
      stdout = error.stdout;
    }
    try {
      return JSON.parse(stdout);
    } catch {
      throw new ModelError("抖音官方 CLI 没有返回有效数据。", 502);
    }
  }

  async function status() {
    if (!installed()) return { installed: false, loggedIn: false };
    const data = cliBody(await run(["auth", "status"]));
    return { installed: true, loggedIn: data.logged_in === true && data.reauthorization_required !== true };
  }

  async function login(step) {
    const data = cliBody(await run(["auth", "login", step === "complete" ? "--complete" : "--begin"]));
    const imagePath = data?.qr_image_path;
    let qrImage = "";
    if (typeof imagePath === "string" && path.isAbsolute(imagePath) && path.extname(imagePath) === ".png") {
      const stat = await fs.promises.stat(imagePath);
      if (stat.isFile() && stat.size <= 512 * 1024) {
        const image = await fs.promises.readFile(imagePath);
        if (image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
          qrImage = `data:image/png;base64,${image.toString("base64")}`;
        }
      }
    }
    return {
      qrImage,
      loggedIn: data?.status === "authorized" || (await status()).loggedIn,
      pending: data?.status === "pending",
    };
  }

  async function list(kind) {
    const args = kind === "favorites" ? ["user", "favorites"] : ["video", "list"];
    return normalizeCliWorks(cliBody(await run([...args, "--count", "20"])));
  }

  async function text(id) {
    const data = cliBody(await run(["video", "text", "--video-id", id]));
    return typeof data?.high_quality_text === "string" ? data.high_quality_text.trim() : "";
  }

  return { installed, status, login, list, text };
}
