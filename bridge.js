#!/usr/bin/env node
// The bridge: the only process that holds your WhatsApp connection.
// Every Claude session and the overnight runner talk to it over a local,
// token-protected HTTP API on 127.0.0.1. The MCP server starts it automatically.
//
//   instinct-bridge login --number 14155550123   link WhatsApp and save Instinct's number
//   instinct-bridge                              run it yourself (optional)
//   instinct-bridge simulate                     type fake messages into a dry-run bridge
//   instinct-bridge pause | unpause              stop or resume ALL outgoing messages
//   instinct-bridge stop                         stop the background bridge
//   instinct-bridge doctor                       check the setup

import "./lib/quiet.js"; // first: keeps encryption keys out of all output
import crypto from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  AUTH_DIR, DRY_RUN, HOME_DIR, PORT, REPORT_KINDS, VERSION, files, ensureHome, getToken, instinctNumber, makeLog, modeLabel,
  projectConfig, saveGlobalConfig,
} from "./lib/config.js";
import { createAudit } from "./lib/audit.js";
import { cleanIncoming } from "./lib/incoming.js";
import { loadLimits } from "./lib/limits.js";
import { portInUse, takeLock } from "./lib/lock.js";
import { pacing, readDelay } from "./lib/pace.js";
import { createPause } from "./lib/pause.js";
import { QueueFullError, createQueue } from "./lib/queue.js";
import { prepareOutgoing, redact, suspicious } from "./lib/redact.js";
import { FINAL_KINDS, LABELS, findSession, formatOutgoing } from "./lib/router.js";
import { secureAll } from "./lib/secure.js";
import { createStore } from "./lib/store.js";

const log = makeLog("instinct-bridge");
const MAX_NOTICE_CHARS = 400;
const MAX_SEND_FAILURES = 5; // in a row
const MAX_REQUEST_BYTES = 64 * 1024;
const LOCAL_HOST = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i;
const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class HttpError extends Error {
  constructor(status, message, retryAfter) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

export function createBridge({ wa, store, token, limits: overrides = {}, queueFile = null, pause = createPause(null), auditFile = null }) {
  const audit = createAudit(auditFile, { log });
  const expectedAuth = digest(`Bearer ${token}`);
  const limits = { ...loadLimits(process.env, log), ...overrides };
  const quietSecDefault = limits.quietSec;
  const mode = wa.mode === "dry-run" ? "dry-run" : "live";
  const waiters = new Map(); // sessionId -> Set<fn>
  const noticeTimes = [];
  const human = mode === "live" && limits.pacing !== false;
  let sendFailures = 0;
  const stoppedBefore = pause.get().breaker;
  const queue = createQueue({
    file: queueFile, wa, limits, pause, log,
    // Wait a little and show "typing", like a person would
    async beforeSend(item, stillAllowed) {
      if (!human) return;
      const p = pacing(item.text.length);
      await sleep(p.pause);
      if (item.to === "instinct" && stillAllowed()) await wa.typing?.().catch(() => {});
      await sleep(p.typing);
    },
    onAttemptFailed(item, e) {
      if (++sendFailures >= MAX_SEND_FAILURES) safetyStop(`sending failed ${sendFailures} times in a row (${e.message})`);
    },
    onFinished(item) {
      if (item.status === "sent") sendFailures = 0;
      audit({ session: item.session, direction: "out", type: item.kind, event: item.status });
      if (item.status === "sent") store.indexSent(item.waId, item.session); // the id may differ from the planned one
      else notify(item.session, { problem: true });
    },
  });
  let lastUntagged = null; // kept in memory only, for the "#id last" command

  const getSession = (id) => {
    const s = store.state.sessions[id];
    if (!s) throw new HttpError(404, `Unknown session #${id}`);
    return s;
  };
  const notify = (id, evt) => (waiters.get(id) || new Set()).forEach((fn) => fn(evt));
  const deliver = (session, from, text, via) => {
    const m = store.addMessage({ session, from, text: cleanIncoming(text), via });
    audit({ session, direction: "in", type: `${from}-${via}`, event: "received", text: m.text });
    notify(session, m);
    return m;
  };
  // Short notes to the owner's own chat. Too many in an hour are dropped, not queued:
  // an old "sent to #x" is worthless later.
  function noteToSelf(text, kind = "note") {
    const now = Date.now();
    while (noticeTimes.length && now - noticeTimes[0] > 3_600_000) noticeTimes.shift();
    if (kind === "note" && noticeTimes.length >= limits.maxNoticesPerHour) return log("Too many notes to the owner this hour, dropped one.");
    noticeTimes.push(now);
    const full = `instinct-mcp: ${text}`;
    const short = full.length > MAX_NOTICE_CHARS ? `${full.slice(0, MAX_NOTICE_CHARS - 3)}...` : full;
    try {
      queue.add({ to: "self", kind, text: short });
      audit({ direction: "out", type: kind, event: "queued", text: short });
    } catch (e) {
      log("Couldn't queue a note to the owner:", e.message);
    }
  }

  // Something looks wrong: stop everything until the owner has had a look
  function safetyStop(reason, { offline = false } = {}) {
    const already = pause.get().breaker;
    pause.trip(reason, { offline });
    log(`SAFETY STOP: ${reason}. Nothing is sent until #unpause or "instinct-bridge unpause".`);
    if (!already) tellOwner(reason);
  }
  const tellOwner = (reason) =>
    noteToSelf(`safety stop, all sending is paused. Reason: ${reason}. Check that WhatsApp on your phone looks normal, then send #unpause to continue.`, "breaker");
  if (!stoppedBefore && pause.get().breaker) tellOwner(pause.get().breaker.reason); // a damaged queue file

  // Follows changes made with "instinct-bridge unpause" from another process
  const watcher = setInterval(() => {
    const { breaker } = pause.get();
    if (breaker) return;
    for (const old of queue.find((i) => i.kind === "breaker" && i.status === "queued")) queue.drop(old);
    if (wa.isStopped?.()) {
      log("Connecting to WhatsApp again.");
      wa.connect();
    }
  }, limits.watchMs ?? 2000);
  watcher.unref();

  // Messages arriving on WhatsApp
  const seen = new Set(); // WhatsApp can deliver the same message twice
  async function handleIncoming(evt) {
    if (evt.waId) {
      if (seen.has(evt.waId)) return;
      seen.add(evt.waId);
      if (seen.size > 1000) seen.delete(seen.values().next().value);
    }
    if (evt.from === "instinct") {
      const known = new Set(Object.keys(store.state.sessions));
      let hit = findSession(evt.text, known, evt.quotedId, store.state.sentIndex);
      if (!hit) {
        const waiting = waitingSession();
        if (waiting) hit = { session: waiting, via: "waiting" };
      }
      if (hit) {
        deliver(hit.session, "instinct", evt.text, hit.via);
        if (evt.key && wa.markRead) {
          const t = setTimeout(() => {
            if (!pause.get().paused) wa.markRead(evt.key).catch((e) => log("Couldn't mark a message as read:", e.message));
          }, limits.readDelayMs ?? readDelay());
          t.unref();
        }
      } else lastUntagged = { text: evt.text, at: Date.now() }; // your normal chat: never stored
      return hit;
    }
    if (evt.from === "self") return handleOwnerCommand(evt.text.trim());
  }

  // Instinct often forgets the tag. An untagged reply belongs to a session only when
  // exactly one active session is waiting for an answer and reported recently.
  // Otherwise it's the owner's normal chat and stays private.
  function waitingSession() {
    const windowMs = limits.untaggedWindowMin * 60_000;
    if (!windowMs) return null;
    const now = Date.now();
    const ids = [...waiters]
      .filter(([id, fns]) => fns.size && store.state.sessions[id]?.status === "active")
      .map(([id]) => id)
      .filter((id) => store.state.messages.some((m) => m.session === id && m.from === "claude" && now - m.at <= windowMs));
    return ids.length === 1 ? ids[0] : null;
  }

  // Commands you type in WhatsApp's "Message yourself" chat
  async function handleOwnerCommand(t) {
    if (/^#pause$/i.test(t)) {
      pause.pause(); // no confirmation: paused means nothing goes out, not even that
      return log("Paused by the owner. Nothing is sent until #unpause.");
    }
    if (/^#unpause$/i.test(t)) return unpause();
    if (/^#sessions$/i.test(t)) {
      const active = Object.values(store.state.sessions).filter((s) => s.status === "active");
      return noteToSelf(active.length
        ? "active sessions:\n" + active.map((s) => `#${s.id} (${s.project})${s.stopRequested ? " [stop requested]" : ""}`).join("\n")
        : "no active sessions");
    }
    const m = t.match(/^#([a-z0-9][a-z0-9-]{2,40})(?:\s+([\s\S]*))?$/i);
    if (!m) return;
    const id = m[1].toLowerCase();
    const rest = (m[2] || "").trim();
    const s = store.state.sessions[id];
    if (!s) return noteToSelf(`no session #${id}. Send #sessions to list them.`);

    if (/^(ok|no)$/i.test(rest)) {
      const held = queue.find((i) => i.status === "held" && i.session === id);
      // Only what the owner has actually been shown can be approved, oldest first
      const shown = held.filter((i) => (queue.get(i.preview)?.status ?? "sent") === "sent");
      if (held.length) {
        const item = shown[0];
        if (!item) return noteToSelf(`the report from #${id} hasn't been shown to you yet, wait for it first`);
        const yes = /^ok$/i.test(rest);
        audit({ session: id, direction: "out", type: item.kind, event: yes ? "approved" : "declined", text: item.text });
        if (yes) queue.release(item);
        else {
          queue.drop(item, "the owner declined it");
          notify(id, { problem: true });
        }
        const left = held.length - 1;
        return noteToSelf(`${yes ? "approved" : "dropped"} the "${item.kind}" report from #${id}${left ? `. ${left} more waiting for you` : ""}`);
      }
    }
    if (/^last$/i.test(rest)) {
      if (!lastUntagged) return noteToSelf("there's no untagged Instinct message to forward");
      deliver(id, "instinct", lastUntagged.text, "forwarded");
      lastUntagged = null;
      return noteToSelf(`forwarded Instinct's last message to #${id}`);
    }
    if (/^stop$/i.test(rest)) {
      s.stopRequested = true;
      store.save();
      notify(id, { stop: true });
      return noteToSelf(`#${id} will wrap up and stop at its next check-in`);
    }
    if (/^resume$/i.test(rest)) {
      s.stopRequested = false;
      store.save();
      return noteToSelf(`#${id} stop request cleared`);
    }
    if (rest) {
      deliver(id, "owner", rest, "owner");
      return noteToSelf(`sent to #${id}`);
    }
  }
  wa.onMessage((evt) => handleIncoming(evt).catch((e) => log("Incoming message error:", e.message)));

  function unpause() {
    if (!pause.get().paused) return noteToSelf("sending wasn't paused");
    pause.clear();
    sendFailures = 0;
    for (const old of queue.find((i) => i.kind === "breaker" && i.status === "queued")) queue.drop(old);
    log("Unpaused.");
    const { waiting } = queue.stats();
    noteToSelf(`sending again${waiting ? `, ${waiting} waiting` : ""}`);
  }

  // API actions
  function openSession({ cwd, project, sessionId, fresh, budget }) {
    if (sessionId && store.state.sessions[sessionId]) return store.state.sessions[sessionId];
    if (!cwd || !project) throw new HttpError(400, "cwd and project are required");
    project = redact(String(project)).replace(/\s+/g, " ").trim().slice(0, 60) || "dev";
    if (budget) {
      // For overnight runs. Per folder, so opening another session doesn't get around it.
      store.state.budgets = { ...store.state.budgets, [cwd]: { max: Number(budget.max), used: 0, until: Number(budget.until) } };
      store.save();
    }
    const existing = store.activeForDir(cwd);
    if (existing && !fresh) return existing;
    if (existing) existing.status = "archived";
    return store.createSession({ cwd, project });
  }

  async function send({ session, kind, body, maxChars }) {
    const s = getSession(session);
    if (!LABELS[kind]) throw new HttpError(400, `Unknown report type "${kind}"`);
    if (s.status !== "active") throw new HttpError(409, `Session #${s.id} is ${s.status}`);
    // The bridge checks the project's settings itself, so no client can skip them
    const cfg = projectConfig(s.cwd);
    if (cfg.error) throw new HttpError(400, `${cfg.error}. Reports are blocked until that's fixed`);
    if (REPORT_KINDS.includes(kind) && !cfg.allow.includes(kind)) throw new HttpError(403, `This project's .instinct-mcp.json doesn't allow "${kind}" reports`);
    // Once a session needed approval for something, removing it from the file doesn't lift it
    const approval = new Set([...(s.approval ?? []), ...cfg.requireApproval]);
    if (approval.size > (s.approval?.length ?? 0)) {
      s.approval = [...approval];
      store.save();
    }

    const clean = prepareOutgoing(body, Math.min(Number(maxChars) || cfg.maxChars, cfg.maxChars));
    if (!clean) throw new HttpError(400, "Nothing to send");
    const why = suspicious(redact(body));
    if (why) throw new HttpError(422, `The report still looks like it contains a secret: ${why}. Nothing was sent. Describe it in words instead, without the value`);

    const budget = store.state.budgets?.[s.cwd];
    const limited = budget && Date.now() < budget.until;
    // The last one is kept for saying that the work ended
    if (limited && budget.used >= budget.max - (FINAL_KINDS.includes(kind) ? 0 : 1)) {
      throw new HttpError(429, `This run's limit of ${budget.max} reports is used up${FINAL_KINDS.includes(kind) ? "" : " (one is kept for report_done)"}. Keep working without reporting`);
    }

    const first = !store.state.messages.some((m) => m.session === s.id && m.from === "claude");
    const text = formatOutgoing(s.id, s.project, kind, clean, { first });
    const held = approval.has(kind);
    let added;
    try {
      added = queue.add({ to: "instinct", kind, session: s.id, text, body: clean, held });
      if (held && !added.duplicate) {
        try {
          const ask = `instinct-mcp: #${s.id} wants to send Instinct this "${kind}" report:\n\n${clean}\n\nReply "#${s.id} ok" to send it, or "#${s.id} no" to drop it.`;
          added.item.preview = queue.add({ to: "self", kind: "approval", text: ask }).item.id;
          queue.save();
        } catch (e) {
          queue.drop(added.item);
          throw e;
        }
      }
    } catch (e) {
      if (e instanceof QueueFullError) throw new HttpError(429, `${e.message}, so this report was not accepted`);
      throw e;
    }
    const { item, duplicate } = added;
    if (!duplicate) {
      if (limited) budget.used++;
      if (kind === "done") s.status = "done";
      store.indexSent(item.waId, s.id);
      store.addMessage({ session: s.id, from: "claude", text, via: kind, report: item.id });
      audit({ session: s.id, direction: "out", type: kind, event: held ? "needs approval" : "queued", text });
    }
    await queue.settled(item, 300);
    return { id: item.id, mode, duplicate, ...queue.describe(item) };
  }

  // Reports of these sessions that never arrived, each told to the AI once
  function problems(sessionIds, mark) {
    const items = queue.find((i) => ["failed", "uncertain", "dropped"].includes(i.status) && i.error && i.to === "instinct" && sessionIds.includes(i.session) && !i.told);
    if (mark && items.length) {
      for (const i of items) i.told = true;
      queue.save();
    }
    return items.map((i) => ({ kind: i.kind, status: i.status, error: i.error, session: i.session }));
  }

  // With includeClosed, also covers this folder's finished sessions, so a reply that
  // arrives after report_done isn't lost. Off for report waits: an old reply must not
  // be mistaken for the verdict on a new report.
  function inboxSources(s, includeClosed) {
    if (!includeClosed) return [s.id];
    const closed = Object.values(store.state.sessions).filter((o) => o.id !== s.id && o.cwd === s.cwd && o.status === "done");
    return [s.id, ...closed.map((o) => o.id)];
  }

  function inbox(sessionId, mark = true, includeClosed = false) {
    const s = getSession(sessionId);
    const sources = inboxSources(s, includeClosed);
    const messages = sources.flatMap((id) => store.unread(id)).sort((a, b) => a.seq - b.seq);
    if (mark) for (const m of messages) store.markRead(m.session, m.seq);
    return { messages, problems: problems(sources, mark), stopRequested: s.stopRequested, status: s.status, pause: pause.get() };
  }

  // Waits until Instinct (or you) replies and then goes quiet, or a stop is requested, or time runs out.
  function wait({ session, waitSeconds = 120, quietSeconds, includeClosed = false }, signal) {
    const s = getSession(session);
    const sources = inboxSources(s, includeClosed);
    const waitMs = Math.min(Math.max(Number(waitSeconds) || 120, 1), 280) * 1000;
    const quietMs = Math.min(Math.max(Number(quietSeconds) || quietSecDefault, 1), 60) * 1000;
    return new Promise((resolve) => {
      let quietTimer;
      const finish = (reason) => {
        clearTimeout(quietTimer);
        clearTimeout(hard);
        for (const id of sources) waiters.get(id)?.delete(onEvent);
        // Nobody is listening any more after an abort, so leave the messages unread
        resolve({ reason, ...inbox(session, reason !== "aborted", includeClosed) });
      };
      const onEvent = (evt) => {
        if (evt.stop) return finish("stop");
        if (evt.problem) return finish("problem");
        clearTimeout(quietTimer);
        quietTimer = setTimeout(() => finish("quiet"), quietMs);
      };
      const hard = setTimeout(() => finish("timeout"), waitMs);
      for (const id of sources) {
        if (!waiters.has(id)) waiters.set(id, new Set());
        waiters.get(id).add(onEvent);
      }
      signal?.addEventListener("abort", () => finish("aborted"));
      if (s.stopRequested) return finish("stop");
      if (problems(sources, false).length) return finish("problem");
      if (sources.some((id) => store.unread(id).length)) onEvent({});
    });
  }

  function setStatus({ session, status }) {
    const s = getSession(session);
    if (!["active", "done"].includes(status)) throw new HttpError(400, "status must be active or done");
    s.status = status;
    store.save();
    return s;
  }

  // Fake incoming messages, for "instinct-bridge simulate"
  async function simulateIncoming({ from, text, quote }) {
    if (!["instinct", "self"].includes(from) || !text) throw new HttpError(400, "from (instinct or self) and text are required");
    const routed = await handleIncoming({ from, text: String(text), quotedId: quote ? wa.lastReportId() : null, at: Date.now() });
    return { routed: from === "instinct" ? routed : null };
  }

  // Everything said in this folder's sessions since a moment in time, for the overnight summary
  function history(cwd, since) {
    const ids = new Set(Object.values(store.state.sessions).filter((s) => s.cwd === cwd).map((s) => s.id));
    return store.state.messages
      .filter((m) => ids.has(m.session) && m.at >= since)
      .map((m) => ({ ...m, status: m.report ? queue.get(m.report)?.status ?? "sent" : undefined }));
  }

  // HTTP server
  const server = http.createServer(async (req, res) => {
    const reply = (code, obj) => {
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    try {
      // A web page that points its own domain at 127.0.0.1 still sends its own name here
      if (!LOCAL_HOST.test(req.headers.host ?? "")) return reply(403, { error: "forbidden host" });
      // Hashing first makes both sides the same length, as a constant-time comparison needs
      if (!crypto.timingSafeEqual(digest(req.headers.authorization ?? ""), expectedAuth)) return reply(401, { error: "unauthorized" });
      if (mode === "live" && req.headers["x-instinct-dry-run"]) {
        throw new HttpError(409, "This bridge is LIVE, but the request came from a dry run. Nothing was sent");
      }
      const url = new URL(req.url, "http://127.0.0.1");
      let body = {};
      if (req.method === "POST") {
        if (Number(req.headers["content-length"]) > MAX_REQUEST_BYTES) throw new HttpError(413, "Request too large");
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_REQUEST_BYTES) throw new HttpError(413, "Request too large");
          chunks.push(chunk);
        }
        try {
          body = size ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
        } catch {
          throw new HttpError(400, "Invalid JSON");
        }
        if (!body || typeof body !== "object") throw new HttpError(400, "Invalid JSON");
      }
      const q = Object.fromEntries(url.searchParams);
      const route = `${req.method} ${url.pathname}`;

      if (route === "GET /health") return reply(200, { ok: true, version: VERSION, mode, whatsapp: wa.isConnected(), pid: process.pid, pause: pause.get(), queue: queue.stats() });
      if (route === "POST /shutdown") {
        reply(200, { ok: true });
        log("Stopping, as asked.");
        return setTimeout(() => process.emit("SIGTERM"), 100);
      }
      if (route === "GET /report") {
        const item = queue.get(q.id) ?? queue.byPrefix(q.id);
        if (!item) throw new HttpError(404, "Unknown report");
        return reply(200, { id: item.id, mode, ...queue.describe(item) });
      }
      if (route === "POST /session") return reply(200, openSession(body));
      if (route === "GET /session") return reply(200, getSession(q.id));
      if (route === "POST /send") return reply(200, await send(body));
      if (route === "GET /inbox") return reply(200, inbox(q.session, q.mark !== "0", q.closed === "1"));
      if (route === "GET /history") return reply(200, { messages: history(getSession(q.session).cwd, Number(q.since) || 0) });
      if (route === "POST /status") return reply(200, setStatus(body));
      if (url.pathname.startsWith("/simulate")) {
        if (mode !== "dry-run") throw new HttpError(403, "Fake messages only work in a dry run");
        if (route === "POST /simulate") return reply(200, await simulateIncoming(body));
        if (route === "GET /simulate/outbox") return reply(200, { messages: wa.outboxAfter(Number(q.after) || 0) });
      }
      if (route === "POST /wait") {
        const ac = new AbortController();
        res.on("close", () => ac.abort());
        const result = await wait(body, ac.signal);
        if (!res.writableEnded && !res.destroyed) reply(200, result);
        return;
      }
      reply(404, { error: "not found" });
    } catch (e) {
      reply(e.status || 500, { error: e.message, retryAfter: e.retryAfter });
    }
  });

  function close() {
    clearInterval(watcher);
    queue.close();
  }

  server.headersTimeout = 10_000;

  return { server, handleIncoming, send, inbox, wait, openSession, queue, pause, safetyStop, close };
}

async function main() {
  const args = process.argv.slice(2);

  if (["-h", "--help", "help"].includes(args[0])) {
    console.error(`instinct-bridge: holds the WhatsApp connection for instinct-mcp

  instinct-bridge login --number 14155550123   link WhatsApp and save Instinct's number
  instinct-bridge                              run the bridge (the MCP server starts it for you)
  instinct-bridge simulate                     type fake messages into a dry-run bridge
  instinct-bridge pause                        stop ALL outgoing messages (also: #pause in your own chat)
  instinct-bridge unpause                      send again (also: #unpause)
  instinct-bridge stop                         stop the background bridge
  instinct-bridge doctor                       check the setup

Set INSTINCT_DRY_RUN=1 to run without WhatsApp: messages go to ${files.dryLog}`);
    return;
  }

  if (args[0] === "simulate") {
    if (!DRY_RUN) {
      // The mode is fixed when config.js loads, so start again with it switched on
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args], {
        stdio: "inherit",
        env: { ...process.env, INSTINCT_DRY_RUN: "1" },
      });
      process.exit(r.status ?? 1);
    }
    const { simulate } = await import("./lib/simulate.js");
    await simulate();
    process.exit(0);
  }

  if (args[0] === "doctor") {
    const { doctor } = await import("./lib/doctor.js");
    process.exitCode = (await doctor()) ? 0 : 1;
    return;
  }

  ensureHome();

  if (args[0] === "login") return login(args);

  if (args[0] === "pause" || args[0] === "unpause") {
    // Works on the file, so it also works when the bridge is stuck or not running
    const pause = createPause(files.pause);
    if (args[0] === "pause") pause.pause();
    else pause.clear();
    console.log(`${DRY_RUN ? "Dry run" : "Live"}: ${args[0] === "pause" ? "paused. Nothing is sent until you unpause." : "sending is allowed again."}`);
    return;
  }

  if (args[0] === "stop") {
    const { api, bridgeIfRunning } = await import("./lib/client.js");
    const running = await bridgeIfRunning();
    if (!running) return console.log("No bridge is running.");
    await api("POST", "/shutdown").catch((e) => {
      if (e.status !== 404) throw e;
      process.kill(running.pid); // versions before 0.3.0 don't have /shutdown
    });
    return console.log(`Stopped the ${running.mode === "dry-run" ? "dry-run" : "live"} bridge (process ${running.pid}). Waiting messages are kept.`);
  }

  if (args[0]) {
    console.error(`Unknown command "${args[0]}". Run instinct-bridge --help.`);
    process.exit(1);
  }

  if (!DRY_RUN && !instinctNumber()) {
    log('No Instinct number set. Run "instinct-mcp login --number <number>".');
    process.exit(1);
  }

  await serve();
}

function warnIfOpen() {
  for (const p of secureAll([HOME_DIR, files.token, files.config, AUTH_DIR])) {
    log(`WARNING: other users of this computer may be able to read your WhatsApp link. Couldn't restrict ${p}`);
  }
}

async function login(args) {
  if (DRY_RUN) {
    console.error("INSTINCT_DRY_RUN is on, and a dry run never connects to WhatsApp. Unset it to log in.");
    process.exit(1);
  }
  const i = args.indexOf("--number");
  const number = i >= 0 ? String(args[i + 1] || "").replace(/\D/g, "") : "";
  if (number) saveGlobalConfig({ instinctNumber: number });
  if (!instinctNumber()) {
    console.error("Add Instinct's WhatsApp number: instinct-mcp login --number 14155550123");
    process.exit(1);
  }
  const lock = (await portInUse(PORT)) ? { ok: false } : await takeLock(files.lock, { role: "login" });
  if (!lock.ok) {
    console.error("The bridge is running, or another login is open. Close your AI apps and stop the bridge before logging in again.");
    process.exit(1);
  }
  fs.mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
  warnIfOpen();
  const { createWhatsApp } = await import("./lib/whatsapp.js");
  const wa = createWhatsApp({ authDir: AUTH_DIR, instinctNumber: instinctNumber(), loginMode: true, log, onTrouble: () => process.exit(3) });
  await wa.connect();
  await wa.ready;
  console.error(`\nLinked. Instinct's number: +${instinctNumber()}\nSession saved in ${AUTH_DIR}\n`);
  console.error("Last step: send Instinct this once in WhatsApp:");
  console.error('  "When a message starts with [DEV #something], always start your reply with that same #something tag."\n');
  setTimeout(() => process.exit(0), 3000);
}

async function serve() {
  const lock = await takeLock(files.lock, { role: "bridge", port: PORT });
  if (!lock.ok) {
    log(`Another ${lock.holder?.role ?? "bridge"} is already running (process ${lock.holder?.pid ?? "unknown"}${lock.holder?.port ? `, port ${lock.holder.port}` : ""}).`);
    process.exit(0);
  }
  const token = getToken();
  if (!DRY_RUN) fs.mkdirSync(AUTH_DIR, { recursive: true, mode: 0o700 });
  warnIfOpen();
  const store = createStore(files.state);
  // A dry run never even loads the WhatsApp library
  const wa = DRY_RUN
    ? (await import("./lib/dryrun.js")).createDryRun({ logFile: files.dryLog, log })
    : (await import("./lib/whatsapp.js")).createWhatsApp({
        authDir: AUTH_DIR,
        instinctNumber: instinctNumber(),
        log,
        maxReconnects: loadLimits().maxReconnects,
        onTrouble: (reason) => bridge.safetyStop(reason, { offline: true }),
      });
  const pause = createPause(files.pause);
  const bridge = createBridge({ wa, store, token, queueFile: files.queue, pause, auditFile: files.audit });
  const { server } = bridge;

  server.on("error", (e) => {
    if (e.code === "EADDRINUSE") {
      log("Another bridge is already running.");
      process.exit(0);
    }
    throw e;
  });
  server.listen(PORT, "127.0.0.1", async () => {
    log(`===== instinct-mcp ${VERSION}: ${modeLabel(wa.mode)} =====`);
    log(`Listening on 127.0.0.1:${PORT}`);
    const { breaker } = pause.get();
    if (breaker?.offline) {
      wa.hold();
      return log(`Not connecting to WhatsApp, because of an earlier safety stop: ${breaker.reason}. Run "instinct-bridge unpause" when it's sorted out.`);
    }
    await wa.connect();
  });

  const stop = () => {
    bridge.close();
    store.flush();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const invokedDirectly = (() => {
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (invokedDirectly) main().catch((e) => {
  log(e.stack || e.message);
  process.exit(1);
});
