// Paths, settings and the local access token shared by every part of instinct-mcp.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { restrict } from "./secure.js";

export const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
export const HOME_DIR = process.env.INSTINCT_HOME || path.join(os.homedir(), ".instinct-mcp");
export const AUTH_DIR = process.env.INSTINCT_AUTH_DIR || path.join(HOME_DIR, "auth");
// Dry run: the bridge never connects to WhatsApp. Any value except an explicit "off"
// turns it on, so a typo can't send real messages. It has its own port and state, so
// it never mixes with a live bridge.
export const DRY_RUN = !/^(0|false|no|off)?$/i.test((process.env.INSTINCT_DRY_RUN || "").trim());
export const PORT = Number(process.env.INSTINCT_BRIDGE_PORT) || (DRY_RUN ? 47822 : 47821);

const perMode = (name) => path.join(HOME_DIR, DRY_RUN ? `dry-run-${name}` : name);

export const files = {
  token: path.join(HOME_DIR, "token"),
  config: path.join(HOME_DIR, "config.json"),
  state: perMode("state.json"),
  queue: perMode("queue.json"),
  pause: perMode("pause.json"),
  lock: perMode("bridge.lock"),
  audit: perMode("audit.log"),
  summaries: path.join(HOME_DIR, "summaries"),
  dryLog: path.join(HOME_DIR, "dry-run.log"),
  log: path.join(HOME_DIR, "bridge.log"),
};

export const makeLog = (name) => (...a) =>
  console.error(`[${name}] ${new Date().toISOString()}`, ...a);

export const modeLabel = (mode) =>
  mode === "dry-run" ? "DRY RUN (nothing is sent to WhatsApp)" : "LIVE (messages go to real WhatsApp)";

export function ensureHome() {
  if (!fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 })) return; // it was there already
  try {
    restrict(HOME_DIR); // before anything is written into it
  } catch {} // the bridge checks again when it starts, and warns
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
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(tmp, file);
    } catch (e) {
      // On Windows a virus scanner or another reader can hold the file for a moment
      if (i >= 10 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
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

/** `error` is set when the file can't be trusted. Reports are refused until it's fixed. */
export function projectConfig(dir = projectDir()) {
  let c = {};
  let error = null;
  try {
    c = JSON.parse(fs.readFileSync(path.join(dir, ".instinct-mcp.json"), "utf8").replace(/^\ufeff/, ""));
    if (!c || typeof c !== "object" || Array.isArray(c)) throw new Error("it must contain a JSON object");
  } catch (e) {
    if (!["ENOENT", "ENOTDIR"].includes(e.code)) error = `.instinct-mcp.json can't be used: ${e.message}`;
    c = {};
  }
  let requireApproval = [];
  if (c.requireApproval === true) requireApproval = REPORT_KINDS;
  else if (Array.isArray(c.requireApproval)) {
    requireApproval = c.requireApproval;
    const unknown = requireApproval.filter((k) => !REPORT_KINDS.includes(k));
    if (unknown.length) error = `.instinct-mcp.json has an unknown report type in requireApproval: ${unknown.join(", ")}`;
  } else if (c.requireApproval !== undefined && c.requireApproval !== false) {
    error = ".instinct-mcp.json: requireApproval must be a list of report types, or true for all";
  }
  return {
    error,
    requireApproval,
    project: String(c.project || path.basename(dir) || "dev").slice(0, 60),
    allow: Array.isArray(c.allow) ? c.allow.filter((k) => REPORT_KINDS.includes(k)) : REPORT_KINDS,
    maxChars: Math.min(Math.max(Number(c.maxChars) || 1000, 200), 2000),
    overnight: c.overnight || {},
  };
}
