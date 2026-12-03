// Pacing, reconnects, the safety stop and the single-bridge lock. The WhatsApp client is
// the real one, but its socket is a fake: nothing here can connect.
import { fakeWhatsApp, finish, ok, root, sleep, tmp, until } from "./helper.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

const { createBridge } = await import("../bridge.js");
const { loadLimits } = await import("../lib/limits.js");
const { takeLock, lockHolder } = await import("../lib/lock.js");
const { pacing, readDelay } = await import("../lib/pace.js");
const { createPause } = await import("../lib/pause.js");
const { createReconnectPolicy } = await import("../lib/reconnect.js");
const { formatOutgoing } = await import("../lib/router.js");
const { clip, prepareOutgoing } = await import("../lib/redact.js");
const { createStore } = await import("../lib/store.js");
const { createWhatsApp } = await import("../lib/whatsapp.js");

const FAST = { pacing: false, watchMs: 50, minGapSec: 0, globalGapSec: 0, maxPerHour: 100, maxPerDay: 100, quietSec: 1, retryMs: [20, 20], readDelayMs: 20 };
const makeBridge = (wa, extra = {}) => createBridge({ wa, store: createStore(null), token: "x", ...extra, limits: { ...FAST, ...extra.limits } });

// ---- pacing
{
  for (let i = 0; i < 2000; i++) {
    const len = i * 2;
    const p = pacing(len);
    assert(p.pause >= 2000 && p.pause <= 8000 && p.typing >= 1500 && p.pause + p.typing <= 20_000, JSON.stringify({ len, ...p }));
    assert(readDelay() >= 3000);
  }
  assert(pacing(300, () => 0.5).typing > pacing(60, () => 0.5).typing);
  ok("each send waits 2 to 8 seconds, then types for a time that fits its length, 20s at most");
}
{
  // A real paced send, through the live code path
  const events = [];
  const wa = fakeWhatsApp({ typing: async () => events.push(["typing", Date.now()]) });
  const b = makeBridge(wa, { limits: { pacing: true } });
  const s = b.openSession({ cwd: "/pace", project: "Pace" });
  const t0 = Date.now();
  assert.equal((await b.send({ session: s.id, kind: "start", body: "hi" })).status, "queued");
  await until(() => wa.sent.length, "the paced send", 25_000);
  assert(events[0][1] - t0 >= 1900 && wa.sent[0].at - events[0][1] >= 1400);
  // Pausing while it's typing still stops it
  await b.send({ session: s.id, kind: "done", body: "bye" });
  await until(() => events.length === 2, "typing again", 15_000);
  b.pause.pause();
  await sleep(8000);
  assert.equal(wa.sent.length, 1);
  b.close();
  ok("pausing in the middle of typing still stops the message");
}
{
  assert.equal(loadLimits({}, () => {}, false).globalGapSec, 30);
  assert.equal(loadLimits({ INSTINCT_GLOBAL_GAP_SECONDS: "0" }, () => {}, false).globalGapSec, 30);
  assert.equal(loadLimits({ INSTINCT_GLOBAL_GAP_SECONDS: "0" }, () => {}, true).globalGapSec, 0);
  const wa = fakeWhatsApp();
  const b = makeBridge(wa, { limits: { globalGapSec: 30 } });
  const [x, y] = ["/x", "/y"].map((cwd) => b.openSession({ cwd, project: "P" }));
  await b.send({ session: x.id, kind: "start", body: "one" });
  const r = await b.send({ session: y.id, kind: "start", body: "two" });
  assert(r.status === "queued" && Math.abs(r.at - Date.now() - 30_000) < 2000, JSON.stringify(r));
  b.close();
  ok("never two messages within 30 seconds, and real WhatsApp can't go lower");
}

// ---- message shape
{
  const heads = new Set();
  for (let i = 0; i < 100; i++) heads.add(formatOutgoing("a-1", "A", "milestone", "x"));
  assert(heads.size >= 6, "wording should vary");
  assert(!formatOutgoing("a-1", "A", "done", "x").includes("eply"), "no reply hint when no reply is needed");
  for (const h of heads) assert(h.startsWith("[DEV #a-1] ") && h.match(/reply.*#a-1|Reply.*#a-1/));
  assert.equal(prepareOutgoing("a  \n\n\n\n\nb"), "a\n\nb");
  const long = clip("This is a sentence. ".repeat(100), 500);
  assert(long.length <= 500 && long.endsWith(". (trimmed)"), long.slice(-40));
  assert(prepareOutgoing("word ".repeat(1000)).length <= 1000);
  ok("messages are tidied, varied and trimmed at a sentence");
}

// ---- reconnect decisions
{
  let t = 0;
  const p = createReconnectPolicy({ random: () => 0, now: () => t, maxPerHour: 100 });
  const waits = [];
  for (let i = 0; i < 9; i++) waits.push(p.closed(428).wait / 1000);
  assert.deepEqual(waits, [5, 10, 20, 40, 80, 160, 320, 600, 600]);
  p.opened();
  t += 30_000;
  assert.equal(p.closed(428).wait, 600_000, "a short-lived connection doesn't reset the wait");
  p.opened();
  t += 61_000;
  assert.equal(p.closed(428).wait, 5000);
  const jitter = createReconnectPolicy({ random: () => 1 });
  assert.equal(jitter.closed(428).wait, 6500);

  const q = createReconnectPolicy({ now: () => t });
  for (let i = 0; i < 10; i++) assert(q.closed(408).wait);
  assert.match(q.closed(408).stop, /11 times within an hour/);
  t += 3_600_001;
  assert(q.closed(408).wait, "old failures expire");

  for (const code of [401, 403, 411, 440]) assert(createReconnectPolicy().closed(code).stop, String(code));
  const bad = createReconnectPolicy();
  assert(bad.closed(500).wait && bad.closed(500).wait);
  assert.match(bad.closed(500).stop, /bad session 3 times/);
  const restart = createReconnectPolicy();
  assert.equal(restart.closed(515).wait, 1000);
  ok("reconnects back off from 5s to 10 min with jitter, and stop on warning signs");
}

// ---- the real client on a fake socket
function fakeSockets() {
  const all = [];
  const openSocket = async () => {
    const s = {
      ev: new EventEmitter(),
      user: { id: "15550001111:3@s.whatsapp.net", lid: "777:3@lid" },
      calls: [],
      sendMessage: async (jid, c, o) => (s.calls.push(["send", jid, c.text]), { key: { id: o.messageId, remoteJid: jid } }),
      sendPresenceUpdate: async (type, jid) => s.calls.push([type, jid]),
      readMessages: async (keys) => s.calls.push(["read", keys[0].remoteJid, keys[0].id]),
      end: () => (s.ended = true),
      open: () => s.ev.emit("connection.update", { connection: "open" }),
      close: (code, message = "bye") => s.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: Object.assign(new Error(message), { output: { statusCode: code } }) } }),
      receive: (key, text) => s.ev.emit("messages.upsert", { type: "notify", messages: [{ key, message: { conversation: text }, messageTimestamp: Date.now() / 1000 }] }),
    };
    all.push(s);
    return s;
  };
  return { all, openSocket };
}
async function liveBridge(extra = {}) {
  const { all, openSocket } = fakeSockets();
  const logs = [];
  const log = (...a) => logs.push(a.join(" "));
  let b;
  const wa = createWhatsApp({ authDir: tmp, instinctNumber: "14155550123", log, openSocket, wait: (fn) => setTimeout(fn, 10), onTrouble: (r) => b.safetyStop(r, { offline: true }), ...extra });
  b = makeBridge(wa);
  await wa.connect();
  all[0].open();
  return { b, wa, all, logs };
}
{
  const { b, all } = await liveBridge();
  const s = b.openSession({ cwd: "/live", project: "Live" });
  await b.send({ session: s.id, kind: "start", body: "hello" });
  const sock = all[0];
  assert.deepEqual(sock.calls[0].slice(0, 2), ["send", "14155550123@s.whatsapp.net"]);
  sock.receive({ id: "R1", remoteJid: "888@lid", remoteJidAlt: "14155550123@s.whatsapp.net", fromMe: false }, `#${s.id} nice`);
  sock.receive({ id: "R2", remoteJid: "888@lid", fromMe: false }, "normal chat from the learned address");
  sock.receive({ id: "R3", remoteJid: "666@lid", fromMe: false }, `#${s.id} from a stranger`);
  sock.receive({ id: "R4", remoteJid: "12-34@g.us", fromMe: false, participant: "14155550123@s.whatsapp.net" }, `#${s.id} from a group`);
  await until(() => sock.calls.some((c) => c[0] === "read"), "the read receipt");
  await sleep(100);
  assert.deepEqual(sock.calls.filter((c) => c[0] === "read"), [["read", "888@lid", "R1"]], "only routed replies are marked as read");
  assert.deepEqual(b.inbox(s.id).messages.map((m) => m.text), [`#${s.id} nice`]);
  sock.receive({ id: "S1", remoteJid: "15550001111@s.whatsapp.net", fromMe: true }, "#pause");
  assert(b.pause.get().paused);
  b.close();
  ok("routed replies are marked as read, and strangers and groups are ignored");
}
for (const [code, what] of [[401, "logged this device out"], [403, "refused access"], [440, "took over"]]) {
  const { b, wa, all, logs } = await liveBridge();
  all[0].close(code, "details here");
  await sleep(150);
  const p = b.pause.get();
  assert(p.paused && p.breaker.offline && p.reason.includes(what), JSON.stringify(p));
  assert(logs.some((l) => l.includes(`code ${code}`) && l.includes("details here")), logs.join("\n"));
  assert.equal(all.length, 1, "must not reconnect");
  const s = b.openSession({ cwd: "/b", project: "B" });
  assert.equal((await b.send({ session: s.id, kind: "blocked", body: "x" })).status, "paused");
  // "instinct-bridge unpause" from another process
  b.pause.clear();
  await until(() => all.length === 2, "reconnecting after unpause");
  all[1].open();
  await until(() => all[1].calls.length, "the waiting report");
  assert.equal(all[1].calls.length, 1, "the outdated safety note is dropped");
  assert(wa.isConnected());
  b.close();
  ok(`code ${code}: everything stops until a manual unpause`);
}
{
  const { b, all, logs } = await liveBridge();
  all[0].close(428);
  await until(() => all.length === 2, "the reconnect");
  all[0].close(401); // a late event from the old connection
  all[1].open();
  await sleep(100);
  assert(!b.pause.get().paused);
  assert(logs.some((l) => l.includes("code 428 (connectionClosed)")));
  for (let i = 1; i < 11 && !b.pause.get().paused; i++) {
    all.at(-1).close(408);
    const n = all.length;
    await until(() => all.length > n || b.pause.get().paused, "another try");
  }
  assert.match(b.pause.get().reason, /failed 11 times within an hour/);
  b.close();
  ok("ordinary disconnects reconnect, and it gives up after 10 in an hour");
}
{
  let opens = 0;
  const wa = createWhatsApp({ authDir: tmp, instinctNumber: "1", log() {}, openSocket: async () => (opens++, Promise.reject(new Error("no network"))), wait: (fn) => setTimeout(fn, 1), maxReconnects: 3, onTrouble: () => {} });
  await wa.connect();
  await until(() => wa.isStopped(), "giving up");
  assert.equal(opens, 4);
  ok("a connection that can't even open is retried, then stopped");
}

// ---- safety stop after failed sends
{
  const wa = fakeWhatsApp({ send: async () => Promise.reject(new Error("rejected")) });
  const b = makeBridge(wa);
  const s = b.openSession({ cwd: "/f", project: "F" });
  for (let i = 0; i < 3; i++) await b.send({ session: s.id, kind: "milestone", body: `m${i}` });
  await until(() => b.pause.get().paused, "the safety stop");
  await until(() => wa.sent.length, "the note to the owner");
  await sleep(300);
  assert.equal(wa.sent.length, 1, "told once");
  assert(wa.sent[0].to === "self" && wa.sent[0].text.includes("safety stop") && wa.sent[0].text.includes("5 times in a row"), wa.sent[0].text);
  b.safetyStop("another reason");
  await sleep(200);
  assert.equal(wa.sent.length, 1);
  await wa.incoming({ from: "self", text: "#unpause" });
  assert(!b.pause.get().paused);
  b.close();
  ok("5 failed sends in a row stop everything and tell the owner once");
}
{
  const wa = fakeWhatsApp();
  const pause = createPause(null);
  const b = makeBridge(wa, { pause });
  pause.pause();
  b.safetyStop("trouble");
  await sleep(200);
  assert.equal(wa.sent.length, 0, "the owner's own #pause silences even the safety note");
  b.close();
  ok("the owner's #pause beats the safety note");
}

// ---- one bridge only
{
  const file = path.join(tmp, "test.lock");
  const a = await takeLock(file, { role: "login" });
  assert(a.ok);
  const second = await takeLock(file, { role: "bridge", port: 1 });
  assert(!second.ok && second.holder.pid === process.pid);
  a.release();
  fs.writeFileSync(file, JSON.stringify({ pid: 999_999_999, role: "bridge", port: 1, at: Date.now() }));
  assert.equal(await lockHolder(file), null, "left over from a crash");
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, role: "bridge", port: 1, at: Date.now() - 60_000 }));
  assert.equal(await lockHolder(file), null, "process id reused by another program");
  const c = await takeLock(file, { role: "bridge", port: 1 });
  assert(c.ok);
  c.release();
  assert(!fs.existsSync(file));

  const port = Number(process.env.INSTINCT_BRIDGE_PORT);
  const start = (p) => {
    const child = spawn(process.execPath, [path.join(root, "bridge.js")], { env: { ...process.env, INSTINCT_BRIDGE_PORT: String(p) } });
    child.err = "";
    child.stderr.on("data", (d) => (child.err += d));
    child.done = new Promise((r) => child.once("exit", r));
    return child;
  };
  const one = start(port);
  await until(() => one.err.includes("Listening"), "the first bridge");
  const two = start(port + 1);
  assert.equal(await two.done, 0);
  assert(two.err.includes("already running") && !two.err.includes("Listening"), two.err);
  one.kill();
  await one.done;
  const three = start(port + 1);
  await until(() => three.err.includes("Listening"), "a bridge after the first one was killed");
  three.kill();
  await three.done;
  ok("only one bridge runs, even on another port, and a crash doesn't block the next one");
}

finish();
