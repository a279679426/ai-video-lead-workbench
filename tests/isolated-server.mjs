import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export async function isolatedServer(t, env = {}, seed = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workbench-http-"));
  const source = fileURLToPath(new URL("../", import.meta.url));
  for (const name of ["public", "lib", "browser-extension", "package.json", "server.mjs", "data/benchmark-library.json"]) {
    fs.cpSync(path.join(source, name), path.join(dir, name), { recursive: true });
  }
  for (const [key, value] of Object.entries(seed)) {
    fs.writeFileSync(path.join(dir, "data", key + ".json"), JSON.stringify(value));
  }
  const child = spawn(process.execPath, ["server.mjs"], {
    cwd: dir, env: { HOME: dir, PORT: "0", ...env }, stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) {
      child.kill();
      await once(child, "exit");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for await (const line of createInterface({ input: child.stdout })) {
    const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (base) return { dir, base, post: (url, data) => fetch(base + url, {
      method: "POST", body: JSON.stringify(data), headers: { "Content-Type": "application/json" },
    }) };
  }
  throw new Error("工作台启动失败");
}
