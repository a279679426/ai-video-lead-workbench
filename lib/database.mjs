import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { CANDIDATE_LIMIT } from "./collector.mjs";
import { ModelError } from "./model.mjs";

const seed = {
  "radar-config": { platforms: { douyin: { enabled: true } } },
  "radar-candidates": [], projects: [],
  "collector-state": { platforms: {}, runs: [] },
  "douyin-operations": {},
};
export const limits = { candidates: CANDIDATE_LIMIT, comments: 500, reports: 30, runs: 100, fans: 180 };
const encode = JSON.stringify;
const decode = JSON.parse;

function validate(key, value) {
  const object = item => item && typeof item === "object" && !Array.isArray(item);
  const list = items => Array.isArray(items) && items.every(object);
  let valid = Array.isArray(seed[key]) ? list(value) : object(value);
  if (valid && key === "collector-state") valid = list(value.runs) && object(value.platforms);
  if (valid && key === "douyin-operations") {
    valid = ["works", "comments", "ideas", "monitoring", "avatar"].every(k => !(k in value) || object(value[k]))
      && ["reports", "accountSnapshots"].every(k => !(k in value) || list(value[k]))
      && Object.values(value.comments || {}).every(list)
      && (!("snippets" in value) || Array.isArray(value.snippets));
  }
  if (!valid) throw new Error(key + " 数据结构异常，已停止写入。");
}

export function openWorkbench(rootDir) {
  const data = path.join(rootDir, "data");
  fs.mkdirSync(data, { recursive: true });
  const file = path.join(data, "workbench.sqlite");
  fs.closeSync(fs.openSync(file, "a", 0o600));
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS spaces(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, origin TEXT UNIQUE, created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS documents(
      space TEXT REFERENCES spaces(id), kind TEXT, body TEXT NOT NULL CHECK(json_valid(body)),
      PRIMARY KEY(space,kind)
    );
    CREATE TABLE IF NOT EXISTS archive(
      id INTEGER PRIMARY KEY, space TEXT REFERENCES spaces(id), kind TEXT NOT NULL,
      saved TEXT NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
    );
    CREATE INDEX IF NOT EXISTS by_space_kind ON archive(space,kind,id DESC);
    CREATE INDEX IF NOT EXISTS by_space_date ON archive(space,id DESC);
    CREATE TABLE IF NOT EXISTS usage(
      id INTEGER PRIMARY KEY, space TEXT REFERENCES spaces(id), day TEXT, model TEXT,
      status TEXT, input INTEGER, output INTEGER, price REAL
    );
    CREATE INDEX IF NOT EXISTS usage_days ON usage(space,day);
    CREATE TABLE IF NOT EXISTS jobs(
      space TEXT REFERENCES spaces(id), kind TEXT, day TEXT, status TEXT, message TEXT, updated TEXT,
      PRIMARY KEY(space,kind,day)
    );
  `);
  function transaction(fn) {
    if (db.isTransaction) return fn();
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  const select = db.prepare("SELECT body FROM documents WHERE space=? AND kind=?");
  const put = db.prepare("INSERT INTO documents VALUES(?,?,?) ON CONFLICT(space,kind) DO UPDATE SET body=excluded.body");
  const add = db.prepare("INSERT INTO archive(space,kind,saved,body) VALUES(?,?,?,?)");
  const list = () => db.prepare("SELECT id,name FROM spaces ORDER BY rowid").all();
  function scope(id) {
    const space = db.prepare("SELECT id,name FROM spaces WHERE id=?").get(id);
    if (!space) throw new ModelError("未找到工作空间，请从工作台首页重新选择。", 404);
    function archive(kind, value) {
      return add.run(id, kind, new Date().toISOString(), encode(value)).lastInsertRowid;
    }
    function store(kind, fallback) {
      function read() {
        const row = select.get(id, kind);
        if (row) return decode(row.body);
        if (fallback !== undefined) return structuredClone(fallback);
        throw new Error("缺少数据：" + kind);
      }
      function write(value) {
        validate(kind, value);
        return transaction(() => {
          const row = structuredClone(value);
          function trim(items, type) {
            for (const entry of items?.splice(limits[type]) || []) archive(type, entry);
          }
          if (kind === "radar-candidates") trim(row, "candidates");
          if (kind === "collector-state") trim(row.runs, "runs");
          if (kind === "douyin-operations") {
            trim(row.reports, "reports");
            trim(row.accountSnapshots, "fans");
            for (const comments of Object.values(row.comments || {})) trim(comments, "comments");
          }
          put.run(id, kind, encode(row));
          return row;
        });
      }
      return { read, write };
    }
    function history({ kind = "", query = "", before = 0 } = {}) {
      const filters = ["space=?"];
      const params = [id];
      if (kind) { filters.push("kind=?"); params.push(kind); }
      if (query) { filters.push("instr(lower(body),lower(?))>0"); params.push(query); }
      const where = filters.join(" AND ");
      const total = db.prepare("SELECT count(*) AS n FROM archive WHERE " + where).get(...params).n;
      if (Number(before) > 0) { filters.push("id<?"); params.push(Number(before)); }
      const rows = db.prepare("SELECT id,kind,saved,body FROM archive WHERE " + filters.join(" AND ") +
        " ORDER BY id DESC LIMIT 26").all(...params);
      return { total, more: rows.length > 25, items: rows.slice(0, 25).map(r => ({ ...r, body: decode(r.body) })) };
    }
    function restore(key) {
      return transaction(() => {
        const row = db.prepare("SELECT body FROM archive WHERE space=? AND id=? AND kind='candidates'").get(id, key);
        if (!row) throw new ModelError("未找到这条归档线索。", 404);
        const item = decode(row.body);
        const pool = store("radar-candidates");
        const active = pool.read();
        if (active.some(other => other.id === item.id)) throw new ModelError("线索已经在当前池中。", 409);
        pool.write([{ ...item, restoredAt: new Date().toISOString() }, ...active]);
        db.prepare("DELETE FROM archive WHERE space=? AND id=?").run(id, key);
        return { ok: true };
      });
    }
    const origin = db.prepare("SELECT origin FROM spaces WHERE id=?").get(id).origin;
    return { ...space, origin, store, archive, history, restore, transaction, db };
  }

  function create(name, { origin = null, initial = {}, id = randomUUID() } = {}) {
    return transaction(() => {
      const found = origin && db.prepare("SELECT id,name FROM spaces WHERE origin=?").get(origin);
      if (found) return found;
      const label = String(name || "").trim();
      if (!label || label.length > 60) throw new ModelError("请填写 1 到 60 字的工作空间名称。", 400);
      if (db.prepare("SELECT 1 FROM spaces WHERE name=?").get(label)) {
        throw new ModelError("已有同名工作空间，请选择现有空间或换一个名称。", 409);
      }
      db.prepare("INSERT INTO spaces VALUES(?,?,?,?)").run(id, label, origin, new Date().toISOString());
      const space = scope(id);
      for (const [kind, value] of Object.entries(seed)) space.store(kind).write(initial[kind] ?? value);
      return { id, name: label };
    });
  }

  try {
    transaction(() => {
      if (db.prepare("SELECT 1 FROM spaces WHERE id='default'").get()) return;
      const initial = {};
      let backup;
      for (const key of Object.keys(seed)) {
        const source = path.join(data, key + ".json");
        if (!fs.existsSync(source)) continue;
        const bytes = fs.readFileSync(source);
        try {
          initial[key] = decode(bytes.toString("utf8"));
          validate(key, initial[key]);
        } catch (cause) { throw new Error(key + ".json 无法迁移，请先修复原文件。", { cause }); }
        if (!backup) {
          fs.mkdirSync(path.join(data, "backups"), { recursive: true, mode: 0o700 });
          backup = fs.mkdtempSync(path.join(data, "backups", "before-sqlite-"));
        }
        fs.writeFileSync(path.join(backup, key + ".json"), bytes, { flag: "wx", mode: 0o600 });
      }
      create("我的工作台", { id: "default", initial });
      db.exec("PRAGMA user_version=1");
    });
  } catch (error) { db.close(); throw error; }
  function pairedSpace(token) {
    if (!/^[a-f0-9]{48}$/.test(token || "")) return "default";
    return db.prepare("SELECT space FROM documents WHERE kind='douyin-operations' AND json_extract(body,'$.chromePairingKey')=?").get(token)?.space || "default";
  }
  function dailyBackup(day) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day)) throw new Error("备份日期无效");
    const folder = path.join(data, "backups", "daily");
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const target = path.join(folder, day + ".sqlite");
    if (fs.existsSync(target)) return;
    const temporary = target + "." + randomUUID();
    try {
      db.prepare("VACUUM INTO ?").run(temporary);
      fs.chmodSync(temporary, 0o600);
      const copy = new DatabaseSync(temporary, { readOnly: true });
      try {
        if (copy.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error("备份校验失败");
      } finally { copy.close(); }
      fs.renameSync(temporary, target);
      const daily = fs.readdirSync(folder).filter(name => /^\d{4}-\d\d-\d\d\.sqlite$/.test(name)).sort();
      for (const name of daily.slice(0, -7)) fs.unlinkSync(path.join(folder, name));
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  return { list, scope, create, pairedSpace, dailyBackup, close: () => db.close() };
}
