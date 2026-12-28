import { createHash, createHmac, randomUUID } from "node:crypto";

const SPEECH_HOST = "openspeech.bytedance.com";
const SPEECH_RESOURCE_ID = "seed-icl-2.0";
const VOICE_CLONE_URL = `https://${SPEECH_HOST}/api/v3/tts/voice_clone`;
const GET_VOICE_URL = `https://${SPEECH_HOST}/api/v3/tts/get_voice`;
const TTS_URL = `https://${SPEECH_HOST}/api/v3/tts/unidirectional`;
const OPEN_API_HOST = "open.volcengineapi.com";

export class VolcSpeechError extends Error {
  constructor(message, status = 502, details = null) {
    super(message);
    this.status = status;
    this.details = details;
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

function looksLikeNewApiKey(value = "") {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(value).trim(),
  );
}

function looksLikeSpeakerId(value = "") {
  return /^(S_|ICL_)[A-Za-z0-9_-]+$/i.test(String(value).trim());
}

export function resolveSpeechConfig(env = {}) {
  const first = String(env.VOLC_SPEECH_API_KEY || "").trim();
  const second = String(env.VOLC_SPEECH_SPEAKER_ID || "").trim();
  const apiKey = looksLikeNewApiKey(first)
    ? first
    : looksLikeNewApiKey(second)
      ? second
      : first;
  const speakerId = looksLikeSpeakerId(second)
    ? second
    : looksLikeSpeakerId(first)
      ? first
      : String(env.VOLC_SPEECH_SLOT_ID || "").trim();
  return {
    apiKey,
    speakerId,
    resourceId: String(env.VOLC_SPEECH_RESOURCE_ID || SPEECH_RESOURCE_ID).trim(),
    accessKeyId: String(env.VOLC_ACCESS_KEY_ID || "").trim(),
    secretAccessKey: String(env.VOLC_SECRET_ACCESS_KEY || "").trim(),
    projectName: String(env.VOLC_SPEECH_PROJECT || "default").trim(),
    configured: Boolean(
      apiKey &&
        (speakerId || (env.VOLC_ACCESS_KEY_ID && env.VOLC_SECRET_ACCESS_KEY)),
    ),
  };
}

function speechHeaders(config) {
  return {
    "Content-Type": "application/json",
    "X-Api-Key": config.apiKey,
    "X-Api-Resource-Id": config.resourceId,
    "X-Api-Request-Id": randomUUID(),
  };
}

async function responseJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new VolcSpeechError(
      `豆包语音返回了无法解析的结果（HTTP ${response.status}）。`,
      502,
    );
  }
}

function throwSpeechResponse(response, data) {
  if (response.ok && !data?.code) return;
  const message = String(
    data?.message || data?.error || `豆包语音请求失败（HTTP ${response.status}）`,
  );
  const friendly =
    /Invalid X-Api-Key/i.test(message)
      ? "豆包语音 API Key 无效，请检查新版控制台的 API Key。"
      : /resource.*mismatch|resource ID is mismatched/i.test(message)
        ? "当前音色与声音复刻 2.0 服务不匹配，请在音色库选择 2.0 音色槽位。"
        : /not granted|access denied|permission/i.test(message)
          ? "当前账号尚未开通声音复刻 2.0 或音色服务权限。"
          : message;
  throw new VolcSpeechError(friendly, response.status >= 400 ? response.status : 502, {
    code: data?.code,
    logId: response.headers.get("x-tt-logid") || "",
  });
}

function openApiAuthorization(config, action, body, date = new Date()) {
  const region = "cn-north-1";
  const service = "speech_saas_prod";
  const version = "2023-11-07";
  const datetime = utcTimestamp(date);
  const shortDate = datetime.slice(0, 8);
  const scope = `${shortDate}/${region}/${service}/request`;
  const bodyText = JSON.stringify(body);
  const bodyHash = sha256(bodyText);
  const query = `Action=${encodeURIComponent(action)}&Version=${version}`;
  const signedHeaders = "host;x-content-sha256;x-date";
  const canonicalHeaders =
    `host:${OPEN_API_HOST}\n` +
    `x-content-sha256:${bodyHash}\n` +
    `x-date:${datetime}`;
  const canonicalRequest = [
    "POST",
    "/",
    query,
    `${canonicalHeaders}\n`,
    signedHeaders,
    bodyHash,
  ].join("\n");
  const stringToSign = [
    "HMAC-SHA256",
    datetime,
    scope,
    sha256(canonicalRequest),
  ].join("\n");
  const signature = hmac(
    signingKey(config.secretAccessKey, shortDate, region, service),
    stringToSign,
    "hex",
  );
  return {
    url: `https://${OPEN_API_HOST}/?${query}`,
    bodyText,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "X-Content-Sha256": bodyHash,
      "X-Date": datetime,
      Authorization:
        `HMAC-SHA256 Credential=${config.accessKeyId}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

export function parseConcatenatedJson(source = "") {
  const items = [];
  let start = -1;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (start < 0) {
      if (char === "{") {
        start = index;
        depth = 1;
      }
      continue;
    }
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          items.push(JSON.parse(source.slice(start, index + 1)));
        } catch {
          // Ignore a malformed frame; the final success/error frame is validated below.
        }
        start = -1;
      }
    }
  }
  return items;
}

export function createVolcSpeechClient(env) {
  const config = resolveSpeechConfig(env);
  let resolvedSpeakerId = config.speakerId;

  function requireConfigured() {
    if (!config.configured) {
      throw new VolcSpeechError(
        "豆包语音尚未完成新版 API Key 与音色槽位配置。",
        503,
      );
    }
  }

  async function listSpeakerSlots() {
    if (!config.accessKeyId || !config.secretAccessKey) return [];
    const body = {
      ProjectName: config.projectName,
      SpeakerIDs: [],
      PageNumber: 1,
      PageSize: 100,
    };
    const signed = openApiAuthorization(
      config,
      "BatchListMegaTTSTrainStatus",
      body,
    );
    const response = await fetch(signed.url, {
      method: "POST",
      headers: signed.headers,
      body: signed.bodyText,
    });
    const data = await responseJson(response);
    const metadataError = data?.ResponseMetadata?.Error;
    if (!response.ok || metadataError) {
      throw new VolcSpeechError(
        metadataError?.Message || "读取豆包语音音色槽位失败。",
        response.status >= 400 ? response.status : 502,
      );
    }
    return data?.Result?.Statuses || [];
  }

  async function resolveSpeakerId() {
    requireConfigured();
    if (resolvedSpeakerId) return resolvedSpeakerId;
    const slots = await listSpeakerSlots();
    const preferredStates = ["Success", "Active", "Unknown", "Training"];
    for (const state of preferredStates) {
      const match = slots.find(
        (slot) => slot?.SpeakerID && String(slot.State || "") === state,
      );
      if (match) {
        resolvedSpeakerId = String(match.SpeakerID);
        return resolvedSpeakerId;
      }
    }
    throw new VolcSpeechError(
      "默认项目中没有可用的声音复刻音色槽位，请先在音色库创建一个。",
      503,
    );
  }

  async function getVoiceStatus() {
    const speakerId = await resolveSpeakerId();
    const response = await fetch(GET_VOICE_URL, {
      method: "POST",
      headers: speechHeaders(config),
      body: JSON.stringify({ speaker_id: speakerId }),
    });
    const data = await responseJson(response);
    throwSpeechResponse(response, data);
    return {
      speakerId,
      status: Number(data.status ?? 0),
      message: String(data.message || ""),
      demoAudio:
        String(data.demo_audio || "") ||
        String(
          (data.speaker_status || []).find((item) => item?.demo_audio)?.demo_audio ||
            "",
        ),
      availableTrainingTimes: Number(data.available_training_times ?? 0),
      modelTypes: (data.speaker_status || [])
        .map((item) => Number(item?.model_type))
        .filter(Number.isFinite),
    };
  }

  async function cloneVoice({ buffer, format = "wav", demoText = "" }) {
    requireConfigured();
    if (!buffer?.length) {
      throw new VolcSpeechError("缺少现场录音。", 400);
    }
    if (buffer.length > 10 * 1024 * 1024) {
      throw new VolcSpeechError("声音样本不能超过 10MB。", 413);
    }
    const speakerId = await resolveSpeakerId();
    const response = await fetch(VOICE_CLONE_URL, {
      method: "POST",
      headers: speechHeaders(config),
      body: JSON.stringify({
        speaker_id: speakerId,
        audio: {
          data: buffer.toString("base64"),
          format,
        },
        language: 0,
        extra_params: {
          demo_text: String(demoText || "").trim().slice(0, 300),
          enable_audio_denoise: false,
        },
      }),
    });
    const data = await responseJson(response);
    throwSpeechResponse(response, data);
    if ([2, 4].includes(Number(data.status))) {
      return getVoiceStatus();
    }
    for (let attempt = 0; attempt < 60; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const status = await getVoiceStatus();
      if ([2, 4].includes(status.status)) return status;
      if (status.status === 3) {
        throw new VolcSpeechError(
          status.message || "音色训练失败，请换一段更清晰的录音重试。",
          422,
        );
      }
    }
    throw new VolcSpeechError("音色仍在训练，请稍后重试。", 504);
  }

  async function synthesize({ text, rate = 1 }) {
    requireConfigured();
    const cleanText = String(text || "").trim();
    if (!cleanText) throw new VolcSpeechError("缺少要生成的口播文案。", 400);
    if (Buffer.byteLength(cleanText, "utf8") > 12_000) {
      throw new VolcSpeechError("本次口播文案过长，请拆分后生成。", 400);
    }
    const speakerId = await resolveSpeakerId();
    const response = await fetch(TTS_URL, {
      method: "POST",
      headers: {
        ...speechHeaders(config),
        "X-Control-Require-Usage-Tokens-Return": "*",
      },
      body: JSON.stringify({
        user: { uid: "ai-video-studio" },
        req_params: {
          text: cleanText,
          speaker: speakerId,
          model: "seed-tts-2.0-standard",
          audio_params: {
            format: "mp3",
            sample_rate: 24000,
            speech_rate: Math.max(-50, Math.min(100, Math.round((Number(rate) - 1) * 100))),
            enable_subtitle: true,
          },
          additions: JSON.stringify({
            disable_markdown_filter: false,
            explicit_language: "zh-cn",
          }),
        },
      }),
    });
    const raw = await response.text();
    if (!response.ok) {
      let data = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = { message: raw.slice(0, 500) };
      }
      throwSpeechResponse(response, data);
    }
    const frames = parseConcatenatedJson(raw);
    const failed = frames.find(
      (frame) =>
        frame?.code &&
        Number(frame.code) !== 20000000 &&
        !frame?.data,
    );
    if (failed) throwSpeechResponse(response, failed);
    const chunks = frames
      .filter((frame) => typeof frame?.data === "string" && frame.data)
      .map((frame) => Buffer.from(frame.data, "base64"));
    const audio = Buffer.concat(chunks);
    if (!audio.length) {
      throw new VolcSpeechError(
        frames.at(-1)?.message || "豆包语音没有返回音频，请检查音色训练状态。",
        502,
      );
    }
    return {
      buffer: audio,
      contentType: "audio/mpeg",
      filename: "doubao-cloned-voice.mp3",
      speakerId,
    };
  }

  return {
    config: {
      configured: config.configured,
      resourceId: config.resourceId,
      speakerMode: config.speakerId ? "explicit" : "auto",
    },
    resolveSpeakerId,
    getVoiceStatus,
    cloneVoice,
    synthesize,
  };
}
