import fs from "node:fs";
import path from "node:path";

export function parseEnv(source = "") {
  const values = {};
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

export function loadRuntimeEnv(rootDir) {
  const filename = path.join(rootDir, ".env.local");
  const local = fs.existsSync(filename) ? parseEnv(fs.readFileSync(filename, "utf8")) : {};
  return { ...local, ...process.env };
}
