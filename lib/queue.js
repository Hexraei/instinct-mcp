// The outgoing queue. Every WhatsApp message goes through here, one at a time.
// It's saved to disk before and after each send, so it survives restarts, and a message
// that might already have gone out is never sent again.
import crypto from "node:crypto";
import fs from "node:fs";
import { writeJsonAtomic } from "./config.js";
import { WINDOWS, afterQuietHours } from "./limits.js";

const MAX_WAITING = 50;
const MAX_FINISHED = 200;
const MAX_ATTEMPTS = 3;
const SEND_TIMEOUT_MS = 60_000;
const FINISHED = ["sent", "failed", "uncertain", "dropped"];

export class QueueFullError extends Error {}

export function createQueue({ file, wa, limits, pause, log = () => {}, onFinished = () => {}, onAttemptFailed = () => {}, beforeSend }) {
  const { maxPerHour, maxPerDay, minGapSec, globalGapSec = 0, quietHours = null, retryMs = [30_000, 120_000] } = limits;
  const state = load();
  let timer = null;
  let busy = false;
  let closed = false;
  const settledWaiters = new Set();

  function load() {
    const empty = { items: [], sent: [] };
    if (!file || !fs.existsSync(file)) return empty;
    try {
      const s = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(s.items) || !Array.isArray(s.sent)) throw new Error("unexpected content");
      return s;
    } catch (e) {
      // Without the history we can't honour the limits, so don't send until someone looks
      fs.renameSync(file, `${file}.damaged-${Date.now()}`);
      pause.trip(`the message queue file was damaged (${e.message}) and has been set aside`);
      return empty;
    }
  }

  const save = () => file && writeJsonAtomic(file, state);

  function finish(item, status, error) {
    item.status = status;
    item.finishedAt = Date.now();
    if (error) item.error = error;
    delete item.text;
    delete item.body;
    const done = state.items.filter((i) => FINISHED.includes(i.status));
    if (done.length > MAX_FINISHED) {
      const old = new Set(done.slice(0, done.length - MAX_FINISHED));
      state.items = state.items.filter((i) => !old.has(i));
    }
  }

  // A crash in the middle of a send: it may have gone out, so don't repeat it
  const interrupted = state.items.filter((i) => i.status === "sending");
  for (const item of interrupted) finish(item, "uncertain", "the bridge stopped while sending it");
  if (interrupted.length) save();
  // Messages left from before a restart must go out without waiting for a new one
  wake(0);

  // ---------- when may a message go out? ----------

  function readyAt(item, sent, now) {
    let at = now;
    let why = "";
    const atLeast = (t, reason) => {
      if (t > at) (at = t), (why = reason);
    };
    const capped = (max, windowMs, reason) => {
      if (sent.length >= max) atLeast(sent[sent.length - max].at + windowMs, reason);
    };
    if (item.nextAt) atLeast(item.nextAt, "retrying after a failed send");
    if (sent.length) atLeast(sent.at(-1).at + globalGapSec * 1000, "keeping messages spaced out");
    if (item.kind === "breaker") return { at, why }; // the one safety-stop note skips the other limits
    if (item.to === "instinct") {
      const last = sent.findLast((s) => s.session === item.session);
      if (last) atLeast(last.at + minGapSec * 1000, `at least ${minGapSec} seconds between reports from one session`);
    }
    capped(maxPerHour, WINDOWS.hour, `hourly limit of ${maxPerHour} messages reached`);
    capped(maxPerDay, WINDOWS.day, `daily limit of ${maxPerDay} messages reached`);
    if (item.kind !== "blocked") atLeast(afterQuietHours(at, quietHours), "quiet hours");
    return { at, why };
  }

  /** The order and time everything waiting will go out, if nothing else changes. */
  function plan(now = Date.now()) {
    const queued = state.items.filter((i) => i.status === "queued");
    const waiting = [...queued.filter((i) => i.kind === "breaker"), ...queued.filter((i) => i.kind !== "breaker")];
    // If the clock went backwards, count a "future" send as just now
    const sent = state.sent.map((s) => ({ ...s, at: Math.min(s.at, now) }));
    const out = [];
    while (waiting.length) {
      let best = null;
      const lanes = new Set();
      for (const item of waiting) {
        const lane = item.kind === "breaker" ? "breaker" : item.to === "instinct" ? item.session : "self";
        // Keep one session's reports in order. Only an urgent question may overtake.
        if (lanes.has(lane) && item.kind !== "blocked") continue;
        lanes.add(lane);
        const r = readyAt(item, sent, now);
        if (!best || r.at < best.at) best = { item, ...r };
      }
      waiting.splice(waiting.indexOf(best.item), 1);
      sent.push({ at: best.at, session: best.item.session });
      out.push(best);
    }
    return out;
  }

  // The one message allowed during a safety stop is the bridge telling the owner about it
  const stoppedFor = (item) => {
    const p = pause.get();
    return p.paused && !(item.kind === "breaker" && !p.manual);
  };
  const online = () => wa.mode === "dry-run" || wa.isConnected();

  // ---------- the one worker ----------

  function wake(ms) {
    clearTimeout(timer);
    if (closed) return;
    // Never sleep long: the pause file or the connection may change meanwhile
    timer = setTimeout(tick, Math.min(Math.max(ms, 0), 2000));
    timer.unref?.();
  }

  function tick() {
    if (busy || closed) return;
    const now = Date.now();
    const next = plan(now).find((p) => p.at <= now && !stoppedFor(p.item));
    if (next && online()) {
      busy = true;
      sendOne(next.item)
        .catch((e) => log("Queue error:", e.message))
        .finally(() => {
          busy = false;
          wake(0);
        });
    } else if (state.items.some((i) => i.status === "queued")) {
      wake(Math.max(50, Math.min(...plan(now).map((p) => p.at - now).filter((ms) => ms > 0), 2000)));
    }
  }

  async function sendOne(item) {
    if (beforeSend) await beforeSend(item, () => !closed && !stoppedFor(item) && online());
    // Things can change while "typing": check again at the last moment
    if (closed || item.status !== "queued" || stoppedFor(item) || !online()) return wakeSoon();
    const now = Date.now();
    item.status = "sending";
    item.attempts++;
    state.sent = state.sent.filter((s) => now - s.at < WINDOWS.day);
    state.sent.push({ at: now, session: item.session }); // failed tries count towards the limits too
    save(); // if this fails, nothing is sent
    let t;
    try {
      const timeout = new Promise((_, rej) => (t = setTimeout(() => rej(new Error("WhatsApp didn't answer in time")), SEND_TIMEOUT_MS)));
      // Retries reuse the same message id, which WhatsApp treats as the same message
      const id = await Promise.race([item.to === "self" ? wa.sendToSelf(item.text, item.waId) : wa.send(item.text, item.waId), timeout]);
      if (id) item.waId = id;
      finish(item, "sent");
    } catch (e) {
      log(`Sending failed (try ${item.attempts} of ${MAX_ATTEMPTS}): ${e.message}`);
      if (item.attempts >= MAX_ATTEMPTS) finish(item, "failed", e.message);
      else {
        item.status = "queued";
        item.nextAt = Date.now() + retryMs[item.attempts - 1] * (0.8 + Math.random() * 0.4);
      }
      onAttemptFailed(item, e);
    } finally {
      clearTimeout(t);
      save();
    }
    if (FINISHED.includes(item.status)) onFinished(item);
    for (const fn of [...settledWaiters]) fn();
  }
  const wakeSoon = () => new Promise((r) => setTimeout(r, 200)); // don't spin while stopped

  // ---------- what the bridge uses ----------

  return {
    /** Returns { item, duplicate }. The same report queued twice is only sent once. */
    /** `body` is the report without its changing header and reply hint. */
    add({ to, kind, session = null, text, body = text, held = false }) {
      const same = state.items.find((i) => ["queued", "held", "sending"].includes(i.status) && i.to === to && i.session === session && i.kind === kind && i.body === body);
      if (same) return { item: same, duplicate: true };
      if (state.items.filter((i) => ["queued", "held"].includes(i.status)).length >= MAX_WAITING) {
        throw new QueueFullError(`${MAX_WAITING} messages are already waiting to be sent`);
      }
      const item = {
        id: crypto.randomUUID(), to, kind, session, text, body,
        waId: wa.newMessageId?.() ?? `3EB0${crypto.randomBytes(9).toString("hex").toUpperCase()}`,
        status: held ? "held" : "queued",
        attempts: 0,
        createdAt: Date.now(),
      };
      state.items.push(item);
      save();
      wake(0);
      return { item, duplicate: false };
    },

    release(item) {
      item.status = "queued";
      save();
      wake(0);
    },

    drop(item, reason) {
      finish(item, "dropped", reason);
      save();
    },

    /** Waits a moment for a message that can go out right away, so the caller hears "sent". */
    settled(item, ms) {
      return new Promise((resolve) => {
        const check = () => {
          if (!FINISHED.includes(item.status)) return;
          clearTimeout(t);
          settledWaiters.delete(check);
          resolve();
        };
        const t = setTimeout(() => (settledWaiters.delete(check), resolve()), ms);
        settledWaiters.add(check);
        check();
      });
    },

    /** Where a message stands: { status, at, why }. `at` is null when there's no telling. */
    describe(item) {
      if (item.status !== "queued") return { status: item.status, at: item.finishedAt ?? null, why: item.error ?? "" };
      const p = pause.get();
      if (stoppedFor(item)) return { status: "paused", at: null, why: p.reason };
      if (!online()) return { status: "offline", at: null, why: "WhatsApp isn't connected right now" };
      const planned = plan().find((x) => x.item === item);
      return { status: "queued", at: planned.at, why: planned.why };
    },

    find: (pred) => state.items.filter(pred),
    get: (id) => state.items.find((i) => i.id === id),
    // A report can be looked up by the first 6 or more characters of its id, if only one matches
    byPrefix(prefix) {
      if (typeof prefix !== "string" || prefix.length < 6) return undefined;
      const hits = state.items.filter((i) => i.id.startsWith(prefix));
      return hits.length === 1 ? hits[0] : undefined;
    },
    save,
    wake: () => wake(0),
    plan,
    stats() {
      const now = Date.now();
      return {
        waiting: state.items.filter((i) => i.status === "queued").length,
        held: state.items.filter((i) => i.status === "held").length,
        sentLastHour: state.sent.filter((s) => now - s.at < WINDOWS.hour).length,
        sentLastDay: state.sent.filter((s) => now - s.at < WINDOWS.day).length,
      };
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
