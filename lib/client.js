// Talks to the bridge, starting it in the background if it isn't running.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DRY_RUN, PORT, VERSION, files, ensureHome, getToken } from "./config.js";

const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "bridge.js");
const base = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the running bridge says about itself, or null. Never starts one. */
export async function bridgeIfRunning() {
  try {
    return await api("GET", "/health");
  } catch (e) {
    if (e.status) throw e; // something else answered on this port
    return null;
  }
}

export async function api(method, route, body, signal) {
  const res = await fetch(base + route, {
    method,
    signal,
    headers: {
      authorization: `Bearer ${getToken()}`,
      "content-type": "application/json",
      ...(DRY_RUN && { "x-instinct-dry-run": "1" }), // a live bridge refuses these
    },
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

async function health() {
  const h = await api("GET", "/health");
  // Also catches bridges from older versions, which don't know about dry run
  if (DRY_RUN && h.mode !== "dry-run") {
    throw Object.assign(new Error(`INSTINCT_DRY_RUN is on, but the bridge on port ${PORT} is LIVE. Nothing was sent`), { status: 409 });
  }
  // An older bridge may lack the current limits and checks, so don't send through it
  if (h.version !== VERSION) {
    throw Object.assign(
      new Error(`A bridge from another version (${h.version ?? "0.2.0 or older"}) is still running, and this is ${VERSION}. Run "instinct-bridge stop" and try again`),
      { status: 409 }
    );
  }
  return h;
}

async function startBridge() {
  try {
    return await health();
  } catch (e) {
    if (e.status === 409) throw e;
  }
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
      return await health();
    } catch (e) {
      if (e.status === 409) throw e;
    }
  }
  throw new Error(
    `The WhatsApp bridge couldn't start. If you haven't linked WhatsApp yet, the owner needs to run "npx -y instinct-mcp login --number <Instinct's number>" in a terminal. "npx -y instinct-mcp doctor" shows what's wrong, and details are in ${files.log}`
  );
}

export async function openSession({ cwd, project, fresh = false, budget }) {
  await ensureBridge();
  return api("POST", "/session", {
    cwd,
    project,
    fresh,
    budget,
    sessionId: process.env.INSTINCT_SESSION || undefined,
  });
}
