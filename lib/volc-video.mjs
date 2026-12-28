import path from "node:path";
import { createHash, createHmac, randomUUID } from "node:crypto";

const VISUAL_HOST = "visual.volcengineapi.com";
const VISUAL_VERSION = "2024-06-06";
const LIP_SYNC_KEY = "realman_change_lips";
const TOS_ALGORITHM = "TOS4-HMAC-SHA256";
const VISUAL_ALGORITHM = "HMAC-SHA256";
const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

export class VolcVideoError extends Error {
  constructor(message, status = 502, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function safeObjectName(filename = "media.bin") {
  const ext = path.extname(filename).toLowerCase().replace(/[^a-z0-9.]/g, "").slice(0, 10);
  const stem = path.basename(filename, path.extname(filename))
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `${stem || "media"}${ext || ".bin"}`;
}

function parseJson(value) {
  if (!value || typeof value !== "string") return value || null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hmac(key, value, encoding) {
  return createHmac("sha256", key).update(value).digest(encoding);
}

function utcTimestamp(date = new Date()) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "");
}

function signingKey(secretKey, shortDate, region, service) {
  const dateKey = hmac(secretKey, shortDate);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, service);
  return hmac(serviceKey, "request");
}

function encodedPath(key) {
  return `/${String(key).split("/").map(encodeURIComponent).join("/")}`;
}

function canonicalQuery(params) {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(params[key])}`)
    .join("&");
}

function tosAuthorization({
  accessKeyId,
  secretKey,
  region,
  method,
  host,
  pathname,
  query = {},
  date = new Date(),
}) {
  const datetime = utcTimestamp(date);
  const shortDate = datetime.slice(0, 8);
  const scope = `${shortDate}/${region}/tos/request`;
  const signedHeaders = "host;x-tos-content-sha256;x-tos-date";
  const headers = {
    host,
    "x-tos-content-sha256": UNSIGNED_PAYLOAD,
    "x-tos-date": datetime,
  };
  const canonicalHeaders = Object.entries(headers)
    .map(([key, value]) => `${key}:${String(value).trim()}`)
    .join("\n");
  const canonicalRequest = [
    method,
    pathname,
    canonicalQuery(query),
    `${canonicalHeaders}\n`,
    signedHeaders,
    UNSIGNED_PAYLOAD,
  ].join("\n");
  const stringToSign = [
    TOS_ALGORITHM,
    datetime,
    scope,
    sha256(canonicalRequest),
  ].join("\n");
  const signature = hmac(
    signingKey(secretKey, shortDate, region, "tos"),
    stringToSign,
    "hex",
  );
  return {
    headers: {
      "x-tos-content-sha256": UNSIGNED_PAYLOAD,
      "x-tos-date": datetime,
      Authorization:
        `${TOS_ALGORITHM} Credential=${accessKeyId}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

function tosPresignedUrl({
  accessKeyId,
  secretKey,
  bucket,
  region,
  key,
  expires = 6 * 60 * 60,
  date = new Date(),
}) {
  const host = `${bucket}.tos-${region}.volces.com`;
  const pathname = encodedPath(key);
  const datetime = utcTimestamp(date);
  const shortDate = datetime.slice(0, 8);
  const scope = `${shortDate}/${region}/tos/request`;
  const query = {
    "X-Tos-Algorithm": TOS_ALGORITHM,
    "X-Tos-Content-Sha256": UNSIGNED_PAYLOAD,
    "X-Tos-Credential": `${accessKeyId}/${scope}`,
    "X-Tos-Date": datetime,
    "X-Tos-Expires": String(expires),
    "X-Tos-SignedHeaders": "host",
  };
  const canonicalRequest = [
    "GET",
    pathname,
    canonicalQuery(query),
    `host:${host}\n`,
    "host",
    UNSIGNED_PAYLOAD,
  ].join("\n");
  const stringToSign = [
    TOS_ALGORITHM,
    datetime,
    scope,
    sha256(canonicalRequest),
  ].join("\n");
  query["X-Tos-Signature"] = hmac(
    signingKey(secretKey, shortDate, region, "tos"),
    stringToSign,
    "hex",
  );
  return `https://${host}${pathname}?${canonicalQuery(query)}`;
}

function visualAuthorization({
  accessKeyId,
  secretKey,
  region,
  action,
  body,
  date = new Date(),
}) {
  const datetime = utcTimestamp(date);
  const shortDate = datetime.slice(0, 8);
  const scope = `${shortDate}/${region}/cv/request`;
  const bodyText = JSON.stringify(body);
  const bodyHash = sha256(bodyText);
  const query = { Action: action, Version: VISUAL_VERSION };
  const signedHeaders = "host;x-content-sha256;x-date";
  const canonicalHeaders =
    `host:${VISUAL_HOST}\n` +
    `x-content-sha256:${bodyHash}\n` +
    `x-date:${datetime}`;
  const canonicalRequest = [
    "POST",
    "/",
    canonicalQuery(query),
    `${canonicalHeaders}\n`,
    signedHeaders,
    bodyHash,
  ].join("\n");
  const stringToSign = [
    VISUAL_ALGORITHM,
    datetime,
    scope,
    sha256(canonicalRequest),
  ].join("\n");
  const signature = hmac(
    signingKey(secretKey, shortDate, region, "cv"),
    stringToSign,
    "hex",
  );
  return {
    bodyText,
    query,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "X-Content-Sha256": bodyHash,
      "X-Date": datetime,
      Authorization:
        `${VISUAL_ALGORITHM} Credential=${accessKeyId}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export function normalizeVisualResponse(response) {
  const payload = response?.Result || response || {};
  const data = payload.data || {};
  const detail = parseJson(data.resp_data) || {};
  const code = Number(payload.code ?? payload.status ?? 0);
  const metadataError = response?.ResponseMetadata?.Error;
  const progress = Number(detail.progress ?? data.progress ?? (data.status === "done" ? 100 : 0));
  return {
    ok: !metadataError && code === 10000,
    code,
    message: metadataError?.Message || payload.message || detail.msg || "",
    taskId: data.task_id || detail.task_id || "",
    progress: Number.isFinite(progress) ? progress : 0,
    status: data.status || detail.status || (progress >= 100 ? "done" : "processing"),
    resultUrl: detail.url || detail.video_url || data.url || data.video_url || "",
    detail,
  };
}

export function createVolcVideoClient(env) {
  const accessKeyId = env.VOLC_ACCESS_KEY_ID;
  const secretKey = env.VOLC_SECRET_ACCESS_KEY;
  const bucket = env.VOLC_TOS_BUCKET;
  const region = env.VOLC_TOS_REGION || "cn-beijing";
  const configured = Boolean(accessKeyId && secretKey && bucket && region);

  function requireConfigured() {
    if (!configured) {
      throw new VolcVideoError("视频改口型尚未完成AK/SK与TOS配置。", 503);
    }
  }

  async function uploadMedia(file, kind) {
    requireConfigured();
    if (!file?.buffer?.length) throw new VolcVideoError(`缺少${kind === "video" ? "视频" : "音频"}文件。`, 400);
    const date = new Date().toISOString().slice(0, 10);
    const key = `lip-sync/${date}/${randomUUID()}/${kind}-${safeObjectName(file.filename)}`;
    const host = `${bucket}.tos-${region}.volces.com`;
    const pathname = encodedPath(key);
    const signature = tosAuthorization({
      accessKeyId,
      secretKey,
      region,
      method: "PUT",
      host,
      pathname,
    });
    try {
      const response = await fetch(`https://${host}${pathname}`, {
        method: "PUT",
        headers: {
          ...signature.headers,
          "Content-Type": file.mimeType || "application/octet-stream",
          "Content-Length": String(file.buffer.length),
        },
        body: file.buffer,
      });
      if (!response.ok) {
        const reason = (await response.text()).slice(0, 500);
        throw Object.assign(new Error("TOS upload failed"), {
          statusCode: response.status,
          code: reason.match(/<Code>([^<]+)<\/Code>/)?.[1],
        });
      }
      return {
        key,
        url: tosPresignedUrl({
          accessKeyId,
          secretKey,
          bucket,
          region,
          key,
          expires: 6 * 60 * 60,
        }),
      };
    } catch (error) {
      throw new VolcVideoError(`上传${kind === "video" ? "视频" : "音频"}到私有存储失败。`, 502, {
        code: error?.code,
        statusCode: error?.statusCode,
      });
    }
  }

  async function callVisual(action, body) {
    requireConfigured();
    const signed = visualAuthorization({
      accessKeyId,
      secretKey,
      region,
      action,
      body,
    });
    const response = await fetch(
      `https://${VISUAL_HOST}/?${canonicalQuery(signed.query)}`,
      {
        method: "POST",
        headers: signed.headers,
        body: signed.bodyText,
        signal: AbortSignal.timeout(30_000),
      },
    );
    const responseBody = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new VolcVideoError(
        responseBody?.ResponseMetadata?.Error?.Message ||
          responseBody?.message ||
          `火山引擎视频服务返回 ${response.status}。`,
        502,
      );
    }
    const normalized = normalizeVisualResponse(responseBody);
    if (!normalized.ok) {
      throw new VolcVideoError(normalized.message || "火山引擎视频服务调用失败。", 502, {
        code: normalized.code,
      });
    }
    return normalized;
  }

  async function submitLipSync({ video, audio, alignAudio = true, reverseLoop = false }) {
    const [uploadedVideo, uploadedAudio] = await Promise.all([
      uploadMedia(video, "video"),
      uploadMedia(audio, "audio"),
    ]);
    const result = await callVisual("RealmanChangeLipsSubmitTask", {
      req_key: LIP_SYNC_KEY,
      url: uploadedVideo.url,
      pure_audio_url: uploadedAudio.url,
      align_audio: Boolean(alignAudio),
      align_audio_reverse: Boolean(reverseLoop),
      separate_vocal: false,
      open_sr: false,
    });
    if (!result.taskId) {
      throw new VolcVideoError("视频任务已提交，但没有返回任务ID。", 502);
    }
    return {
      taskId: result.taskId,
      sourceKeys: [uploadedVideo.key, uploadedAudio.key],
    };
  }

  async function getLipSyncResult(taskId) {
    if (!taskId) throw new VolcVideoError("缺少视频任务ID。", 400);
    return callVisual("RealmanChangeLipsGetResult", {
      req_key: LIP_SYNC_KEY,
      task_id: taskId,
    });
  }

  async function verifyStorage() {
    requireConfigured();
    const host = `${bucket}.tos-${region}.volces.com`;
    const signature = tosAuthorization({
      accessKeyId,
      secretKey,
      region,
      method: "HEAD",
      host,
      pathname: "/",
    });
    const response = await fetch(`https://${host}/`, {
      method: "HEAD",
      headers: signature.headers,
      signal: AbortSignal.timeout(15_000),
    });
    return { ready: response.ok, bucket, region, statusCode: response.status };
  }

  return {
    config: { configured, bucket, region },
    verifyStorage,
    submitLipSync,
    getLipSyncResult,
  };
}
