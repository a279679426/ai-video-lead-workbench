import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import { once } from "node:events";
import { isolatedServer } from "./isolated-server.mjs";

test("video diagnosis handles short silent and voiced clips, retaining user notes", async (t) => {
  let received;
  const mock = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = JSON.parse(Buffer.concat(chunks).toString()).messages[1].content;
    res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
  });
  mock.listen(0, "127.0.0.1");
  await once(mock, "listening");
  t.after(() => mock.close());
  const { base } = await isolatedServer(t, {
    PATH: process.env.PATH, MODEL_API_KEY: "test", MODEL_BASE_URL: "http://127.0.0.1:" + mock.address().port,
  });
  for (const audio of [false, true]) {
    const clip = execFileSync("ffmpeg", [
      "-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=96x96:d=0.3",
      ...(audio ? ["-f", "lavfi", "-i", "sine=frequency=220:duration=0.3"] : []),
      "-c:v", "mpeg4", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1",
    ]);
    const form = new FormData();
    form.append("video", new Blob([clip], { type: "video/mp4" }), "clip.mp4");
    form.append("payload", JSON.stringify({ purpose: { final: "检查" }, creative: { frameNotes: "蓝色" } }));
    const res = await fetch(base + "/api/video-diagnosis", { method: "POST", body: form });
    const body = await res.json();
    assert.equal(res.status, 200, body.error);
    assert.equal(body.evidence.audio, audio);
    assert.equal(body.evidence.frames.length, 1);
    assert.equal(received.some(item => item.type === "input_audio"), audio);
    assert.equal(JSON.parse(received[0].text).creative.frameNotes, "蓝色");
  }
});
