import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { createJsonStore, createStore } from "../lib/store.mjs";

test("store creates and updates a local project", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "acquisition-store-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, "projects.json");
  const store = createStore(filename);
  const first = store.save({ profile: { offer: "测试服务" } });
  assert.ok(first.id);
  assert.equal(store.list().length, 1);

  store.save({ ...first, profile: { offer: "更新服务" } });
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].profile.offer, "更新服务");
});

test("corrupt or wrong-shape JSON is never overwritten by project saves or direct writes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-corrupt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "projects.json");
  const projects = createStore(file);
  const json = createJsonStore(file, []);
  for (const broken of ["", "{", "null", "{}"]) {
    fs.writeFileSync(file, broken);
    assert.throws(() => projects.save({}), /projects.json/);
    assert.throws(() => json.write([]), /projects.json/);
    assert.equal(fs.readFileSync(file, "utf8"), broken);
  }
});

test("project saves preserve history, creation time and separate rapid new saves", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "store-history-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "projects.json");
  fs.writeFileSync(file, JSON.stringify(Array.from({ length: 100 }, (_, id) => ({ id: String(id) }))));
  const store = createStore(file);
  const first = store.save({ createdAt: "2024-01-01" });
  assert.notEqual(store.save({}).id, first.id);
  assert.equal(store.save({ id: first.id }).createdAt, "2024-01-01");
  assert.equal(store.list().length, 102);
  assert.deepEqual(fs.readdirSync(dir), ["projects.json"]);
});
