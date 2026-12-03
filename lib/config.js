// Paths, settings and the local access token shared by every part of instinct-mcp.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export const HOME_DIR = process.env.INSTINCT_HOME || path.join(os.homedir(), ".instinct-mcp");
export const AUTH_DIR = process.env.INSTINCT_AUTH_DIR || path.join(HOME_DIR, "auth");
export const PORT = Number(process.env.INSTINCT_BRIDGE_PORT) || 47821;

export const files = {
  token: path.join(HOME_DIR, "token"),
  config: path.join(HOME_DIR, "config.json"),
  state: path.join(HOME_DIR, "state.json"),
  log: path.join(HOME_DIR, "bridge.log"),
};

export const makeLog = (name) => (...a) =>
  console.error(`[${name}] ${new Date().toISOString()}`, ...a);

export function ensureHome() {
  fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Random token that local processes must present to the bridge.
// Only your user account can read it (file mode 600).
export function getToken() {
  ensureHome();
  const fresh = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(files.token, fresh, { mode: 0o600, flag: "wx" });
    return fresh;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    return fs.readFileSync(files.token, "utf8").trim();
  }
}

export function globalConfig() {
  return readJson(files.config, {});
}

export function saveGlobalConfig(patch) {
  ensureHome();
  writeJsonAtomic(files.config, { ...globalConfig(), ...patch });
}

export function instinctNumber() {
  return String(process.env.INSTINCT_NUMBER || globalConfig().instinctNumber || "").replace(/\D/g, "");
}

// Per-project settings, read from .instinct-mcp.json in the project folder.
export const REPORT_KINDS = ["start", "milestone", "blocked", "done"];

export function projectDir() {
  return path.resolve(process.env.INSTINCT_PROJECT_DIR || process.cwd());
}

export function projectConfig(dir = projectDir()) {
  const c = readJson(path.join(dir, ".instinct-mcp.json"), {});
  return {
    project: String(c.project || path.basename(dir) || "dev").slice(0, 60),
    allow: Array.isArray(c.allow) ? c.allow.filter((k) => REPORT_KINDS.includes(k)) : REPORT_KINDS,
    maxChars: Math.min(Math.max(Number(c.maxChars) || 1500, 200), 4000),
    overnight: c.overnight || {},
  };
}
