import fs from "node:fs";
import http from "node:http";
import { pipeline } from "node:stream";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { loadRuntimeEnv } from "./lib/env.mjs";
import { ModelError } from "./lib/model.mjs";
import { findStudioScriptIssues, spokenCharacters } from "./lib/studio-script.mjs";
import { createVolcSpeechClient, VolcSpeechError } from "./lib/volc-speech.mjs";
import { createVolcVideoClient, VolcVideoError } from "./lib/volc-video.mjs";
import {
  createDouyinTranscriptService,
  DouyinTranscriptError,
  extractPublicUrl,
  isAllowedDouyinUrl,
} from "./lib/douyin-transcript.mjs";
import { createDouyinSearchClient, DouyinSearchError, douyinSearchPlan } from "./lib/douyin-search.mjs";
import { createDouyinBrowser } from "./lib/douyin-browser.mjs";
import { createDouyinCli } from "./lib/douyin-cli.mjs";
import { createDouyinOperations } from "./lib/douyin-operations.mjs";
import {
  benchmarkPrompt,
  contentPrompt,
  deliveryPrompt,
  deliverySafetyPrompt,
  radarBatchScorePrompt,
  radarKeywordRefreshPrompt,
  radarRewritePrompt,
  reviewPrompt,
  searchPlanPrompt,
  studioScriptPlanningPrompt,
  studioScriptPrompt,
  videoDiagnosisPrompt,
} from "./lib/prompts.mjs";
import { buildDailyReport, normalizeCandidate } from "./lib/radar.mjs";
import { buildAccountReport } from "./lib/accounts.mjs";
import { deliveryClaimViolations } from "./lib/delivery.mjs";
import {
  CANDIDATE_LIMIT,
  adaptCollectorItems,
  mergeCollectedCandidates,
  updateCollectorState,
} from "./lib/collector.mjs";
import {
  collectorProviderCatalog,
  platformSearchUrl,
} from "./lib/providers.mjs";
import { createProjectStore } from "./lib/store.mjs";
import { openWorkbench } from "./lib/database.mjs";
import { localClock, workspaceModel, workspaceSchedule } from "./lib/workspace-services.mjs";

const filename = fileURLToPath(import.meta.url);
const execFileAsync = promisify(execFile);
const rootDir = path.dirname(filename);
const publicDir = path.join(rootDir, "public");
const preparingAvatarVideos = new Map();
const env = loadRuntimeEnv(rootDir);
const database = openWorkbench(rootDir);
const volcSpeech = createVolcSpeechClient(env);
const volcVideo = createVolcVideoClient(env);
const douyinTranscript = createDouyinTranscriptService({
  rootDir,
  env,
  officialCliBin: env.DOUYIN_OPEN_CLI_BIN || undefined,
});
// Offline transcription and all media processing should use the same toolchain.
const ffmpegBin = env.FFMPEG_BIN || (fs.existsSync(douyinTranscript.config.ffmpegBin)
  ? douyinTranscript.config.ffmpegBin : "ffmpeg");
const siblingProbe = path.join(path.dirname(ffmpegBin), "ffprobe");
const ffprobeBin = env.FFPROBE_BIN || (fs.existsSync(siblingProbe) ? siblingProbe : "ffprobe");
const douyinSearch = createDouyinSearchClient(env);
const browser = createDouyinBrowser({ rootDir, env });
const benchmarkLibrary = JSON.parse(
  fs.readFileSync(path.join(rootDir, "data", "benchmark-library.json"), "utf8"),
);
const douyinSearchProvider = "douyin-open-api";
const port = Number(env.PORT || 4317);

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(data));
}

function safeAvatarTaskId(value) {
  const taskId = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{6,120}$/.test(taskId)) {
    throw new ModelError("视频任务ID无效。", 400);
  }
  return taskId;
}

async function prepareAvatarVideo(taskId, generatedVideoDir) {
  const safeTaskId = safeAvatarTaskId(taskId);
  const finalPath = path.join(generatedVideoDir, `${safeTaskId}.mp4`);
  if (fs.existsSync(finalPath) && fs.statSync(finalPath).size > 1024) {
    return finalPath;
  }
  if (preparingAvatarVideos.has(finalPath)) {
    return preparingAvatarVideos.get(finalPath);
  }
  const preparation = (async () => {
    const result = await volcVideo.getLipSyncResult(safeTaskId);
    if (!result.resultUrl) {
      throw new ModelError("视频仍在云端生成，请稍后再试。", 409);
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "avatar-result-"));
    const sourcePath = path.join(tempDir, "source-video");
    const normalizedPath = path.join(tempDir, "browser-video.mp4");
    try {
      await execFileAsync(
        "/usr/bin/curl",
        [
          "--location",
          "--fail",
          "--silent",
          "--show-error",
          "--max-time",
          "300",
          "--output",
          sourcePath,
          result.resultUrl,
        ],
        { timeout: 310_000, maxBuffer: 4 * 1024 * 1024 },
      );
      const { stdout } = await execFileAsync(ffprobeBin, [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,codec_name",
        "-of",
        "json",
        sourcePath,
      ]);
      const streams = JSON.parse(stdout || "{}").streams || [];
      const videoCodec = streams.find((stream) => stream.codec_type === "video")?.codec_name;
      const audioCodec = streams.find((stream) => stream.codec_type === "audio")?.codec_name;
      const codecArgs =
        videoCodec === "h264" && (!audioCodec || audioCodec === "aac")
          ? ["-c", "copy"]
          : [
              "-c:v",
              "libx264",
              "-preset",
              "veryfast",
              "-crf",
              "21",
              "-pix_fmt",
              "yuv420p",
              "-c:a",
              "aac",
              "-b:a",
              "128k",
            ];
      await execFileAsync(
        ffmpegBin,
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          sourcePath,
          ...codecArgs,
          "-movflags",
          "+faststart",
          normalizedPath,
        ],
        { timeout: 600_000, maxBuffer: 8 * 1024 * 1024 },
      );
      fs.renameSync(normalizedPath, finalPath);
      return finalPath;
    } catch (error) {
      throw new ModelError(
        `生成结果已返回，但转换为浏览器兼容视频失败：${String(error?.message || "").slice(0, 180)}`,
        502,
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  })().finally(() => preparingAvatarVideos.delete(finalPath));
  preparingAvatarVideos.set(finalPath, preparation);
  return preparation;
}

function serveVideoFile(request, response, filePath, download = false) {
  const size = fs.statSync(filePath).size;
  const commonHeaders = {
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename="digital-human.mp4"`,
  };
  const range = String(request.headers.range || "");
  const match = range.match(/^bytes=(\d*)-(\d*)$/);
  if (match && (match[1] || match[2])) {
    const suffix = !match[1];
    const start = suffix ? Math.max(0, size - Number(match[2])) : Number(match[1]);
    const end = !suffix && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
      response.writeHead(416, { "Content-Range": `bytes */${size}` });
      response.end();
      return;
    }
    response.writeHead(206, {
      ...commonHeaders,
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1),
    });
    pipeline(fs.createReadStream(filePath, { start, end }), response, () => {});
    return;
  }
  response.writeHead(200, {
    ...commonHeaders,
    "Content-Length": String(size),
  });
  pipeline(fs.createReadStream(filePath), response, () => {});
}

function latestGeneratedVideo(generatedVideoDir) {
  const candidates = fs
    .readdirSync(generatedVideoDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".mp4") &&
        !entry.name.includes("-original"),
    )
    .map((entry) => {
      const filePath = path.join(generatedVideoDir, entry.name);
      return { filePath, name: entry.name, stat: fs.statSync(filePath) };
    })
    .filter((entry) => entry.stat.size > 1024)
    .sort((left, right) => right.stat.mtimeMs - left.stat.mtimeMs);
  return candidates[0] || null;
}

async function readJson(request) {
  request.setEncoding("utf8");
  let source = "";
  for await (const chunk of request) {
    source += chunk;
    if (source.length > 2_000_000) throw new ModelError("请求内容过大。", 413);
  }
  try {
    return source ? JSON.parse(source) : {};
  } catch {
    throw new ModelError("请求不是有效JSON。", 400);
  }
}

async function readBuffer(request, maxBytes = 180 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new ModelError("视频文件过大，请先压缩到180MB以内。", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseMultipartBody(buffer, contentType = "") {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) throw new ModelError("上传请求缺少 multipart boundary。", 400);
  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const fields = {};
  const files = {};
  let start = buffer.indexOf(boundary);
  while (start !== -1) {
    start += boundary.length;
    if (buffer.slice(start, start + 2).toString() === "--") break;
    if (buffer.slice(start, start + 2).toString() === "\r\n") start += 2;
    const end = buffer.indexOf(boundary, start);
    if (end === -1) break;
    let part = buffer.slice(start, end);
    if (part.slice(-2).toString() === "\r\n") part = part.slice(0, -2);
    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd > 0) {
      const header = part.slice(0, headerEnd).toString("utf8");
      const body = part.slice(headerEnd + 4);
      const name = header.match(/name="([^"]+)"/)?.[1];
      const filename = header.match(/filename="([^"]*)"/)?.[1];
      const mimeType = header.match(/content-type:\s*([^\r\n]+)/i)?.[1]?.trim() || "";
      if (name) {
        if (filename) files[name] = { filename, mimeType, buffer: body };
        else fields[name] = body.toString("utf8");
      }
    }
    start = end;
  }
  return { fields, files };
}

function safeUploadName(name = "video.mp4") {
  const ext = path.extname(name).slice(0, 12) || ".mp4";
  return `upload${ext.replace(/[^\w.]/g, "")}`;
}

async function probeVideo(videoPath) {
  const { stdout } = await execFileAsync(ffprobeBin, [
    "-v",
    "error",
    "-show_entries",
    "format=duration,size:stream=codec_type,width,height",
    "-of",
    "json",
    videoPath,
  ]);
  const info = JSON.parse(stdout || "{}");
  const videoStream = (info.streams || []).find((stream) => stream.width && stream.height) || {};
  return {
    duration: Number(info.format?.duration) || 0,
    size: Number(info.format?.size) || 0,
    hasAudio: (info.streams || []).some((stream) => stream.codec_type === "audio"),
    width: Number(videoStream.width) || 0,
    height: Number(videoStream.height) || 0,
  };
}

async function normalizeVoiceSample(upload) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-clone-"));
  const inputPath = path.join(
    tempDir,
    safeUploadName(upload.filename || "voice-sample.webm"),
  );
  const outputPath = path.join(tempDir, "voice-sample.wav");
  try {
    fs.writeFileSync(inputPath, upload.buffer);
    await execFileAsync(ffmpegBin, [
      "-y",
      "-loglevel",
      "error",
      "-fflags",
      "+genpts",
      "-i",
      inputPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "24000",
      "-c:a",
      "pcm_s16le",
      outputPath,
    ]);
    const { stdout } = await execFileAsync(ffprobeBin, [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      outputPath,
    ]);
    let duration = Number(String(stdout || "").trim());
    if (!Number.isFinite(duration) || duration <= 0) {
      const wavSize = fs.statSync(outputPath).size;
      duration = Math.max(0, (wavSize - 44) / (24_000 * 2));
    }
    if (duration < 5) {
      throw new ModelError("录音至少需要 5 秒；建议连续录制 15—30 秒。", 400);
    }
    if (duration > 35) {
      throw new ModelError("录音不能超过 35 秒；建议保留最清晰的 15—30 秒。", 400);
    }
    return {
      buffer: fs.readFileSync(outputPath),
      duration,
      format: "wav",
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

async function generateSystemVoice({ text, voice, rate }) {
  const allowedVoices = new Set(["Tingting", "Meijia", "Sinji"]);
  const cleanVoice = String(voice || "");
  const cleanText = String(text || "").trim();
  if (!cleanText) throw new ModelError("缺少要生成的口播文案。", 400);
  if (!allowedVoices.has(cleanVoice)) {
    throw new ModelError("请选择可用的中文系统音色。", 400);
  }
  if (cleanText.length > 4_000) {
    throw new ModelError("本次口播文案过长，请拆分后生成。", 400);
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "system-voice-"));
  const textPath = path.join(tempDir, "script.txt");
  const aiffPath = path.join(tempDir, "voice.aiff");
  const mp3Path = path.join(tempDir, "voice.mp3");
  try {
    fs.writeFileSync(textPath, cleanText, "utf8");
    await execFileAsync("/usr/bin/say", [
      "-v",
      cleanVoice,
      "-r",
      String(Math.max(100, Math.min(260, Math.round(180 * (Number(rate) || 1))))),
      "-f",
      textPath,
      "-o",
      aiffPath,
    ]);
    await execFileAsync(ffmpegBin, [
      "-y",
      "-loglevel",
      "error",
      "-i",
      aiffPath,
      "-ar",
      "24000",
      "-ac",
      "1",
      "-codec:a",
      "libmp3lame",
      "-b:a",
      "128k",
      mp3Path,
    ]);
    return fs.readFileSync(mp3Path);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function frameTimes(duration) {
  if (!duration || duration < 3) return [0];
  const ratios = [0.02, 0.12, 0.28, 0.46, 0.66, 0.86];
  return ratios.map((ratio) => Math.max(0.2, Math.min(duration - 0.2, duration * ratio)));
}

async function extractVideoEvidence(upload) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-diagnosis-"));
  const videoPath = path.join(tempDir, safeUploadName(upload.filename));
  try {
    fs.writeFileSync(videoPath, upload.buffer);
    const meta = await probeVideo(videoPath);
    if (!meta.width || !meta.height) throw new Error("未找到视频画面，请检查上传文件。");
    const audioPath = path.join(tempDir, "audio.mp3");
    if (meta.hasAudio) await execFileAsync(ffmpegBin, [
      "-y",
      "-i",
      videoPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-b:a",
      "48k",
      audioPath,
    ]);
    const frames = [];
    for (const [index, time] of frameTimes(meta.duration).entries()) {
      const framePath = path.join(tempDir, `frame-${index + 1}.jpg`);
      await execFileAsync(ffmpegBin, [
        "-y",
        "-ss",
        String(time),
        "-i",
        videoPath,
        "-frames:v",
        "1",
        "-vf",
        "scale=720:-2",
        "-q:v",
        "3",
        framePath,
      ]);
      if (fs.existsSync(framePath)) {
        frames.push({
          index: index + 1,
          time: Number(time.toFixed(2)),
          base64: fs.readFileSync(framePath).toString("base64"),
        });
      }
    }
    if (!frames.length) throw new Error("无法提取视频画面。");
    return {
      cleanup: () => fs.rmSync(tempDir, { recursive: true, force: true }),
      meta,
      audioBase64: fs.existsSync(audioPath) ? fs.readFileSync(audioPath).toString("base64") : "",
      frames,
    };
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw new ModelError(`视频解析失败：${error.message || "请换一个mp4视频重试。"}`, 400);
  }
}

function required(value, label) {
  if (!value || (typeof value === "string" && !value.trim())) {
    throw new ModelError(`请先填写${label}。`, 400);
  }
}

function cleanText(value, maxLength = 8000) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function cleanNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sanitizeVideoDiagnosisInput(body) {
  const creative = {
    title: cleanText(body?.creative?.title, 200),
    hook: cleanText(body?.creative?.hook, 1000),
    transcript: cleanText(body?.creative?.transcript, 16000),
    frameNotes: cleanText(body?.creative?.frameNotes, 4000),
  };
  const metrics = body?.metrics || {};
  return {
    isolation: {
      rule: "只诊断本次请求中显式提供的信息；不要使用历史对话、默认账号档案、工作台全局定位或任何未出现在本对象里的事实。",
      generatedAt: new Date().toISOString(),
    },
    purpose: {
      selected: cleanText(body?.purpose?.selected, 200),
      custom: cleanText(body?.purpose?.custom, 500),
      final: cleanText(body?.purpose?.final, 500),
    },
    profile: {
      customer: cleanText(body?.profile?.customer, 1000),
      offer: cleanText(body?.profile?.offer, 1000),
      platform: cleanText(body?.profile?.platform, 40),
      format: cleanText(body?.profile?.format, 200),
      cta: cleanText(body?.profile?.cta, 500),
    },
    video: {
      name: cleanText(body?.video?.name, 260),
      size: cleanNumber(body?.video?.size),
      type: cleanText(body?.video?.type, 80),
      duration: cleanNumber(body?.video?.duration),
      width: cleanNumber(body?.video?.width),
      height: cleanNumber(body?.video?.height),
      frames: Array.isArray(body?.video?.frames)
        ? body.video.frames.slice(0, 8).map((frame, index) => ({
            index: cleanNumber(frame?.index) || index + 1,
            time: cleanNumber(frame?.time),
          }))
        : [],
    },
    creative,
    metrics: {
      views: cleanText(metrics.views ?? metrics.Views, 80),
      completion: cleanText(metrics.completion ?? metrics.Completion, 80),
      avgWatch: cleanText(metrics.avgWatch ?? metrics.AvgWatch, 80),
      likes: cleanText(metrics.likes ?? metrics.Likes, 80),
      comments: cleanText(metrics.comments ?? metrics.Comments, 80),
      saves: cleanText(metrics.saves ?? metrics.Saves, 80),
      profileVisits: cleanText(metrics.profileVisits ?? metrics.ProfileVisits, 80),
      leads: cleanText(metrics.leads ?? metrics.Leads, 80),
      publishedAt: cleanText(metrics.publishedAt ?? metrics.PublishedAt, 80),
    },
  };
}

function applyCandidateAnalysis(candidates, analysisItems, matchedAt = new Date().toISOString()) {
  const valid = Array.isArray(analysisItems) ? analysisItems.filter((item) => item?.id) : [];
  const byId = new Map(valid.map((item) => [item.id, item]));
  let rematched = 0;
  const items = candidates.map((candidate) => {
    const item = byId.get(candidate.id);
    if (!item) return candidate;
    const scores = {};
    for (const key of ["audienceFit", "offerFit", "formatFit", "feasibility"]) {
      const raw = item[key];
      if ((typeof raw === "number" || typeof raw === "string" && raw.trim()) && Number.isFinite(Number(raw))) {
        scores[key] = Math.max(0, Math.min(100, Number(raw)));
      }
    }
    if (!Object.keys(scores).length) return candidate;
    rematched += 1;
    const refreshedTags = Array.isArray(item.tags)
      ? item.tags.filter(Boolean)
      : [];
    return {
      ...candidate,
      sourceTags: candidate.sourceTags || candidate.tags || [],
      signals: { ...candidate.signals, ...scores },
      hook: item.hook || candidate.hook,
      // 档案变化时必须替换旧赛道语义标签；原始检索标签单独保留在 sourceTags。
      tags: [...new Set(refreshedTags.length ? refreshedTags : candidate.tags || [])].slice(0, 10),
      notes: item.reason || candidate.notes,
      matchedAt,
    };
  });
  return { items, rematched };
}

async function scoreBatches(batches, score, controller) {
  const results = [];
  async function worker() {
    while (batches.length && !controller.signal.aborted) {
      const batch = batches.shift();
      results.push(await score(batch));
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, batches.length) }, worker));
  return results;
}

function chunk(items, size) {
  const groups = [];
  for (let index = 0; index < items.length; index += size) {
    groups.push(items.slice(index, index + size));
  }
  return groups;
}

const services = new Map();
function servicesFor(id) {
  if (services.has(id)) return services.get(id);
  const space = database.scope(id);
  const service = createWorkspaceService(space);
  services.set(id, service);
  return service;
}

function createWorkspaceService(space) {
  const folder = space.id === "default" ? path.join(rootDir, "data") : path.join(rootDir, "data", "spaces", space.id);
  const generatedVideoDir = path.join(folder, "generated-videos");
  fs.mkdirSync(generatedVideoDir, { recursive: true, mode: 0o700 });
  const tasks = space.store("video-tasks", {});
  function checkTask(taskId) {
    const owner = space.db.prepare("SELECT space FROM documents d, json_each(d.body) j WHERE d.kind='video-tasks' AND j.key=?").get(taskId);
    if ((owner?.space || "default") !== space.id) throw new ModelError("本空间没有这条视频任务。", 404);
  }
  const store = createProjectStore(space.store("projects"));
  const radarConfigStore = space.store("radar-config");
  const radarCandidateStore = space.store("radar-candidates");
  const collectorStateStore = space.store("collector-state");
  const billing = workspaceModel(rootDir, env, space);
  const model = billing.client;
  let douyinScan;
  const douyinOperations = createDouyinOperations({
    rootDir, browser, storage: space.store("douyin-operations"), cli: createDouyinCli(env), searchClient: douyinSearch,
    model, ingest: ingestCollected, readCandidates: radarCandidateStore.read, readConfig: radarConfigStore.read,
    resolveVideo: douyinTranscript.resolveVideoId,
    transcribe: douyinTranscript.config.configured
      ? (url) => douyinTranscript.transcribe(url, undefined, { skipOfficial: true })
      : undefined,
  });
  const schedule = workspaceSchedule(space, {
    operations: douyinOperations, readConfig: radarConfigStore.read, readCandidates: radarCandidateStore.read,
    recordFailure: recordCollectorRun, busy: () => Boolean(douyinScan) || douyinOperations.busy(),
  });

  function readCollectorState() {
    return {
      ...collectorStateStore.read(),
      douyinSearchConfigured: douyinSearch.configured,
    };
  }

  function recordCollectorRun(event) {
    return collectorStateStore.write(updateCollectorState(collectorStateStore.read(), event));
  }

  async function ingestCollected(body) {
    let candidates = adaptCollectorItems(body);
    if (body.analyze !== false && candidates.length && model.config.configured) {
      try {
        const analysis = await model.generateJson({
          system: radarBatchScorePrompt,
          input: {
            profile: radarConfigStore.read(),
            candidates: candidates.slice(0, 30).map((item) => ({
              id: item.id,
              platform: item.platform,
              author: item.author,
              title: item.title,
              keyword: body.keyword,
              mediaType: item.mediaType,
            })),
          },
          maxTokens: 4200,
          thinking: false,
        });
        candidates = applyCandidateAnalysis(candidates, analysis.items).items;
      } catch (error) {
        console.warn(`候选AI评分失败，保留默认评分：${error.message}`);
      }
    }
    const merged = mergeCollectedCandidates(radarCandidateStore.read(), candidates);
    space.transaction(() => {
      if (candidates.length) radarCandidateStore.write(merged.items);
      recordCollectorRun({
        platform: body.platform,
        keyword: body.keyword,
        provider: body.provider || "browser",
        ok: true,
        count: candidates.length,
        inserted: merged.inserted,
        updated: merged.updated,
        collectedAt: body.collectedAt || new Date().toISOString(),
      });
    });
    return { accepted: candidates.length, inserted: merged.inserted, updated: merged.updated };
  }

  async function collectDouyinKeywords(plan, analyze) {
    const results = [];
    for (const query of plan) {
      const event = { platform: "douyin", keyword: query.label, provider: douyinSearchProvider };
      try {
        const items = await douyinSearch.search(query);
        const counts = await ingestCollected({ ...event, items, analyze });
        results.push({ keyword: query.label, ok: true, ...counts });
      } catch (error) {
        if (!(error instanceof DouyinSearchError)) throw error;
        recordCollectorRun({ ...event, ok: false, authRequired: error.authRequired, error: error.message });
        results.push({ keyword: query.label, ok: false, error: error.message });
        if (error.authRequired || error.code === 28003017) break;
      }
    }
    return results;
  }

  async function handleApi(request, response, url) {
    const allowedHost = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host || "");
    const extensionOrigin = request.headers.origin;
    if (allowedHost && url.pathname === "/api/ops/chrome-capture" && /^chrome-extension:\/\/[a-p]{32}$/.test(extensionOrigin || "")) {
      response.setHeader("Access-Control-Allow-Origin", extensionOrigin);
      response.setHeader("Vary", "Origin");
      if (request.method === "OPTIONS") {
        response.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type, X-Douyin-Capture" });
        return response.end();
      }
      if (request.method === "POST") {
        const result = await douyinOperations.captureChrome(await readJson(request), request.headers["x-douyin-capture"]);
        return sendJson(response, 200, { ...result, workspace: space.name });
      }
    }
    if (!allowedHost || request.headers["sec-fetch-site"] === "cross-site" ||
      (request.headers.origin && request.headers.origin !== url.origin)) {
      throw new ModelError("请从本机工作台访问。", 403);
    }
    if (url.pathname === "/api/workspaces") {
      if (request.method === "GET") {
        return sendJson(response, 200, { id: space.id, items: database.list(), model: billing.status(), schedule: schedule.status() });
      }
      if (request.method === "POST") {
        const { name, projectId } = await readJson(request);
        if (!projectId) return sendJson(response, 201, database.create(name));
        const project = store.list().find(item => item.id === projectId);
        if (!project) throw new ModelError("请先保存这个客户。", 404);
        if (space.origin?.endsWith("/" + projectId)) return sendJson(response, 200, { id: space.id, name: space.name });
        const profile = project.profile;
        const config = {
          platforms: { douyin: { enabled: true } }, targetCustomer: profile.customer, niche: profile.industry,
          offer: profile.offer, contentFormat: profile.contentFormat,
          accountProfile: { accountName: profile.name, strengths: profile.proof, conversionPath: profile.conversionPath,
            mediaTypes: ["short-video"], accountUrls: profile.accountUrl ? [profile.accountUrl] : [] },
        };
        const created = database.create(profile.name, { origin: space.id + "/" + projectId,
          initial: { "radar-config": config, projects: [project] } });
        return sendJson(response, 201, created);
      }
    }
    if (request.method === "POST" && url.pathname === "/api/workspace/model") {
      return sendJson(response, 200, billing.save(await readJson(request)));
    }
    if (request.method === "POST" && url.pathname === "/api/workspace/schedule") {
      return sendJson(response, 200, schedule.save(await readJson(request)));
    }
    if (request.method === "GET" && url.pathname === "/api/workspace/archive") {
      return sendJson(response, 200, space.history(Object.fromEntries(url.searchParams)));
    }
    if (request.method === "POST" && url.pathname === "/api/workspace/restore") {
      return sendJson(response, 200, space.restore((await readJson(request)).id));
    }
    if (url.pathname === "/api/ops" || url.pathname.startsWith("/api/ops/")) {
      if (request.method === "GET" && url.pathname === "/api/ops") {
        return sendJson(response, 200, douyinOperations.get());
      }
      if (request.method === "POST" && /^\/api\/ops\/[a-z-]+$/.test(url.pathname)) {
        const result = await douyinOperations.act(url.pathname.split("/").at(-1), await readJson(request));
        return sendJson(response, 200, result);
      }
      throw new ModelError("未找到抖音运营操作。", 404);
    }
    if (request.method === "GET" && url.pathname === "/api/health") {
      return sendJson(response, 200, {
        ok: true,
        modelConfigured: model.config.configured,
        model: model.config.model,
        mode: "human-in-the-loop",
        version: "0.6.0",
      });
    }

    if (request.method === "GET" && url.pathname === "/api/studio/capabilities") {
      return sendJson(response, 200, {
        copywriting: {
          ready: model.config.configured,
          provider: model.config.configured ? model.config.model : "文本生成模型",
          note: model.config.configured ? "已复用当前获客工作台模型" : "需要配置模型 API Key",
        },
        collection: {
          ready: douyinTranscript.config.configured,
          provider: douyinTranscript.config.officialCliInstalled ? "抖音官方 CLI / 本机离线识别" : "本机离线识别",
          note: douyinTranscript.config.configured
            ? "优先复用雷达原文或读取官方作品文本，缺失时在本机转写"
            : "可尝试读取官方作品文本，本机离线转写组件尚未配齐",
        },
        speech: {
          ready: volcSpeech.config.configured,
          provider: "豆包声音复刻模型 2.0",
          note: volcSpeech.config.configured
            ? "新版 API Key 已配置，将自动使用默认项目的可用音色槽位"
            : "未配置时仍可使用浏览器本地音色试听",
        },
        avatar: {
          ready: volcVideo.config.configured,
          provider: "火山引擎视频改口型",
          note: "输入单人口播视频与克隆音频，保留原场景并重建人物口型",
        },
        publishing: {
          ready: false,
          provider: "各内容平台开放平台",
          note: "自动发布需要每个平台的企业开发者应用与用户授权",
        },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/studio/source") {
      const body = await readJson(request);
      required(body?.url, "对标链接");
      if (isAllowedDouyinUrl(extractPublicUrl(body.url))) {
        const source = await douyinTranscript.transcribe(body.url, (videoId) => {
          const item = radarCandidateStore.read().find((candidate) =>
            candidate.platform === "douyin" && candidate.externalId === videoId &&
            candidate.transcriptSource === douyinSearchProvider && candidate.transcript?.trim(),
          );
          if (!item) return null;
          return {
            title: item.title,
            text: item.transcript,
            url: item.url,
            author: item.author,
            platform: "douyin",
            duration: null,
            method: "抖音视频搜索 OpenAPI 作品文本",
          };
        });
        return sendJson(response, 200, { source });
      }
      const cleanUrl = (value) => String(value || "").trim().replace(/[?#].*$/, "").replace(/\/$/, "");
      const wanted = cleanUrl(body.url);
      const item = radarCandidateStore
        .read()
        .find((candidate) => cleanUrl(candidate.url) === wanted);
      if (!item) {
        throw new ModelError("目前可直接采集抖音公开视频；其他平台链接需先进入雷达素材库。", 404);
      }
      return sendJson(response, 200, {
        source: {
          title: item.title || "",
          text: item.transcript || item.hook || item.title || "",
          url: item.url || body.url,
          author: item.author || "",
          platform: item.platform || "",
        },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/studio/script") {
      if (!model.config.configured) {
        throw new ModelError("豆包模型尚未配置，暂时无法生成口播。", 503);
      }
      const body = await readJson(request);
      required(body?.source?.text || body?.source?.title, "原始文案或选题");
      const durationSeconds = Math.max(
        20,
        Math.min(600, Math.round(Number(body.durationSeconds) || 60)),
      );
      const minimumCharacters = Math.round(durationSeconds * 3.4);
      const maximumCharacters = Math.round(durationSeconds * 4.2);
      const generationInput = {
        source: {
          title: String(body.source.title || "").slice(0, 180),
          text: String(body.source.text || "").slice(0, 12_000),
          url: String(body.source.url || "").slice(0, 500),
        },
        durationSeconds,
        lengthGuide: {
          minimumCharacters,
          maximumCharacters,
          instruction: `完整口播正文必须为 ${minimumCharacters}—${maximumCharacters} 个汉字，以匹配约 ${durationSeconds} 秒配音。`,
        },
        goal: String(body.goal || "获得精准咨询").slice(0, 120),
        tone: String(body.tone || "专业、自然、有判断").slice(0, 120),
      };
      const editorialPlan = await model.generateJson({
        system: studioScriptPlanningPrompt,
        input: generationInput,
        maxTokens: 2200,
        thinking: false,
      });
      let result = await model.generateJson({
        system: studioScriptPrompt,
        input: { ...generationInput, editorialPlan },
        maxTokens: 5200,
        thinking: false,
      });
      const firstLength = spokenCharacters(result?.script);
      const firstIssues = findStudioScriptIssues(result?.script);
      if (
        firstLength < minimumCharacters ||
        firstLength > maximumCharacters ||
        firstIssues.length
      ) {
        result = await model.generateJson({
          system: studioScriptPrompt,
          input: {
            ...generationInput,
            editorialPlan,
            revision: {
              previousDraft: String(result?.script || "").slice(0, 8_000),
              currentCharacters: firstLength,
              qualityIssues: firstIssues,
              instruction:
                `上一版正文为 ${firstLength} 字，目标为 ${minimumCharacters}—${maximumCharacters} 字。同时必须修复qualityIssues列出的所有问题。请完整重写，只交付最终文案。`,
            },
          },
          maxTokens: 5200,
          thinking: false,
        });
      }
      result.durationSeconds = durationSeconds;
      return sendJson(response, 200, { result });
    }

    if (request.method === "GET" && url.pathname === "/api/studio/speech/status") {
      if (!volcSpeech.config.configured) {
        throw new ModelError("豆包语音尚未完成配置。", 503);
      }
      const status = await volcSpeech.getVoiceStatus();
      return sendJson(response, 200, { status });
    }

    if (request.method === "POST" && url.pathname === "/api/studio/speech/clone") {
      if (!volcSpeech.config.configured) {
        throw new ModelError("豆包语音尚未完成配置。", 503);
      }
      if (!(request.headers["content-type"] || "").includes("multipart/form-data")) {
        throw new ModelError("请上传现场录音。", 400);
      }
      const { fields, files } = parseMultipartBody(
        await readBuffer(request, 15 * 1024 * 1024),
        request.headers["content-type"],
      );
      const audio = files.audio;
      if (!audio?.mimeType?.startsWith("audio/")) {
        throw new ModelError("声音样本必须是音频文件。", 400);
      }
      if (fields.consent !== "true") {
        throw new ModelError("请确认声音属于本人或已获得明确授权。", 400);
      }
      const sample = await normalizeVoiceSample(audio);
      const status = await volcSpeech.cloneVoice({
        buffer: sample.buffer,
        format: sample.format,
        demoText: fields.demoText,
      });
      return sendJson(response, 200, {
        status,
        sample: { duration: Number(sample.duration.toFixed(1)) },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/studio/speech") {
      if (!volcSpeech.config.configured) {
        throw new ModelError("豆包语音尚未完成配置。", 503);
      }
      const body = await readJson(request);
      required(body?.text, "口播文案");
      const voice = await volcSpeech.getVoiceStatus();
      if (![2, 4].includes(Number(voice.status))) {
        throw new ModelError("当前音色还没有训练完成，请先现场录音并克隆音色。", 409);
      }
      const audio = await volcSpeech.synthesize({
        text: String(body.text).slice(0, 4000),
        rate: Number(body.rate) || 1,
      });
      response.writeHead(200, {
        "Content-Type": audio.contentType,
        "Content-Disposition": `attachment; filename="${audio.filename}"`,
        "Cache-Control": "no-store",
        "Content-Length": String(audio.buffer.length),
      });
      response.end(audio.buffer);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/studio/speech/system") {
      const body = await readJson(request);
      const audio = await generateSystemVoice({
        text: body.text,
        voice: body.voice,
        rate: body.rate,
      });
      response.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Disposition": 'attachment; filename="system-voice.mp3"',
        "Cache-Control": "no-store",
        "Content-Length": String(audio.length),
      });
      response.end(audio);
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/studio/avatar") {
      if (!volcVideo.config.configured) {
        throw new ModelError("视频改口型尚未完成AK/SK与TOS配置。", 503);
      }
      if (!(request.headers["content-type"] || "").includes("multipart/form-data")) {
        throw new ModelError("请上传参考视频和纯人声音频。", 400);
      }
      const { fields, files } = parseMultipartBody(
        await readBuffer(request),
        request.headers["content-type"],
      );
      const video = files.video;
      const audio = files.audio;
      if (!video?.mimeType?.startsWith("video/")) {
        throw new ModelError("参考素材必须是视频文件。", 400);
      }
      if (!audio?.mimeType?.startsWith("audio/")) {
        throw new ModelError("驱动素材必须是音频文件。", 400);
      }
      if (fields.consent !== "true") {
        throw new ModelError("请确认视频人物与声音均已获得授权。", 400);
      }
      const task = await volcVideo.submitLipSync({
        video,
        audio,
        alignAudio: fields.alignAudio !== "false",
        reverseLoop: fields.reverseLoop === "true",
      });
      tasks.write({ ...tasks.read(), [task.taskId]: true });
      return sendJson(response, 202, { task });
    }

    if (request.method === "GET" && url.pathname === "/api/studio/avatar/status") {
      const taskId = url.searchParams.get("taskId");
      required(taskId, "视频任务ID");
      checkTask(taskId);
      const result = await volcVideo.getLipSyncResult(taskId);
      return sendJson(response, 200, { result });
    }

    if (request.method === "GET" && url.pathname === "/api/studio/avatar/media") {
      const taskId = safeAvatarTaskId(url.searchParams.get("taskId"));
      checkTask(taskId);
      const filePath = await prepareAvatarVideo(taskId, generatedVideoDir);
      serveVideoFile(
        request,
        response,
        filePath,
        url.searchParams.get("download") === "1",
      );
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/studio/avatar/latest/status") {
      const latest = latestGeneratedVideo(generatedVideoDir);
      return sendJson(response, 200, {
        available: Boolean(latest),
        name: latest?.name || "",
        size: latest?.stat?.size || 0,
        modifiedAt: latest?.stat?.mtime?.toISOString?.() || "",
      });
    }

    if (request.method === "GET" && url.pathname === "/api/studio/avatar/latest") {
      const latest = latestGeneratedVideo(generatedVideoDir);
      if (!latest) throw new ModelError("本机还没有可恢复的视频。", 404);
      serveVideoFile(
        request,
        response,
        latest.filePath,
        url.searchParams.get("download") === "1",
      );
      return;
    }

    if (request.method === "GET" && url.pathname === "/api/radar/config") {
      return sendJson(response, 200, { config: radarConfigStore.read() });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/profile/ingest") {
      const body = await readJson(request);
      required(body.platform, "平台");
      required(body.url, "自己的账号主页链接");
      const config = radarConfigStore.read();
      const accountProfile = config.accountProfile || {};
      const resolvedAccounts = Array.isArray(accountProfile.resolvedAccounts)
        ? [...accountProfile.resolvedAccounts]
        : [];
      const normalizeUrl = (value) => {
        try {
          const parsed = new URL(String(value || ""));
          return `${parsed.origin}${parsed.pathname}`.replace(/\/$/, "");
        } catch {
          return String(value || "").trim().replace(/\/$/, "");
        }
      };
      const knownNumber = (value) => {
        if (value === null || value === undefined || value === "") return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const key = normalizeUrl(body.url);
      const index = resolvedAccounts.findIndex((item) => normalizeUrl(item.url) === key);
      const current = index >= 0 ? resolvedAccounts[index] : {};
      const snapshot = {
        ...current,
        platform: body.platform,
        url: body.url,
        name: body.name || current.name || accountProfile.accountName || "",
        bio: body.bio || current.bio || "",
        followers: knownNumber(body.followers),
        works: knownNumber(body.works),
        likedAndSaved: knownNumber(body.likedAndSaved),
        collectedAt: body.collectedAt || new Date().toISOString(),
        source: body.source || "public-profile",
      };
      if (index >= 0) resolvedAccounts[index] = snapshot;
      else resolvedAccounts.push(snapshot);
      const accountUrls = [
        ...new Set([...(accountProfile.accountUrls || []), body.url].filter(Boolean)),
      ];
      const nextConfig = radarConfigStore.write({
        ...config,
        accountProfile: {
          ...accountProfile,
          accountUrls,
          resolvedAccounts,
        },
      });
      return sendJson(response, 200, { config: nextConfig, snapshot });
    }

    if (request.method === "GET" && url.pathname === "/api/radar/collector/status") {
      return sendJson(response, 200, { state: readCollectorState() });
    }

    if (request.method === "GET" && url.pathname === "/api/radar/collector/providers") {
      return sendJson(response, 200, collectorProviderCatalog({ douyinConfigured: douyinSearch.configured }));
    }

    if (request.method === "POST" && url.pathname === "/api/radar/collector/douyin/search") {
      const body = await readJson(request);
      const config = radarConfigStore.read();
      if (!config.platforms?.douyin?.enabled) {
        throw new ModelError("请先在监控配置里启用抖音并保存。", 409);
      }
      if (!douyinSearch.configured) {
        throw new ModelError("抖音搜索待配置。需要开通官方视频垂搜，并在本机服务端配置应用凭证与设备 ID。", 424);
      }
      const plan = douyinSearchPlan(config);
      if (!plan.length) throw new ModelError("请先配置并保存至少一个抖音检索词。", 400);
      if (douyinScan) throw new ModelError("已有一轮抖音搜索正在进行。", 409);
      douyinScan = collectDouyinKeywords(plan, body?.analyze !== false);
      try {
        const results = await douyinScan;
        return sendJson(response, 200, { results, collectorState: readCollectorState() });
      } finally {
        douyinScan = undefined;
      }
    }

    if (request.method === "GET" && url.pathname === "/api/radar/accounts") {
      const config = radarConfigStore.read();
      const report = buildDailyReport(radarCandidateStore.read(), config, new Date());
      return sendJson(response, 200, {
        report: buildAccountReport(report.items, config, new Date()),
      });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/accounts/watch") {
      const body = await readJson(request);
      required(body.author || body.profileUrl, "账号");
      const config = radarConfigStore.read();
      const values = Array.isArray(config.watchAccounts) ? [...config.watchAccounts] : [];
      const candidates = [body.author, body.profileUrl].filter(Boolean);
      const matches = (value) =>
        candidates.some(
          (candidate) =>
            String(candidate).trim().toLowerCase() === String(value).trim().toLowerCase(),
        );
      const watchAccounts = body.watch === false
        ? values.filter((value) => !matches(value))
        : [...new Set([...values, body.profileUrl || body.author])];
      const nextConfig = radarConfigStore.write({ ...config, watchAccounts });
      const report = buildDailyReport(radarCandidateStore.read(), nextConfig, new Date());
      return sendJson(response, 200, {
        config: nextConfig,
        report: buildAccountReport(report.items, nextConfig, new Date()),
      });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/collector/failure") {
      const body = await readJson(request);
      required(body.platform, "平台");
      const state = recordCollectorRun({
        platform: body.platform,
        keyword: body.keyword,
        provider: body.provider || "browser",
        ok: false,
        authRequired: Boolean(body.authRequired),
        error: body.error,
        collectedAt: body.collectedAt || new Date().toISOString(),
      });
      return sendJson(response, 200, { state });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/collector/ingest") {
      const body = await readJson(request);
      required(body.platform, "平台");
      required(body.keyword, "关键词");
      if (!Array.isArray(body.items)) throw new ModelError("采集结果必须是数组。", 400);
      const counts = await ingestCollected(body);
      const report = buildDailyReport(radarCandidateStore.read(), radarConfigStore.read(), new Date());
      return sendJson(response, 200, { ...counts, collectorState: readCollectorState(), report });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/config") {
      const body = await readJson(request);
      required(body?.niche, "监测赛道");
      required(body?.targetCustomer, "目标客户");
      // Full form saves from a second tab must not undo newer scheduling preferences.
      if (url.searchParams.get("preserveSchedule") === "1") body.schedule = radarConfigStore.read().schedule;
      return sendJson(response, 200, { config: radarConfigStore.write(body) });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/rematch") {
      if (!model.config.configured) {
        throw new ModelError("模型尚未配置，无法执行AI重新匹配。", 503);
      }
      const body = await readJson(request);
      const originalConfig = radarConfigStore.read();
      let config = originalConfig;
      if (body.customerProfile) throw new ModelError("请从客户交付页打开独立客户空间，当前档案未更改。", 409);
      const candidates = radarCandidateStore.read();
      const batches = chunk(candidates, 30);
      const matchedAt = new Date().toISOString();
      const controller = new AbortController();
      const analysisPromise = scoreBatches(
        batches,
        (batch) => model.generateJson({
          signal: controller.signal,
          system: radarBatchScorePrompt,
          input: {
            profile: config,
            candidates: batch.map((item) => ({
              id: item.id,
              platform: item.platform,
              author: item.author,
              title: item.title,
              keyword: (item.tags || []).join("、"),
              mediaType: item.mediaType,
            })),
          },
          maxTokens: 4200,
          thinking: false,
        }),
        controller,
      );
      const keywordPromise = body.refreshKeywords === false
        ? Promise.resolve(null)
        : model.generateJson({
            signal: controller.signal,
            system: radarKeywordRefreshPrompt,
            input: { profile: config },
            maxTokens: 1500,
            thinking: false,
          });
      const [analyses, keywordPlan] = await Promise.all([analysisPromise, keywordPromise]).catch((error) => {
        controller.abort();
        throw error;
      });
      if (JSON.stringify(originalConfig) !== JSON.stringify(radarConfigStore.read())) {
        throw new ModelError("匹配期间档案已修改，已保留最新设置，请重新匹配。", 409);
      }
      const analysisItems = analyses.flatMap((result) => result.items || []);
      // Searches may write results while the model is scoring the original batch.
      const matched = applyCandidateAnalysis(radarCandidateStore.read(), analysisItems, matchedAt);
      if (keywordPlan) {
        const keywordsFor = (key, limit) => {
          const words = Array.isArray(keywordPlan[key])
            ? keywordPlan[key].filter((word) => typeof word === "string").map((word) => word.trim()).filter(Boolean)
            : [];
          return words.length ? [...new Set(words)].slice(0, limit) : config[key] || config.keywords || [];
        };
        const todayKeywords = keywordsFor("todayKeywords", 12);
        const recentKeywords = keywordsFor("recentKeywords", 16);
        config = {
          ...config,
          keywords: [...new Set([...todayKeywords, ...recentKeywords])],
          todayKeywords,
          recentKeywords,
          keywordPlanReason: keywordPlan.reason || "",
          lastRematchedAt: matchedAt,
        };
      }
      space.transaction(() => {
        if (keywordPlan) radarConfigStore.write(config);
        radarCandidateStore.write(matched.items);
      });
      const report = buildDailyReport(matched.items, config, new Date());
      return sendJson(response, 200, {
        config,
        report,
        rematched: matched.rematched,
        total: candidates.length,
        keywordPlan: keywordPlan || null,
      });
    }

    if (
      (request.method === "GET" || request.method === "POST") &&
      url.pathname === "/api/radar/report"
    ) {
      const now = new Date();
      const config = radarConfigStore.read();
      const report = buildDailyReport(radarCandidateStore.read(), config, now);
      const accountReport = url.searchParams.get("accounts") === "1"
        ? buildAccountReport(report.items, config, now) : undefined;
      return sendJson(response, 200, { report, accountReport });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/candidates") {
      const body = await readJson(request);
      const incoming = Array.isArray(body.items) ? body.items : [body];
      const valid = incoming.filter((item) => item && (item.title || item.url));
      if (!valid.length) throw new ModelError("至少录入标题或链接。", 400);
      const current = radarCandidateStore.read();
      const created = valid.map((item) => normalizeCandidate(item));
      if (created.length > CANDIDATE_LIMIT) throw new ModelError("单次录入超出线索池容量。", 400);
      const items = radarCandidateStore.write([...created, ...current]);
      const config = radarConfigStore.read();
      const report = buildDailyReport(items, config);
      return sendJson(response, 200, { items: created, report, accountReport: buildAccountReport(report.items, config) });
    }

    if (request.method === "POST" && url.pathname === "/api/radar/rewrite") {
      const body = await readJson(request);
      required(body?.candidate?.title, "候选内容");
      required(body?.profile?.offer, "你的产品");
      const result = await model.generateJson({
        system: radarRewritePrompt,
        input: body,
        maxTokens: 4200,
        thinking: false,
      });
      return sendJson(response, 200, { result });
    }

    if (request.method === "GET" && url.pathname === "/api/benchmarks") {
      return sendJson(response, 200, { items: benchmarkLibrary });
    }

    if (request.method === "GET" && url.pathname === "/api/projects") {
      return sendJson(response, 200, { items: store.list() });
    }

    if (request.method === "POST" && url.pathname === "/api/projects") {
      const body = await readJson(request);
      required(body?.profile?.offer, "产品或服务");
      return sendJson(response, 200, { project: store.save(body) });
    }

    if (request.method === "POST" && url.pathname === "/api/deliveries/generate") {
      if (!model.config.configured) {
        throw new ModelError("模型尚未配置，无法生成客户交付方案。", 503);
      }
      const body = await readJson(request);
      required(body?.project?.profile?.name, "客户或项目名称");
      required(body?.project?.profile?.offer, "产品或服务");
      required(body?.project?.profile?.customer, "目标客户");

      const config = radarConfigStore.read();
      // 单个客户先重评最近60条，足够支撑10条交付，同时控制生成时延与模型成本。
      const rawCandidates = radarCandidateStore.read().filter((item) => item.source !== "demo").slice(0, 60);
      const radarReport = buildDailyReport(rawCandidates, config, new Date());
      const clientProfile = {
        niche: body.project.profile.industry || body.project.profile.niche || "",
        targetCustomer: body.project.profile.customer,
        offer: body.project.profile.offer,
        contentFormat: body.project.profile.contentFormat || "",
        accountProfile: {
          strengths: body.project.profile.proof || "",
          conversionPath: body.project.profile.conversionPath || "",
        },
      };
      const projectAnalyses = rawCandidates.length
        ? await Promise.all(
            chunk(rawCandidates, 30).map((batch) =>
              model.generateJson({
                system: radarBatchScorePrompt,
                input: {
                  profile: clientProfile,
                  candidates: batch.map((item) => ({
                    id: item.id,
                    platform: item.platform,
                    author: item.author,
                    title: item.title,
                    keyword: (item.sourceTags || item.tags || []).join("、"),
                    mediaType: item.mediaType,
                  })),
                },
                maxTokens: 4200,
                thinking: false,
              }),
            ),
          )
        : [];
      const analysisById = new Map(
        projectAnalyses.flatMap((result) => result.items || []).map((item) => [item.id, item]),
      );
      const scoredCandidates = rawCandidates
        .map((candidate) => {
          const analysis = analysisById.get(candidate.id);
          if (!analysis) return null;
          const score = Math.round(
            Number(analysis.audienceFit || 0) * 0.35 +
              Number(analysis.offerFit || 0) * 0.35 +
              Number(analysis.formatFit || 0) * 0.15 +
              Number(analysis.feasibility || 0) * 0.15,
          );
          return {
            ...candidate,
            score,
            hook: analysis.hook || candidate.hook,
            tags: analysis.tags || candidate.tags || [],
            notes: analysis.reason || "",
            projectSignals: {
              audienceFit: Number(analysis.audienceFit || 0),
              offerFit: Number(analysis.offerFit || 0),
              formatFit: Number(analysis.formatFit || 0),
              feasibility: Number(analysis.feasibility || 0),
            },
          };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);
      const uniqueCandidates = scoredCandidates
        .filter(
          (item) =>
            item.score >= 58 &&
            item.projectSignals.audienceFit >= 45 &&
            item.projectSignals.offerFit >= 45,
        )
        .slice(0, 15);
      const platformLabels = {
        douyin: "抖音",
        xiaohongshu: "小红书",
        kuaishou: "快手",
        bilibili: "B站",
      };
      const accountGroups = new Map();
      for (const item of uniqueCandidates) {
        const key = `${item.platform}:${item.author}`;
        const current = accountGroups.get(key) || {
          id: key,
          name: item.author,
          platform: platformLabels[item.platform] || item.platform,
          url: item.profileUrl || "",
          followers: item.followers,
          works: item.works,
          bestScore: 0,
          recentPosts: [],
        };
        current.bestScore = Math.max(current.bestScore, item.score);
        current.recentPosts.push(item);
        accountGroups.set(key, current);
      }
      const matchedAccounts = [...accountGroups.values()]
        .sort((a, b) => b.bestScore - a.bestScore)
        .slice(0, 8);
      const publicMetrics = (metrics = {}) =>
        Object.fromEntries(
          Object.entries(metrics).filter(([, value]) => value !== null && value !== undefined),
        );
      const evidence = {
        radarProfile: clientProfile,
        candidates: uniqueCandidates.map((item) => ({
          id: item.id,
          platform: platformLabels[item.platform] || item.platform,
          author: item.author,
          title: item.title,
          url: item.url || "",
          publishedAt: item.publishedAt || "",
          followers: item.followers,
          metrics: publicMetrics(item.metrics),
          score: Number(item.score || 0),
          hook: item.hook || "",
          tags: item.tags || [],
          notes: item.notes || "",
          sourceLabel: item.sourceLabel || "",
        })),
        accounts: matchedAccounts.map((account) => ({
          id: account.id,
          name: account.name,
          platform: account.platform,
          url: account.url,
          followers: account.followers,
          works: account.works,
          bestScore: account.bestScore,
          recentPosts: (account.recentPosts || []).slice(0, 3).map((post) => ({
            title: post.title,
            url: post.url || "",
            score: post.score,
            metrics: publicMetrics(post.metrics),
          })),
        })),
        collectionStatus: radarReport.statusLabel,
        generatedAt: radarReport.generatedAt,
      };
      const generatedDelivery = await model.generateJson({
        system: deliveryPrompt,
        input: {
          client: body.project.profile,
          deliveryGoal: body.project.deliveryGoal || "",
          evidence,
        },
        maxTokens: 8500,
        thinking: false,
      });
      let safeContent = null;
      let violations = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        safeContent = await model.generateJson({
          system: deliverySafetyPrompt,
          input: {
            client: body.project.profile,
            sevenDayPlan: safeContent?.sevenDayPlan || generatedDelivery.sevenDayPlan || [],
            scriptBriefs: (generatedDelivery.scripts || []).map((item) => ({
              objective: item.objective,
              buyer: generatedDelivery.diagnosis?.targetBuyer || body.project.profile.customer,
            })),
            previousViolations: violations,
          },
          maxTokens: 7000,
          thinking: false,
        });
        violations = deliveryClaimViolations(safeContent);
        if (!violations.length) break;
      }
      if (violations.length) {
        throw new ModelError(
          `事实审稿未通过，未保存本次结果：${violations.slice(0, 3).join("；")}`,
          422,
        );
      }
      const auditedDelivery = {
        ...generatedDelivery,
        sevenDayPlan: safeContent.sevenDayPlan || generatedDelivery.sevenDayPlan,
        scripts: safeContent.scripts || generatedDelivery.scripts,
        safetyAudit: safeContent.auditSummary || [],
      };
      const delivery = {
        ...auditedDelivery,
        cover: {
          ...(auditedDelivery.cover || {}),
          clientName:
            auditedDelivery.cover?.clientName || body.project.profile.name,
        },
        benchmarkCreators: Array.isArray(auditedDelivery.benchmarkCreators)
          ? auditedDelivery.benchmarkCreators.slice(0, 5)
          : [],
        benchmarkContent: Array.isArray(auditedDelivery.benchmarkContent)
          ? auditedDelivery.benchmarkContent.slice(0, 10)
          : [],
        sevenDayPlan: Array.isArray(auditedDelivery.sevenDayPlan)
          ? auditedDelivery.sevenDayPlan.slice(0, 7)
          : [],
        scripts: Array.isArray(auditedDelivery.scripts)
          ? auditedDelivery.scripts.slice(0, 3)
          : [],
        scopeBoundary:
          Array.isArray(auditedDelivery.scopeBoundary) &&
          auditedDelivery.scopeBoundary.length
            ? auditedDelivery.scopeBoundary
            : [
                "不包含账号代运营与逐日陪跑",
                "不承诺播放、涨粉、咨询或成交结果",
                "不包含无限次修改",
                "不包含未经约定的软件定制开发",
              ],
      };
      const project = store.save({
        ...body.project,
        status: "已生成",
        delivery,
        deliveryGeneratedAt: new Date().toISOString(),
        evidenceSnapshot: {
          radarGeneratedAt: radarReport.generatedAt,
          scannedCandidates: rawCandidates.length,
          matchedCandidates: uniqueCandidates.length,
          matchedAccounts: matchedAccounts.length,
          candidateIds: uniqueCandidates.map((item) => item.id),
          accountIds: matchedAccounts.map((item) => item.id),
        },
      });
      return sendJson(response, 200, { project, delivery });
    }

    if (request.method === "POST" && url.pathname === "/api/search-plan") {
      const body = await readJson(request);
      required(body?.profile?.industry, "行业");
      required(body?.profile?.offer, "产品或服务");
      const result = await model.generateJson({
        system: searchPlanPrompt,
        input: body,
        maxTokens: 1800,
        thinking: false,
      });
      result.queries = (result.queries || []).map((item) => ({
        ...item,
        searchUrl: platformSearchUrl(item.platform, item.query),
      }));
      return sendJson(response, 200, { result });
    }

    if (request.method === "POST" && url.pathname === "/api/benchmark") {
      const body = await readJson(request);
      required(body?.profile?.offer, "产品或服务");
      required(body?.benchmark?.name || body?.benchmark?.url || body?.benchmark?.content, "对标资料");
      const result = await model.generateJson({
        system: benchmarkPrompt,
        input: body,
        maxTokens: 3500,
        thinking: false,
      });
      return sendJson(response, 200, { result });
    }

    if (request.method === "POST" && url.pathname === "/api/content") {
      const body = await readJson(request);
      required(body?.profile?.offer, "产品或服务");
      required(body?.profile?.customer, "目标客户");
      const result = await model.generateJson({
        system: contentPrompt,
        input: body,
        maxTokens: 6500,
        thinking: false,
      });
      return sendJson(response, 200, { result });
    }

    if (request.method === "POST" && url.pathname === "/api/review") {
      const body = await readJson(request);
      required(body?.metrics?.views, "播放量");
      const result = await model.generateJson({
        system: reviewPrompt,
        input: body,
        maxTokens: 2500,
        thinking: false,
      });
      return sendJson(response, 200, { result });
    }

    if (request.method === "POST" && url.pathname === "/api/video-diagnosis") {
      if (!model.config.configured) {
        throw new ModelError("模型尚未配置，无法进行视频诊断。", 503);
      }
      if ((request.headers["content-type"] || "").includes("multipart/form-data")) {
        const { fields, files } = parseMultipartBody(await readBuffer(request), request.headers["content-type"]);
        const upload = files.video;
        if (!upload?.buffer?.length) throw new ModelError("请先上传视频。", 400);
        let payload;
        try {
          payload = fields.payload ? JSON.parse(fields.payload) : {};
        } catch {
          throw new ModelError("视频诊断参数格式有误。", 400);
        }
        const input = sanitizeVideoDiagnosisInput(payload);
        required(input.purpose.final, "这条视频的目的");
        const evidence = await extractVideoEvidence(upload);
        try {
          const content = [
            {
              type: "text",
              text: JSON.stringify({
                task: evidence.audioBase64
                  ? "请先听完整音频并转写口播，再观察所有关键帧，结合用户目的诊断视频。"
                  : "视频没有音轨。根据关键帧和用户资料诊断画面，把无法判断的声音信息列入 unknowns。",
                creative: input.creative,
                purpose: input.purpose,
                profile: input.profile,
                video: {
                  name: upload.filename,
                  type: upload.mimeType,
                  ...evidence.meta,
                  frames: evidence.frames.map(({ index, time }) => ({ index, time })),
                },
                metrics: input.metrics,
                outputRequirement:
                  "输出必须遵循 system 里的JSON结构；unknowns只写音频/关键帧仍无法确定的信息。",
              }),
            },
          ];
          if (evidence.audioBase64) {
            content.push({
              type: "input_audio",
              input_audio: { data: evidence.audioBase64, format: "mp3" },
            });
          }
          for (const frame of evidence.frames) {
            content.push({ type: "text", text: `关键帧 ${frame.index}，时间 ${frame.time} 秒：` });
            content.push({
              type: "image_url",
              image_url: { url: `data:image/jpeg;base64,${frame.base64}` },
            });
          }
          const result = await model.generateMultimodalJson({
            system: videoDiagnosisPrompt,
            content,
            maxTokens: 6500,
            thinking: false,
          });
          return sendJson(response, 200, {
            result,
            evidence: {
              duration: evidence.meta.duration,
              width: evidence.meta.width,
              height: evidence.meta.height,
              frames: evidence.frames.map(({ index, time }) => ({ index, time })),
              audio: Boolean(evidence.audioBase64),
            },
          });
        } finally {
          evidence.cleanup();
        }
      }
      const body = await readJson(request);
      const input = sanitizeVideoDiagnosisInput(body);
      required(input.purpose.final, "这条视频的目的");
      required(input.profile.customer || input.profile.offer, "目标用户或产品服务");
      const hasContent =
        input.creative.title ||
        input.creative.hook ||
        input.creative.transcript ||
        input.creative.frameNotes;
      if (!hasContent) {
        throw new ModelError("为了避免串上下文，请至少填写标题、前3秒、转写或画面观察中的一项。当前版本不会把原视频内容上传给模型。", 400);
      }
      const result = await model.generateJson({
        system: videoDiagnosisPrompt,
        input,
        maxTokens: 6000,
        thinking: false,
      });
      return sendJson(response, 200, { result });
    }

    return sendJson(response, 404, { error: "接口不存在。" });
  }

  return { handleApi, tick: schedule.tick };
}

let schedulerRunning = false;
async function runSchedules() {
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    try { database.dailyBackup(localClock().day); }
    catch (error) { console.warn("工作台自动备份失败", error.message); }
    for (const { id } of database.list()) {
      try { await servicesFor(id).tick(); }
      catch (error) { console.warn("计划任务失败", error.message); }
    }
  } finally { schedulerRunning = false; }
}

function serveStatic(response, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolved = path.resolve(publicDir, relative);
  if (!resolved.startsWith(publicDir + path.sep) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    return false;
  }
  response.writeHead(200, {
    "Content-Type": mimeTypes[path.extname(resolved)] || "application/octet-stream",
    "Cache-Control": "no-cache",
  });
  pipeline(fs.createReadStream(resolved), response, () => {});
  return true;
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      const workspace = url.pathname === "/api/ops/chrome-capture"
        ? database.pairedSpace(request.headers["x-douyin-capture"])
        : url.searchParams.get("workspace") ?? "default";
      await servicesFor(workspace).handleApi(request, response, url);
      return;
    }
    if (!serveStatic(response, url.pathname)) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("页面不存在");
    }
  } catch (error) {
    const status =
      error instanceof ModelError ||
      error instanceof VolcVideoError ||
      error instanceof VolcSpeechError ||
      error instanceof DouyinTranscriptError
        ? error.status
        : 500;
    sendJson(response, status, {
      error: error instanceof Error ? error.message : "服务发生未知错误。",
    });
  }
});

servicesFor("default");
server.listen(port, "127.0.0.1", () => {
  console.log(`AI内容获客工作台已启动：http://127.0.0.1:${server.address().port}`);
  setInterval(runSchedules, 60000).unref();
  void runSchedules();
});
