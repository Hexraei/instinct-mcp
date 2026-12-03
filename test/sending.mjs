// Who may be messaged, the queue, the limits and the kill switch.
import { fakeWhatsApp, finish, ok, root, sleep, tmp, until } from "./helper.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const { createBridge } = await import("../bridge.js");
const { afterQuietHours, loadLimits, parseQuietHours } = await import("../lib/limits.js");
const { createPause } = await import("../lib/pause.js");
const { createQueue } = await import("../lib/queue.js");
const { createStore } = await import("../lib/store.js");
const { guardSocket } = await import("../lib/whatsapp.js");

const HOUR = 3_600_000;
const FAST = { minGapSec: 0, globalGapSec: 0, maxPerHour: 100, maxPerDay: 100, quietSec: 1, retryMs: [20, 20] };
const makeBridge = (wa, extra = {}) =>
  createBridge({ wa, store: createStore(null), token: "x", ...extra, limits: { ...FAST, ...extra.limits } });

// ---- recipient allowlist
{
  const calls = [];
  const sock = { sendMessage: async (jid, content, opts) => (calls.push({ jid, content, opts }), { key: { id: opts.messageId } }) };
  const allowed = new Set(["14155550123@s.whatsapp.net", "999@lid", "15550001111@s.whatsapp.net"]);
  const out = guardSocket(sock, (j) => allowed.has(j));
  for (const jid of allowed) await out.sendText(jid, "hi", "ID1");
  await out.sendText("14155550123:7@s.whatsapp.net", "same person, other device");
  assert.equal(calls.length, 4);
  assert(calls.every((c) => c.content.linkPreview === null), "link previews would fetch addresses from the text");
  for (const jid of ["14155550199@s.whatsapp.net", "123-456@g.us", "status@broadcast", "1@newsletter", "998@lid", "", undefined, null, ["14155550123@s.whatsapp.net"]]) {
    await assert.rejects(out.sendText(jid, "hi"), /Blocked/, String(jid));
  }
  assert.equal(calls.length, 4);
  const source = fs.readFileSync(path.join(root, "lib/whatsapp.js"), "utf8");
  assert.equal(source.match(/sock\.sendMessage/g).length, 1, "only guardSocket may send");
  ok("only Instinct and the owner's own chat can be messaged, anything else throws");
}

// ---- limits from the environment
{
  const d = loadLimits({});
  assert.deepEqual([d.maxPerHour, d.maxPerDay, d.minGapSec, d.quietHours], [15, 60, 90, null]);
  const warnings = [];
  const bad = loadLimits({ INSTINCT_MAX_PER_HOUR: "lots", INSTINCT_MAX_PER_DAY: "-1", INSTINCT_MIN_GAP_SECONDS: "x", INSTINCT_QUIET_HOURS: "late" }, (w) => warnings.push(w));
  assert.deepEqual([bad.maxPerHour, bad.maxPerDay, bad.minGapSec, bad.quietHours], [15, 60, 90, { from: 60, to: 360 }]);
  assert.equal(warnings.length, 4);
  assert.equal(loadLimits({ INSTINCT_MAX_PER_HOUR: "5" }).maxPerHour, 5);
  ok("limits default to 15 an hour, 60 a day, 90s apart, and nonsense values stay safe");
}
{
  const at = (h, m = 0) => new Date(2026, 5, 10, h, m).getTime();
  const night = parseQuietHours("01:00-06:00");
  assert.equal(afterQuietHours(at(3), night), at(6));
  assert.equal(afterQuietHours(at(6), night), at(6));
  assert.equal(afterQuietHours(at(0, 59), night), at(0, 59));
  const wrap = parseQuietHours("23:00-06:30");
  assert.equal(afterQuietHours(at(23, 30), wrap), new Date(2026, 5, 11, 6, 30).getTime());
  assert.equal(afterQuietHours(at(2), wrap), at(6, 30));
  assert.equal(afterQuietHours(at(12), wrap), at(12));
  for (const bad of ["", "25:00-06:00", "1-6", "05:00-05:00"]) assert.equal(parseQuietHours(bad), null);
  ok("quiet hours, including ones that cross midnight");
}

// ---- caps queue instead of dropping
{
  const wa = fakeWhatsApp();
  const b = makeBridge(wa, { limits: { minGapSec: 90 } });
  const s = b.openSession({ cwd: "/gap", project: "Gap" });
  assert.equal((await b.send({ session: s.id, kind: "start", body: "one" })).status, "sent");
  const second = await b.send({ session: s.id, kind: "milestone", body: "two" });
  assert.equal(second.status, "queued");
  assert(Math.abs(second.at - Date.now() - 90_000) < 3000 && second.why.includes("90 seconds"), JSON.stringify(second));
  const third = await b.send({ session: s.id, kind: "done", body: "three" });
  assert(Math.abs(third.at - second.at - 90_000) < 100, "the estimate counts what's queued before it");
  const other = b.openSession({ cwd: "/gap2", project: "Gap2" });
  assert.equal((await b.send({ session: other.id, kind: "start", body: "other" })).status, "sent");
  assert.equal(wa.sent.length, 2);
  b.queue.close();
  ok("reports inside the per-session gap are queued, with the time they'll go out");
}
{
  const wa = fakeWhatsApp();
  const b = makeBridge(wa, { limits: { maxPerHour: 3, maxPerDay: 5 } });
  const s = b.openSession({ cwd: "/cap", project: "Cap" });
  const r = [];
  for (let i = 0; i < 6; i++) r.push(await b.send({ session: s.id, kind: "milestone", body: `report ${i}` }));
  assert.deepEqual(r.map((x) => x.status), ["sent", "sent", "sent", "queued", "queued", "queued"]);
  assert(Math.abs(r[3].at - Date.now() - HOUR) < 5000 && r[3].why.includes("hourly limit of 3"), JSON.stringify(r[3]));
  assert(Math.abs(r[5].at - Date.now() - 24 * HOUR) < 5000 && r[5].why.includes("daily limit of 5"), JSON.stringify(r[5]));
  assert.equal(wa.sent.length, 3);
  b.queue.close();
  ok("hourly and daily caps queue messages instead of dropping them");
}
{
  const wa = fakeWhatsApp();
  const now = new Date();
  const m = now.getHours() * 60 + now.getMinutes();
  const b = makeBridge(wa, { limits: { quietHours: { from: (m + 1380) % 1440, to: (m + 120) % 1440 } } });
  const s = b.openSession({ cwd: "/quiet", project: "Quiet" });
  const r = await b.send({ session: s.id, kind: "milestone", body: "later" });
  assert.deepEqual([r.status, r.why], ["queued", "quiet hours"]);
  assert.equal((await b.send({ session: s.id, kind: "blocked", body: "urgent" })).status, "sent");
  assert.equal(wa.sent.length, 1);
  assert(wa.sent[0].text.includes("urgent"));
  b.queue.close();
  ok("quiet hours hold everything except blocked");
}

// ---- retries, duplicates, restarts
{
  let fails = 2;
  const ids = [];
  const wa = fakeWhatsApp();
  const send = wa.send;
  wa.send = async (t, id) => {
    ids.push(id);
    if (fails-- > 0) throw new Error("flaky");
    return send(t, id);
  };
  const b = makeBridge(wa);
  const s = b.openSession({ cwd: "/retry", project: "Retry" });
  const r = await b.send({ session: s.id, kind: "start", body: "try me" });
  await until(() => wa.sent.length === 1, "the retry");
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 1, "a retry must reuse the message id");
  await until(() => b.queue.describe(b.queue.get(r.id)).status === "sent", "sent status");
  b.queue.close();
  ok("failed sends are retried with the same message id");
}
{
  let tries = 0;
  const wa = fakeWhatsApp({ send: async () => (tries++, Promise.reject(new Error("nope"))) });
  const b = makeBridge(wa);
  const s = b.openSession({ cwd: "/fail", project: "Fail" });
  const waiting = b.wait({ session: s.id, waitSeconds: 20 });
  await b.send({ session: s.id, kind: "start", body: "doomed" });
  const r = await waiting;
  assert.equal(r.reason, "problem");
  assert.deepEqual(r.problems.map((p) => [p.kind, p.status, p.error]), [["start", "failed", "nope"]]);
  await sleep(200);
  assert.equal(tries, 3);
  assert.equal(b.inbox(s.id).problems.length, 0, "told once");
  b.queue.close();
  ok("after 3 tries it gives up and tells the AI, once");
}
{
  const wa = fakeWhatsApp();
  wa.online = false;
  const b = makeBridge(wa);
  const s = b.openSession({ cwd: "/dup", project: "Dup" });
  const a = await b.send({ session: s.id, kind: "milestone", body: "same thing" });
  const c = await b.send({ session: s.id, kind: "milestone", body: "same thing" });
  assert.deepEqual([a.status, c.duplicate, c.id === a.id], ["offline", true, true]);
  wa.online = true;
  await until(() => wa.sent.length, "the send after reconnecting");
  await sleep(200);
  assert.equal(wa.sent.length, 1);
  for (let i = 0; i < 60; i++) {
    wa.online = false;
    const p = b.send({ session: s.id, kind: "milestone", body: `flood ${i}` });
    if (i < 50) await p;
    else await assert.rejects(p, /already waiting/);
    if (i === 50) break;
  }
  b.queue.close();
  ok("messages wait while offline, repeats are merged, and the queue has a maximum size");
}
{
  const file = path.join(tmp, "q.json");
  const pause = createPause(null);
  const wa = fakeWhatsApp();
  wa.online = false;
  const q1 = createQueue({ file, wa, limits: FAST, pause });
  q1.add({ to: "instinct", kind: "start", session: "a", text: "first" });
  q1.add({ to: "instinct", kind: "milestone", session: "a", text: "second" });
  q1.close();
  // Pretend the bridge died while the first one was being sent
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  raw.items[0].status = "sending";
  fs.writeFileSync(file, JSON.stringify(raw));
  wa.online = true;
  const q2 = createQueue({ file, wa, limits: FAST, pause });
  q2.wake();
  await until(() => wa.sent.length, "the restored message");
  await sleep(200);
  assert.deepEqual(wa.sent.map((m) => m.text), ["second"]);
  assert.equal(q2.find((i) => i.status === "uncertain").length, 1);
  assert.equal(q2.stats().sentLastHour, 1);
  q2.close();
  const q3 = createQueue({ file, wa, limits: FAST, pause });
  q3.wake();
  await sleep(300);
  assert.equal(wa.sent.length, 1);
  assert.equal(q3.stats().sentLastHour, 1, "limits survive restarts");
  q3.close();
  ok("the queue survives restarts and never repeats a message that may have gone out");

  fs.writeFileSync(file, "{broken");
  createQueue({ file, wa, limits: FAST, pause }).close();
  assert(pause.get().paused && pause.get().reason.includes("damaged"));
  assert(fs.readdirSync(tmp).some((f) => f.startsWith("q.json.damaged")));
  ok("a damaged queue file is set aside and pauses sending");
}
{
  let active = 0;
  let most = 0;
  const wa = fakeWhatsApp({
    send: async (t) => {
      most = Math.max(most, ++active);
      await sleep(30);
      active--;
      wa.sent.push({ text: t });
    },
  });
  const b = makeBridge(wa);
  const s = b.openSession({ cwd: "/one", project: "One" });
  await Promise.all([1, 2, 3, 4, 5].map((i) => b.send({ session: s.id, kind: "milestone", body: `n${i}` })));
  await until(() => wa.sent.length === 5, "all five");
  assert.equal(most, 1);
  assert.deepEqual(wa.sent.map((m) => m.text.match(/n\d/)[0]), ["n1", "n2", "n3", "n4", "n5"]);
  b.queue.close();
  ok("messages go out one at a time, in order");
}

// ---- own chat
{
  const wa = fakeWhatsApp();
  const b = makeBridge(wa, { limits: { maxNoticesPerHour: 3 } });
  for (let i = 0; i < 40; i++) b.openSession({ cwd: `/many${i}`, project: `Project number ${i}` });
  for (let i = 0; i < 6; i++) await wa.incoming({ from: "self", text: i % 2 ? "#sessions" : `#nope${i}` });
  await sleep(400);
  assert.equal(wa.sent.length, 3);
  assert(wa.sent.every((m) => m.to === "self" && m.text.length <= 400));
  b.queue.close();
  ok("notes to the owner's own chat are short and limited per hour");
}

// ---- kill switch
{
  const wa = fakeWhatsApp();
  const file = path.join(tmp, "pause.json");
  const b = makeBridge(wa, { pause: createPause(file) });
  const s = b.openSession({ cwd: "/pause", project: "Pause" });
  await wa.incoming({ from: "self", text: "#pause" });
  const r = await b.send({ session: s.id, kind: "blocked", body: "urgent" });
  assert.deepEqual([r.status, r.why], ["paused", "paused by the owner"]);
  await wa.incoming({ from: "self", text: "#sessions" });
  await sleep(300);
  assert.equal(wa.sent.length, 0, "paused means nothing at all");
  assert(b.inbox(s.id).pause.paused);
  await wa.incoming({ from: "self", text: "#unpause" });
  await until(() => wa.sent.length === 3, "everything after unpausing");
  fs.writeFileSync(file, "???");
  assert(createPause(file).get().paused, "an unreadable pause file must mean paused");
  b.queue.close();
  ok("#pause stops everything, even urgent reports, until #unpause");
}
{
  const cli = (cmd, env = {}) => spawnSync(process.execPath, [path.join(root, "bridge.js"), cmd], { encoding: "utf8", env: { ...process.env, ...env } });
  const file = path.join(process.env.INSTINCT_HOME, "dry-run-pause.json");
  assert.equal(cli("pause").status, 0);
  assert(createPause(file).get().paused);
  assert(!fs.existsSync(path.join(process.env.INSTINCT_HOME, "pause.json")), "a dry run must not touch the live switch");
  assert.equal(cli("unpause").status, 0);
  assert(!createPause(file).get().paused);
  assert.equal(cli("pausee").status, 1);
  ok("instinct-bridge pause and unpause work without a running bridge");
}

finish();
