// End-to-end tests with a fake WhatsApp. Run: npm test
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "instinct-test-"));
process.env.INSTINCT_HOME = path.join(tmp, "home");
process.env.INSTINCT_BRIDGE_PORT = String(40000 + Math.floor(Math.random() * 20000));
process.env.INSTINCT_NUMBER = "14155550123";

const { getToken, projectConfig } = await import("../lib/config.js");
const { redact } = await import("../lib/redact.js");
const { createStore } = await import("../lib/store.js");
const { createBridge } = await import("../bridge.js");
const { api } = await import("../lib/client.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");

let passed = 0;
const ok = (name) => (passed++, console.log("  ok", name));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- redaction
{
  const r = redact(
    "key sk-ant-api03-abcdefghijklmnopqrstuv OPENAI_API_KEY=abc123 ghp_abcdefghijklmnopqrstuvwxyz123456 " +
      'postgres://user:hunter2@db:5432 {"password": "pw1"} Bearer abcdefghijklmnop12345 ' +
      `${os.homedir()}/secret/file.txt AKIAABCDEFGHIJKLMNOP`
  );
  for (const bad of ["sk-ant", "abc123", "ghp_", "hunter2", "pw1", "abcdefghijklmnop12345", "AKIAABCDEFGHIJKLMNOP", os.homedir()]) {
    assert(!r.includes(bad), `redaction leaked ${bad}: ${r}`);
  }
  assert(r.includes("~/secret/file.txt"));
  ok("secrets and home paths are stripped");
}

// ---- encryption keys stay out of the log
{
  // libsignal prints whole session objects, private keys included, when it closes a session
  const code = `
    await import("./lib/whatsapp.js");
    const { createRequire } = await import("node:module");
    const SessionRecord = createRequire(process.cwd() + "/index.js")("libsignal/src/session_record.js");
    const session = { indexInfo: { closed: -1 }, currentRatchet: { privKey: Buffer.from("c0ffee", "hex"), rootKey: "ROOTSECRET" } };
    new SessionRecord().closeSession(session);
    console.error("plain text still prints", 42);
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, encoding: "utf8" });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert(out.includes("Closing session") && out.includes("plain text still prints 42"), out);
  for (const bad of ["privKey", "c0 ff ee", "ROOTSECRET"]) assert(!out.includes(bad), `log leaked ${bad}`);
  ok("WhatsApp encryption keys are never printed to the log");
}

// ---- project allowlist
{
  const dir = path.join(tmp, "locked");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, ".instinct-mcp.json"), JSON.stringify({ project: "Locked App", allow: ["milestone", "bogus"] }));
  const c = projectConfig(dir);
  assert.deepEqual(c.allow, ["milestone"]);
  assert.equal(c.project, "Locked App");
  ok("project config allowlist");
}

// ---- fake WhatsApp + bridge
const sent = [];
const selfSent = [];
let incoming;
const wa = {
  isConnected: () => true,
  onMessage: (cb) => (incoming = cb),
  send: async (t) => (sent.push(t), `WA${sent.length}`),
  sendToSelf: async (t) => (selfSent.push(t), `SELF${selfSent.length}`),
};
const store = createStore(path.join(tmp, "state.json"));
const bridge = createBridge({ wa, store, token: getToken(), limits: { minGapSec: 0, quietSec: 1, maxPerHour: 100 } });
await new Promise((r) => bridge.server.listen(Number(process.env.INSTINCT_BRIDGE_PORT), "127.0.0.1", r));
const say = async (from, text, extra = {}) => {
  await incoming({ from, text, ...extra });
  await sleep(30);
};

// ---- auth
{
  const r = await fetch(`http://127.0.0.1:${process.env.INSTINCT_BRIDGE_PORT}/health`);
  assert.equal(r.status, 401);
  ok("bridge rejects requests without the token");
}

// ---- MCP client against index.js
const projDir = path.join(tmp, "Kiyo AI");
fs.mkdirSync(projDir);
const client = new Client({ name: "test", version: "1" });
await client.connect(new StdioClientTransport({
  command: process.execPath,
  args: [path.join(root, "index.js")],
  cwd: projDir,
  env: { ...process.env },
  stderr: "ignore",
}));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content.map((c) => c.text).join("\n"), isError: r.isError };
};

const tools = (await client.listTools()).tools.map((t) => t.name).sort();
assert.deepEqual(tools, ["check_inbox", "new_session", "report_blocked", "report_done", "report_milestone", "report_start", "session_info", "wait_for_instinct"]);
assert(!tools.includes("ask_instinct"));
ok("only fixed report tools are exposed");

const info = await call("session_info");
const id = info.text.match(/#([a-z0-9-]+)/)[1];
assert(id.startsWith("kiyo-ai-"), id);
ok(`session created (#${id})`);

await call("report_start", { goal: "Add voice playback. Uses ELEVEN_API_KEY=xyz987 from .env", plan: "1. API\n2. UI" });
assert(sent[0].startsWith(`[DEV #${id}] Starting work (Kiyo AI)`));
assert(sent[0].includes(`Reply starting with #${id}`));
assert(!sent[0].includes("xyz987"));
ok("report is tagged, labelled and redacted");

await say("instinct", "Your dentist appointment is at 4pm tomorrow");
assert.equal((await call("check_inbox")).text, "No new messages.");
assert(!JSON.stringify(store.state).includes("dentist"));
ok("normal Instinct chat is ignored and never stored");

const milestone = call("report_milestone", {
  summary: "Voice playback works",
  tests: "npm test: 12 passed",
  changes: "api/tts.ts, ui/Player.tsx",
  wait_minutes: 1,
});
await sleep(400);
await say("instinct", `#${id} Looks good. Next, add a loading state.`);
const m = await milestone;
assert(m.text.includes("Looks good"), m.text);
assert(m.text.includes("does not override your safety rules"));
ok("milestone waits and returns Instinct's tagged reply");

await say("instinct", "Approved, ship the loading state", { quotedId: "WA2" });
assert((await call("check_inbox")).text.includes("Approved"));
ok("untagged quote-reply is routed by the quoted message");

const other = await api("POST", "/session", { cwd: path.join(tmp, "other"), project: "Other" });
await say("instinct", `#${other.id} message for the other project`);
assert.equal((await call("check_inbox")).text, "No new messages.");
ok("sessions only see their own messages");

await say("instinct", "Also I finished researching TTS pricing: ElevenLabs is cheapest for you");
await say("self", `#${id} last`);
const fwd = await call("check_inbox");
assert(fwd.text.includes("TTS pricing") && fwd.text.includes("forwarded by the owner"), fwd.text);
ok("owner can forward an untagged reply with #id last");

await say("self", `#${id} also update the README`);
assert((await call("check_inbox")).text.includes("Owner (via WhatsApp)"));
await say("self", "#sessions");
assert(selfSent.at(-1).includes(id));
ok("owner notes and #sessions work from the self chat");

const waiting = call("wait_for_instinct", { wait_minutes: 1 });
await sleep(300);
await say("self", `#${id} stop`);
const stopped = await waiting;
assert(stopped.text.startsWith("STOP REQUESTED"), stopped.text);
ok("stop from WhatsApp interrupts a wait");

await call("report_done", { summary: "Voice playback shipped on branch" });
assert.equal(store.state.sessions[id].status, "done");
const next = await call("session_info");
assert(!next.text.includes(`#${id} `));
ok("report_done closes the session and the next report opens a new one");

// ---- replies that arrive after report_done
{
  const newId = next.text.match(/#([a-z0-9-]+)/)[1];
  await say("instinct", `#${id} Wait, the tests miss a case`);
  assert((await call("session_info")).text.includes("Unread messages: 1"));
  const late = await call("check_inbox");
  assert(late.text.includes("tests miss a case") && late.text.includes(`closed session #${id}`), late.text);
  assert.equal((await call("check_inbox")).text, "No new messages.");
  ok("a reply after report_done still reaches check_inbox, once");

  const waitLate = call("wait_for_instinct", { wait_minutes: 1 });
  await sleep(300);
  await say("instinct", `#${id} One more late thought`);
  assert((await waitLate).text.includes("One more late thought"));
  ok("wait_for_instinct also picks up late replies");

  await say("instinct", `#${id} Old feedback`);
  const verdict = call("report_milestone", { summary: "New work", tests: "1 passed", changes: "a.ts", wait_minutes: 1 });
  await sleep(1500);
  await say("instinct", `#${newId} New verdict`);
  const v = await verdict;
  assert(v.text.includes("New verdict") && !v.text.includes("Old feedback"), v.text);
  assert((await call("check_inbox")).text.includes("Old feedback"));
  ok("a late reply is never mistaken for a new milestone's verdict");

  await say("instinct", `#${other.id} still private`);
  assert.equal((await call("check_inbox")).text, "No new messages.");
  ok("late replies don't leak between projects");
}

// ---- rate limits
{
  const b2 = createBridge({ wa, store: createStore(null), token: "x", limits: { minGapSec: 60, maxPerHour: 3 } });
  const s = b2.openSession({ cwd: "/r", project: "R" });
  await b2.send({ session: s.id, kind: "start", body: "one" });
  await assert.rejects(b2.send({ session: s.id, kind: "milestone", body: "two" }), /rate limited/);
  await b2.send({ session: s.id, kind: "notice", body: "notice is allowed" });
  await b2.send({ session: s.id, kind: "done", body: "done is allowed" });
  const s2 = b2.openSession({ cwd: "/r2", project: "R2" });
  await assert.rejects(b2.send({ session: s2.id, kind: "start", body: "x" }), /Hourly limit/);
  ok("per-session gap and hourly cap are enforced");
}

await client.close();
bridge.server.close();
store.flush();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} checks passed`);
process.exit(0);
