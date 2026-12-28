import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export function writeJsonAtomic(filename, value) {
  const temporary = filename + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, filename);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function createStore(filename) {
  return createProjectStore(createJsonStore(filename, []));
}

export function createProjectStore({ read: list, write }) {

  function save(project) {
    const projects = list();
    const now = new Date().toISOString();
    const id = project.id || `project-${randomUUID()}`;
    const index = projects.findIndex((item) => item.id === id);
    const cleanProject = {
      ...project,
      id,
      updatedAt: now,
      createdAt: projects[index]?.createdAt || project.createdAt || now,
    };
    if (index >= 0) projects[index] = cleanProject;
    else projects.unshift(cleanProject);
    write(projects);
    return cleanProject;
  }

  return { list, save };
}

export function createJsonStore(filename, fallback) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  if (!fs.existsSync(filename)) writeJsonAtomic(filename, fallback);

  function validate(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) !== Array.isArray(fallback)) {
      throw new Error(path.basename(filename) + " 数据结构错误，已停止写入。");
    }
    return value;
  }

  function read() {
    try {
      return validate(JSON.parse(fs.readFileSync(filename, "utf8")));
    } catch (cause) {
      throw new Error(path.basename(filename) + " 读取失败，请检查文件或恢复备份。", { cause });
    }
  }

  function write(value) {
    // Direct replacements (e.g. settings) must also preserve an unreadable original.
    read();
    writeJsonAtomic(filename, validate(value));
    return value;
  }

  return { read, write };
}
