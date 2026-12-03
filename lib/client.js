// Talks to the bridge, starting it in the background if it isn't running.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PORT, files, ensureHome, getToken } from "./config.js";

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bridge.js");
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(method, route, body) {
  const res = await fetch(base + route, {
    method,
    headers: { authorization: `Bearer ${getToken()}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Bridge error ${res.status}`);
    err.status = res.status;
    err.retryAfter = data.retryAfter;
    throw err;
  }
  return data;
}

let starting = null; // one startup attempt at a time

export function ensureBridge() {
  if (!starting) starting = startBridge().finally(() => (starting = null));
  return starting;
}

async function startBridge() {
  try {
    return await api("GET", "/health");
  } catch {}
  ensureHome();
  const out = fs.openSync(files.log, "a", 0o600);
  const child = spawn(process.execPath, [BRIDGE], {
    detached: true,
    stdio: ["ignore", out, out],
    env: process.env,
    windowsHide: true,
  });
  child.unref();
  let exited = false;
  child.on("exit", () => (exited = true));
  for (let i = 0; i < 40 && !exited; i++) {
    await sleep(500);
    try {
      return await api("GET", "/health");
    } catch {}
  }
  throw new Error(
    `The WhatsApp bridge couldn't start. If you haven't linked WhatsApp yet, run "instinct-mcp login --number <Instinct's number>". Details are in ${files.log}`
  );
}

export async function openSession({ cwd, project, fresh = false }) {
  await ensureBridge();
  return api("POST", "/session", {
    cwd,
    project,
    fresh,
    sessionId: process.env.INSTINCT_SESSION || undefined,
  });
}
