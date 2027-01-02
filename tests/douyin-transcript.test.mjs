import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

// Fake the file checks too. All subprocess calls below are supplied by the test.
const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "transcript-"));
test.after(() => fs.rm(fixture, {recursive:true, force:true}));
const env = { FFMPEG_BIN: path.join(fixture,"ffmpeg"), WHISPER_BIN: path.join(fixture,"whisper"),
  WHISPER_MODEL: path.join(fixture,"model.bin"), DOUYIN_DTK_PYTHON: path.join(fixture,"python"),
  DOUYIN_DTK_REPO: fixture };
for (const f of Object.values(env)) if (f !== fixture) await fs.writeFile(f, "");

import {
  cleanTranscript,
  extractDouyinVideoId,
  extractPublicUrl,
  extractVideoItem,
  isAllowedDouyinUrl,
  parseRouterData,
  parseDtkBridgeOutput,
  createDouyinTranscriptService,
  DouyinTranscriptError,
} from "../lib/douyin-transcript.mjs";

test("extractPublicUrl accepts full Douyin share text", () => {
  const value =
    "3.28 复制打开抖音，看看【测试账号】作品 https://v.douyin.com/AbCdEf/  好内容！";
  assert.equal(extractPublicUrl(value), "https://v.douyin.com/AbCdEf/");
  assert.equal(
    extractPublicUrl("[https://v.douyin.com/AbCdEf/](https://v.douyin.com/AbCdEf/)"),
    "https://v.douyin.com/AbCdEf/",
  );
});

test("Douyin URL allowlist rejects unrelated hosts", () => {
  assert.equal(isAllowedDouyinUrl("https://www.douyin.com/video/123"), true);
  assert.equal(isAllowedDouyinUrl("https://v.douyin.com/abc"), true);
  assert.equal(isAllowedDouyinUrl("https://douyin.com.evil.example/video/123"), false);
  assert.equal(isAllowedDouyinUrl("file:///tmp/video.mp4"), false);
});

test("extractDouyinVideoId handles normal, share, and modal URLs", () => {
  assert.equal(
    extractDouyinVideoId("https://www.douyin.com/video/7665562512007367999"),
    "7665562512007367999",
  );
  assert.equal(
    extractDouyinVideoId("https://www.iesdouyin.com/share/video/7665562512007367999/"),
    "7665562512007367999",
  );
  assert.equal(
    extractDouyinVideoId("https://www.douyin.com/?modal_id=7665562512007367999"),
    "7665562512007367999",
  );
});

test("parseRouterData and extractVideoItem read public SSR payload", () => {
  const item = {
    aweme_id: "7665562512007367999",
    desc: "测试标题",
    video: { play_addr: { url_list: ["https://example.invalid/video.mp4"] } },
  };
  const html = `<html><script>window._ROUTER_DATA = ${JSON.stringify({
    loaderData: {
      "video_(id)/page": {
        videoInfoRes: { item_list: [item] },
      },
    },
  })}</script></html>`;
  const routerData = parseRouterData(html);
  assert.deepEqual(extractVideoItem(routerData, item.aweme_id), item);
});

test("cleanTranscript removes music-only lines and keeps paragraphs", () => {
  assert.equal(
    cleanTranscript("第一段口播\n[音乐]\n\n 第二段口播  "),
    "第一段口播\n\n第二段口播",
  );
});

test("parseDtkBridgeOutput ignores logs and reads the marked result", () => {
  const result = parseDtkBridgeOutput(
    `transport started\n__DTK_RESULT__${JSON.stringify({
      videoId: "7645719149989137716",
      title: "学AI的第一性原理",
      playUrls: ["https://example.invalid/video.mp4"],
    })}\n`,
  );
  assert.equal(result.videoId, "7645719149989137716");
  assert.equal(result.playUrls.length, 1);
});

test("short Douyin share text resolves only the first redirect before calling the bridge", async () => {
  const calls = [];
  let bridgeAttempts = 0;
  const service = createDouyinTranscriptService({
    rootDir: process.cwd(), env, officialCliBin: path.join(fixture, "absent-cli"),
    runCommand: async (binary, args) => {
      calls.push({ binary, args });
      if (args.includes("--write-out")) {
        assert.equal(args.includes("--location"), false);
        return {
          stdout: "https://www.iesdouyin.com/share/video/7668253772472257833/?region=CN",
          stderr: "",
        };
      }
      if (binary.includes("python")) {
        bridgeAttempts += 1;
        if (bridgeAttempts === 1) {
          throw Object.assign(new Error("connection failed"), { stderr: "ConnectionError" });
        }
        return {
          stdout: `__DTK_RESULT__${JSON.stringify({
            videoId: "7668253772472257833",
            title: "测试长视频",
            durationMs: 1079034,
            playUrls: ["https://example.invalid/video.mp4"],
          })}\n`,
          stderr: "",
        };
      }
      if (binary.includes("curl")) {
        await fs.writeFile(args[args.indexOf("--output") + 1], "mock video");
      } else if (binary.includes("ffmpeg")) {
        await fs.writeFile(args.at(-1).replace("%03d", "000"), "mock audio");
      } else if (binary.includes("whisper")) {
        await fs.writeFile(`${args[args.indexOf("-of") + 1]}.txt`, "完整文案");
      }
      return { stdout: "", stderr: "" };
    },
  });
  const source = await service.transcribe(
    "4.82 复制打开抖音 https://v.douyin.com/a4bsvFE4TT8/ 观看视频",
  );
  assert.equal(source.text, "完整文案");
  assert.equal(source.duration, 1079);
  assert.equal(bridgeAttempts, 2);
  assert.equal(calls.find(({ binary }) => binary.includes("python")).args[1],
    "https://www.iesdouyin.com/share/video/7668253772472257833/");
});

test("short-link resolution falls back to GET when HEAD fails", async () => {
  const calls = [];
  const service = createDouyinTranscriptService({
    rootDir: process.cwd(), env, officialCliBin: path.join(fixture, "absent-cli"),
    runCommand: async (binary, args) => {
      calls.push({ binary, args });
      if (args.includes("--head")) throw new Error("HEAD unavailable");
      if (args.includes("--write-out")) {
        return { stdout: "https://evil.example/video/7668253772472257833", stderr: "" };
      }
      throw new Error("unexpected bridge call");
    },
  });
  await assert.rejects(
    service.transcribe("https://v.douyin.com/a4bsvFE4TT8/"),
    (error) => error instanceof DouyinTranscriptError && error.status === 400,
  );
  assert.equal(calls.some(({ args }) => args.includes("--range")), true);
  assert.equal(calls.some(({ binary }) => binary.includes("python")), false);
});

test("25-minute source is transcribed in ordered chunks without truncation", async () => {
  const calls = [];
  const service = createDouyinTranscriptService({
    rootDir: process.cwd(), env, officialCliBin: path.join(fixture, "absent-cli"),
    resolveItem: async () => ({
      videoId: "7645719149989137716",
      title: "长视频",
      author: "测试作者",
      durationMs: 25 * 60 * 1000,
      playUrls: ["https://example.invalid/video.mp4"],
    }),
    runCommand: async (binary, args) => {
      calls.push({ binary, args });
      if (binary.includes("curl")) {
        await fs.writeFile(args[args.indexOf("--output") + 1], "mock video");
      } else if (binary.includes("ffmpeg")) {
        const pattern = args.at(-1);
        await fs.writeFile(pattern.replace("%03d", "000"), "mock audio 1");
        await fs.writeFile(pattern.replace("%03d", "001"), "mock audio 2");
      } else if (binary.includes("whisper")) {
        const prefix = args[args.indexOf("-of") + 1];
        await fs.writeFile(`${prefix}.txt`, prefix.endsWith("000") ? "前半段" : "后半段");
      }
      return { stdout: "", stderr: "" };
    },
  });
  const source = await service.transcribe("https://example.invalid/share");
  assert.equal(source.duration, 1500);
  assert.equal(source.text, "前半段\n\n后半段");
  assert.equal(calls.filter(({ binary }) => binary.includes("whisper")).length, 2);
  assert.equal(calls.find(({ binary }) => binary.includes("ffmpeg")).args.includes("-segment_time"), true);
});

test("videos over 30 minutes are rejected before download", async () => {
  let downloaded = false;
  const service = createDouyinTranscriptService({
    rootDir: process.cwd(), env, officialCliBin: path.join(fixture, "absent-cli"),
    resolveItem: async () => ({ durationMs: 30 * 60 * 1000 + 1 }),
    runCommand: async () => {
      downloaded = true;
      return { stdout: "", stderr: "" };
    },
  });
  await assert.rejects(
    service.transcribe("https://example.invalid/share"),
    (error) => error instanceof DouyinTranscriptError && error.status === 413,
  );
  assert.equal(downloaded, false);
});
