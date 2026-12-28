import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cliBody } from "./douyin-cli.mjs";

const execFileAsync = promisify(execFile);
const MOBILE_USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const MAX_VIDEO_DURATION_MS = 30 * 60 * 1000;
const AUDIO_CHUNK_SECONDS = 5 * 60;
const AUDIO_CHUNK_NAME = /^audio-\d{3}\.wav$/;
const DTK_RESULT_MARKER = "__DTK_RESULT__";
const DEFAULT_DTK_PYTHON = "/Users/root1/miniconda3/envs/dtk-v5-test/bin/python";
const DEFAULT_DTK_REPO = "/Users/root1/Desktop/短视频/.dtk-v5-test";

export class DouyinTranscriptError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "DouyinTranscriptError";
    this.status = status;
  }
}

export function extractPublicUrl(value) {
  const match = String(value || "").match(/https?:\/\/[^\s<>"'()[\]]+/i);
  return (match?.[0] || "").replace(/[，。！？、；：）】》」』,.!?;:]+$/u, "");
}

export function extractDouyinVideoId(value) {
  const source = String(value || "");
  const pathMatch = source.match(/\/(?:share\/)?video\/(\d{10,25})(?:[/?#]|$)/i);
  if (pathMatch) return pathMatch[1];
  try {
    const url = new URL(extractPublicUrl(source) || source);
    const modalId = url.searchParams.get("modal_id");
    return /^\d{10,25}$/.test(modalId || "") ? modalId : "";
  } catch {
    return "";
  }
}

export function isAllowedDouyinUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    const hostname = url.hostname.toLowerCase();
    return (
      hostname === "douyin.com" ||
      hostname.endsWith(".douyin.com") ||
      hostname === "iesdouyin.com" ||
      hostname.endsWith(".iesdouyin.com")
    );
  } catch {
    return false;
  }
}

export function parseRouterData(html) {
  const marker = "window._ROUTER_DATA = ";
  const start = String(html || "").indexOf(marker);
  if (start === -1) {
    throw new DouyinTranscriptError(
      "抖音没有返回这条视频的公开信息。请确认链接可公开播放后重试。",
      422,
    );
  }
  const jsonStart = start + marker.length;
  const jsonEnd = html.indexOf("</script>", jsonStart);
  if (jsonEnd === -1) {
    throw new DouyinTranscriptError("抖音公开视频信息格式发生变化，请稍后重试。", 502);
  }
  try {
    return JSON.parse(html.slice(jsonStart, jsonEnd).trim().replace(/;$/, ""));
  } catch {
    throw new DouyinTranscriptError("暂时无法解析抖音返回的视频信息，请稍后重试。", 502);
  }
}

function findVideoItem(value, videoId, seen = new Set()) {
  if (!value || typeof value !== "object" || seen.has(value)) return null;
  seen.add(value);
  if (String(value.aweme_id || "") === String(videoId) && value.video) return value;
  for (const child of Object.values(value)) {
    const found = findVideoItem(child, videoId, seen);
    if (found) return found;
  }
  return null;
}

export function extractVideoItem(routerData, videoId) {
  const direct =
    routerData?.loaderData?.["video_(id)/page"]?.videoInfoRes?.item_list?.[0];
  const item = direct?.video ? direct : findVideoItem(routerData, videoId);
  if (!item) {
    throw new DouyinTranscriptError(
      "这条抖音视频可能已删除、设为私密或需要登录，无法读取公开内容。",
      422,
    );
  }
  return item;
}

export function cleanTranscript(value) {
  return String(value || "")
    .replace(/^\s*\[[^\]]{1,20}\]\s*$/gm, "")
    .replace(/^\s*\([^)]{1,20}\)\s*$/gm, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function parseDtkBridgeOutput(value) {
  const line = String(value || "")
    .split(/\r?\n/)
    .reverse()
    .find((entry) => entry.startsWith(DTK_RESULT_MARKER));
  if (!line) {
    throw new DouyinTranscriptError("抖音解析程序没有返回有效结果。", 502);
  }
  try {
    return JSON.parse(line.slice(DTK_RESULT_MARKER.length));
  } catch {
    throw new DouyinTranscriptError("抖音解析结果格式不正确。", 502);
  }
}

function resolveBinary(rootDir, relativeFallback, candidates) {
  return (
    candidates.find((candidate) => candidate && fs.existsSync(candidate)) ||
    path.join(rootDir, relativeFallback)
  );
}

export function createDouyinTranscriptService({
  rootDir,
  env = process.env,
  officialCliBin = path.join(os.homedir(), ".local", "bin", "douyin-open-cli"),
  runCommand = execFileAsync,
  resolveItem,
} = {}) {
  const curlBin = resolveBinary(rootDir, "/usr/bin/curl", ["/usr/bin/curl"]);
  const ffmpegBin = resolveBinary(rootDir, "ffmpeg", [
    env.FFMPEG_BIN,
    "/Users/root1/homebrew2/bin/ffmpeg",
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
  ]);
  const whisperBin = resolveBinary(rootDir, "whisper-cli", [
    env.WHISPER_BIN,
    "/Users/root1/homebrew2/bin/whisper-cli",
    "/opt/homebrew/bin/whisper-cli",
    "/usr/local/bin/whisper-cli",
  ]);
  const modelPath =
    env.WHISPER_MODEL ||
    path.join(rootDir, "models", "ggml-small-q5_1.bin");
  const dtkPython = env.DOUYIN_DTK_PYTHON || DEFAULT_DTK_PYTHON;
  const dtkRepo = env.DOUYIN_DTK_REPO || DEFAULT_DTK_REPO;
  const dtkBridge = path.join(rootDir, "scripts", "douyin_dtk_bridge.py");
  const dtkConfigured =
    fs.existsSync(dtkPython) &&
    fs.existsSync(dtkRepo) &&
    fs.existsSync(dtkBridge);
  const officialCliInstalled = fs.existsSync(officialCliBin);

  const configured =
    fs.existsSync(curlBin) &&
    fs.existsSync(ffmpegBin) &&
    fs.existsSync(whisperBin) &&
    fs.existsSync(modelPath) &&
    dtkConfigured;

  async function run(binary, args, options = {}) {
    try {
      return await runCommand(binary, args, {
        timeout: options.timeout || 180_000,
        maxBuffer: options.maxBuffer || 8 * 1024 * 1024,
      });
    } catch (error) {
      const detail = String(error?.stderr || error?.message || "");
      if (/timed out|ETIMEDOUT/i.test(detail)) {
        throw new DouyinTranscriptError("处理超时，请检查网络后重试。", 504);
      }
      throw error;
    }
  }

  async function resolveVideoId(input) {
    const publicUrl = extractPublicUrl(input);
    if (!publicUrl || !isAllowedDouyinUrl(publicUrl)) {
      throw new DouyinTranscriptError("请粘贴有效的抖音公开视频链接。");
    }
    const directId = extractDouyinVideoId(publicUrl);
    if (directId) return { videoId: directId, inputUrl: publicUrl };

    let currentUrl = publicUrl;
    // Only inspect one redirect at a time. The first Douyin redirect usually
    // contains the video ID even when the landing page cannot be reached.
    for (let hop = 0; hop < 3; hop += 1) {
      let redirectUrl = "";
      for (const method of ["head", "get"]) {
        try {
          const result = await run(
            curlBin,
            [
              "--silent",
              "--show-error",
              "--max-time",
              "15",
              "--max-redirs",
              "0",
              "--user-agent",
              MOBILE_USER_AGENT,
              ...(method === "head" ? ["--head"] : ["--range", "0-0", "--max-filesize", "1048576"]),
              "--output",
              "/dev/null",
              "--write-out",
              "%{redirect_url}",
              currentUrl,
            ],
            { timeout: 20_000 },
          );
          redirectUrl = String(result.stdout || "").trim();
          if (redirectUrl) break;
        } catch {
          // Some short links reject HEAD; try a bounded GET before giving up.
        }
      }
      if (!redirectUrl) {
        throw new DouyinTranscriptError("抖音短链接跳转失败，请确认链接仍然有效。", 422);
      }
      if (!isAllowedDouyinUrl(redirectUrl)) {
        throw new DouyinTranscriptError("短链接跳转目标不是抖音，已停止处理。", 400);
      }
      const videoId = extractDouyinVideoId(redirectUrl);
      if (videoId) return { videoId, inputUrl: publicUrl };
      currentUrl = redirectUrl;
    }
    throw new DouyinTranscriptError("抖音短链接跳转过多，未找到视频编号。", 422);
  }

  async function getDtkPublicItem(videoId) {
    const bridgeUrl = `https://www.iesdouyin.com/share/video/${videoId}/`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const result = await run(
          dtkPython,
          [dtkBridge, bridgeUrl, "--repo", dtkRepo],
          { timeout: 100_000, maxBuffer: 16 * 1024 * 1024 },
        );
        return parseDtkBridgeOutput(result.stdout);
      } catch (error) {
        const detail = String(error?.stderr || error?.stdout || error?.message || "");
        if (/私密|删除|没有可用的公开播放地址/u.test(detail)) {
          throw new DouyinTranscriptError(detail.match(/(这条视频[^\r\n]*)/u)?.[1] || detail, 422);
        }
        if (attempt < 2) continue;
        if (/ConnectError|ConnectionError|is_connect error|TransportFailure/i.test(detail)) {
          throw new DouyinTranscriptError("连接抖音视频详情失败（已自动重试3次），请检查网络后重试。", 502);
        }
        if (error instanceof DouyinTranscriptError) throw error;
        throw new DouyinTranscriptError("抖音视频详情解析失败（已自动重试3次），请稍后重试。", 502);
      }
    }
  }

  async function readOfficialText(videoId) {
    if (!officialCliInstalled) return null;
    try {
      const { stdout } = await run(
        officialCliBin, ["video", "text", "--video-id", videoId],
        { timeout: 15_000, maxBuffer: 1024 * 1024 },
      );
      const data = cliBody(JSON.parse(stdout));
      const text = data?.high_quality_text;
      if (typeof text !== "string" || !text.trim()) return null;
      return {
        title: typeof data.title === "string" ? data.title : "",
        text: text.trim(),
        url: `https://www.douyin.com/video/${videoId}`,
        author: typeof data.nickname === "string" ? data.nickname : "",
        platform: "douyin",
        duration: null,
        method: "抖音官方 CLI 作品文本",
      };
    } catch {
      return null;
    }
  }

  async function transcribe(input, findSavedSource, { skipOfficial = false } = {}) {
    let videoIdFromLink;
    if (!resolveItem) {
      const { videoId } = await resolveVideoId(input);
      videoIdFromLink = videoId;
      const saved = findSavedSource?.(videoId);
      if (saved) return saved;
      const official = skipOfficial ? null : await readOfficialText(videoId);
      if (official) return official;
    }
    if (!configured) {
      throw new DouyinTranscriptError(
        "未取得抖音官方作品文本，本地转写组件也未配齐。请检查 CLI 授权或本地转写配置。",
        503,
      );
    }
    const item = await (resolveItem ? resolveItem(input) : getDtkPublicItem(videoIdFromLink));
    const videoId = String(item.videoId || "");
    const durationMs = Number(item.durationMs || 0);
    if (durationMs > MAX_VIDEO_DURATION_MS) {
      throw new DouyinTranscriptError("当前仅支持30分钟以内的抖音视频。", 413);
    }
    const playUrl = (item.playUrls || []).find((value) => /^https?:\/\//i.test(value)) || "";
    if (!playUrl) {
      throw new DouyinTranscriptError("这条公开视频没有可用的视频播放地址。", 422);
    }

    const tempDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "douyin-transcript-"),
    );
    const videoPath = path.join(tempDir, "source.mp4");
    const audioPattern = path.join(tempDir, "audio-%03d.wav");
    try {
      await run(
        curlBin,
        [
          "--location",
          "--fail",
          "--silent",
          "--show-error",
          "--max-time",
          "600",
          "--max-filesize",
          String(MAX_VIDEO_BYTES),
          "--user-agent",
          item.userAgent || MOBILE_USER_AGENT,
          "--referer",
          "https://www.douyin.com/",
          "--output",
          videoPath,
          playUrl,
        ],
        { timeout: 610_000 },
      );
      const stat = await fs.promises.stat(videoPath);
      if (!stat.size) throw new Error("empty media");

      await run(
        ffmpegBin,
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          videoPath,
          "-map",
          "0:a:0",
          "-vn",
          "-ar",
          "16000",
          "-ac",
          "1",
          "-c:a",
          "pcm_s16le",
          "-f",
          "segment",
          "-segment_time",
          String(AUDIO_CHUNK_SECONDS),
          "-reset_timestamps",
          "1",
          audioPattern,
        ],
        { timeout: 300_000 },
      );
      const audioChunks = (await fs.promises.readdir(tempDir))
        .filter((name) => AUDIO_CHUNK_NAME.test(name))
        .sort();
      if (!audioChunks.length) {
        throw new DouyinTranscriptError("视频中没有可识别的音轨。", 422);
      }
      const transcriptParts = [];
      for (const chunkName of audioChunks) {
        const chunkPath = path.join(tempDir, chunkName);
        const outputPrefix = path.join(tempDir, chunkName.replace(/\.wav$/, ""));
        await run(
          whisperBin,
          [
            "-m",
            modelPath,
            "-f",
            chunkPath,
            "-l",
            "zh",
            "-otxt",
            "-of",
            outputPrefix,
            "-np",
            "-nt",
          ],
          { timeout: 300_000, maxBuffer: 12 * 1024 * 1024 },
        );
        const part = cleanTranscript(
          await fs.promises.readFile(`${outputPrefix}.txt`, "utf8"),
        );
        if (part) transcriptParts.push(part);
      }
      const text = transcriptParts.join("\n\n");
      if (!text) {
        throw new DouyinTranscriptError(
          "没有识别到清晰人声，请换一条有人声的视频。",
          422,
        );
      }
      return {
        title: String(item.title || "").trim(),
        text,
        url: item.canonicalUrl || `https://www.douyin.com/video/${videoId}`,
        author: String(item.author || "").trim(),
        platform: "douyin",
        duration: durationMs ? Math.round(durationMs / 1000) : null,
        method: item.method || "Douyin_TikTok_Download_API v5 + 本机离线语音识别",
      };
    } catch (error) {
      if (error instanceof DouyinTranscriptError) throw error;
      const detail = String(error?.stderr || error?.message || "");
      if (/Maximum file size exceeded|CURLE_FILESIZE_EXCEEDED/i.test(detail)) {
        throw new DouyinTranscriptError("视频超过500MB，暂不支持在线采集。", 413);
      }
      if (/does not contain any stream|Output file does not contain/i.test(detail)) {
        throw new DouyinTranscriptError("视频中没有可识别的音轨。", 422);
      }
      throw new DouyinTranscriptError(
        "视频下载或本地转写失败，请稍后重试。",
        502,
      );
    } finally {
      await fs.promises.rm(tempDir, { recursive: true, force: true });
    }
  }

  return {
    config: {
      configured,
      ffmpegBin,
      whisperBin,
      modelPath,
      dtkPython,
      dtkRepo,
      dtkConfigured,
      officialCliInstalled,
    },
    transcribe,
    resolveVideoId,
  };
}
