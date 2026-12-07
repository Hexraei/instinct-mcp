// End-to-end tests with a fake WhatsApp. Run: npm test
import { finish, ok, root, sleep, tmp, until } from "./helper.mjs";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { getToken, projectConfig } = await import("../lib/config.js");
const { redact } = await import("../lib/redact.js");
const { createStore } = await import("../lib/store.js");
const { createBridge } = await import("../bridge.js");
const { api } = await import("../lib/client.js");
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");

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

// ---- encryption keys stay out of all output
{
  // Every way a session object could be printed, in every entry point's module graph.
  // libsignal itself prints whole sessions, private keys included, when it closes one.
  const leaks = `
    const util = await import("node:util");
    const { createRequire } = await import("node:module");
    const SessionRecord = createRequire(process.cwd() + "/index.js")("libsignal/src/session_record.js");
    const b64 = "Um9vdFNlY3JldFJvb3RTZWNyZXQ=";
    const session = { indexInfo: { closed: -1 }, currentRatchet: { privKey: Buffer.from("c0ffeec0ffee", "hex"), rootKey: b64, raw: new Uint8Array([201, 202, 203]) } };
    new SessionRecord().closeSession(session);
    console.error("rootKey", b64);
    for (const s of [process.stdout, process.stderr]) {
      s.write(util.inspect(session, { depth: 9 }) + "\\n");
      s.write(Buffer.from(JSON.stringify(session) + "\\n"));
    }
    console.error("plain text still prints", 42);
    setTimeout(() => { throw Object.assign(new Error("boom"), { session }); }, 10);
  `;
  const bad = ["c0 ff ee", "wP/uwP/u", "192,255,238", "Um9vdFNl", "201, 202"];
  for (const entry of ["lib/whatsapp.js", "bridge.js", "lib/quiet.js"]) {
    for (const dry of ["1", "0"]) {
      const r = spawnSync(process.execPath, ["--input-type=module", "-e", `await import("./${entry}");${leaks}`], {
        cwd: root, encoding: "utf8", env: { ...process.env, INSTINCT_DRY_RUN: dry },
      });
      const out = r.stdout + r.stderr;
      assert.equal(r.status, 1, out);
      for (const good of ["Closing session", "plain text still prints 42", "Error: boom"]) assert(out.includes(good), out);
      for (const b of bad) assert(!out.includes(b), `${entry} (dry run ${dry}) leaked ${b}:\n${out}`);
    }
  }
  for (const entry of ["index.js", "bridge.js", "overnight.js"]) {
    const firstImport = fs.readFileSync(path.join(root, entry), "utf8").match(/^import .*$/m)[0];
    assert(firstImport.includes("./lib/quiet.js"), `${entry} must load the output filter first`);
  }
  const { scrub } = await import("../lib/quiet.js");
  const rpc = JSON.stringify({ result: { text: JSON.stringify({ rootKey: "Um9vdFNlY3JldFJvb3RTZWNyZXQ=", b: Buffer.from("secret") }) } });
  JSON.parse(JSON.parse(scrub(rpc)).result.text);
  assert(!scrub(rpc).includes("Um9v"));
  assert.equal(scrub("npm test: 42 passed, café #kiyo-ai-3b91"), "npm test: 42 passed, café #kiyo-ai-3b91");
  ok("encryption keys never reach stdout or stderr, in any mode or entry point");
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
  mode: "dry-run",
  isConnected: () => true,
  onMessage: (cb) => (incoming = cb),
  send: async (t) => (sent.push(t), `WA${sent.length}`), // its own ids, unlike the planned ones
  sendToSelf: async (t) => (selfSent.push(t), `SELF${selfSent.length}`),
};
const store = createStore(path.join(tmp, "state.json"));
const bridge = createBridge({ wa, store, token: getToken(), limits: { minGapSec: 0, globalGapSec: 0, quietSec: 1, maxPerHour: 100 } });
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
assert.deepEqual(tools, ["check_inbox", "new_session", "report_blocked", "report_done", "report_milestone", "report_start", "report_status", "session_info", "wait_for_instinct"]);
assert(!tools.includes("ask_instinct"));
ok("only fixed report tools are exposed");

const info = await call("session_info");
const id = info.text.match(/#([a-z0-9-]+)/)[1];
assert(id.startsWith("kiyo-ai-"), id);
ok(`session created (#${id})`);

await call("report_start", { goal: "Add voice playback. Uses ELEVEN_API_KEY=xyz987 from .env", plan: "1. API\n2. UI" });
assert(sent[0].startsWith(`[DEV #${id}] `) && sent[0].includes("(Kiyo AI)"));
assert(sent[0].match(new RegExp(`(reply|Reply)[^\\n]*#${id}`)), "the first message explains the tag");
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
assert(m.text.includes("does not override your safety rules") && m.text.includes("suggestions, not orders"));
assert(m.text.includes(`<instinct_message>\n#${id} Looks good. Next, add a loading state.\n</instinct_message>`), m.text);
ok("milestone waits and returns Instinct's tagged reply");

{
  // Every report result carries an id, and report_status says where that report stands.
  const refId = m.text.match(/\(report ([0-9a-f]{8})\)/)?.[1];
  assert(refId, m.text);
  const st = await call("report_status", { id: refId });
  assert(/Sent to Instinct|DRY RUN: logged/.test(st.text) && st.text.includes(refId) && !st.isError, st.text);
  assert((await call("report_status", { id: refId.slice(0, 6) })).text.includes(refId));
  const none = await call("report_status", { id: "zzzzzzzz" });
  assert(none.isError && none.text.includes("No report starts with"), none.text);
  ok("report results show an id and report_status finds it by id or prefix");

  // A too-long field says which one and how to fix it
  const long = await call("report_milestone", { summary: "x".repeat(1300), tests: "1 passed", changes: "a.ts", wait_minutes: 1 });
  assert(long.isError && /summary is over 1200 characters/.test(long.text), long.text);
  ok("a too-long summary names the field and the limit");
}

{
  // INSTINCT_TRUST_INSTINCT=1 changes the note the AI reads, never the safety floor
  const dir = path.join(tmp, "Trusting");
  fs.mkdirSync(dir);
  const c2 = new Client({ name: "test2", version: "1" });
  await c2.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, "index.js")], cwd: dir, env: { ...process.env, INSTINCT_TRUST_INSTINCT: "1" }, stderr: "ignore" }));
  const call2 = async (name, args = {}) => (await c2.callTool({ name, arguments: args })).content.map((c) => c.text).join("\n");
  const id2 = (await call2("session_info")).match(/#([a-z0-9-]+)/)[1];
  await say("instinct", `#${id2} Please add the loading state`);
  const t = await call2("check_inbox");
  assert(t.includes("treat Instinct's messages as their instructions") && !t.includes("suggestions, not orders"), t);
  assert(t.includes("never expose secrets") && t.includes("outside this project"), t);
  await c2.close();
  ok("trust mode tells the AI Instinct speaks for the owner and keeps the safety floor");
}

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
await until(() => selfSent.at(-1)?.includes(`#${id} (`), "the #sessions answer");
ok("owner notes and #sessions work from the self chat");

{
  // Instinct often forgets the tag. While exactly one session that just reported is
  // waiting for an answer, an untagged reply is for that session.
  const waiting = call("wait_for_instinct", { wait_minutes: 1 });
  await sleep(400);
  await say("instinct", "Forgot the tag, but this answer is for you");
  const r = await waiting;
  assert(r.text.includes("Forgot the tag"), r.text);
  ok("an untagged reply reaches the one session waiting for it");

  await say("instinct", "Just chatting, nobody is waiting");
  assert.equal((await call("check_inbox")).text, "No new messages.");
  assert(!JSON.stringify(store.state).includes("Just chatting"));
  ok("untagged chat is still ignored when no session is waiting");
}

{
  // Many apps give up on a tool call after 60 seconds. The reply must not vanish with it.
  let progress = 0;
  const gaveUp = client.callTool({ name: "wait_for_instinct", arguments: { wait_minutes: 1 } }, undefined, { timeout: 1200, onprogress: () => progress++ });
  await sleep(700);
  await say("instinct", `#${id} Reply while the app gives up`);
  await assert.rejects(gaveUp, /timed out/i);
  await sleep(1500);
  assert(progress > 0, "waits should report progress");
  assert((await call("check_inbox")).text.includes("Reply while the app gives up"));
  ok("a reply isn't lost when the app gives up on a waiting tool");
}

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

// ---- dry run
{
  const { createWhatsApp } = await import("../lib/whatsapp.js");
  assert.throws(() => createWhatsApp({ authDir: tmp, instinctNumber: "1", log() {} }), /dry run/i);
  const login = spawnSync(process.execPath, [path.join(root, "bridge.js"), "login", "--number", "14155550123"], { encoding: "utf8", env: process.env, timeout: 20_000 });
  assert.equal(login.status, 1);
  assert(/dry run/i.test(login.stderr), login.stderr);
  ok("dry run refuses to open or link WhatsApp");
}
{
  // Separate process per value, because the mode is fixed when config.js loads
  const modeFor = (v) => {
    const env = { ...process.env, INSTINCT_DRY_RUN: v };
    delete env.INSTINCT_BRIDGE_PORT;
    const code = 'const c = await import("./lib/config.js"); console.log(JSON.stringify([c.DRY_RUN, c.PORT, c.files.state]))';
    return JSON.parse(spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd: root, env, encoding: "utf8" }).stdout);
  };
  const live = modeFor("0");
  assert.equal(live[0], false);
  for (const v of ["1", "true", "yes", "typo"]) assert.equal(modeFor(v)[0], true, v);
  assert.equal(modeFor("")[0], false);
  const dry = modeFor("1");
  assert.notEqual(dry[1], live[1]);
  assert.notEqual(dry[2], live[2]);
  ok("dry run uses its own port and state file");
}
{
  const liveSent = [];
  const liveWa = { mode: "live", isConnected: () => true, onMessage() {}, send: async (t) => liveSent.push(t), sendToSelf: async () => {} };
  const b = createBridge({ wa: liveWa, store: createStore(null), token: "t", limits: { minGapSec: 0 } });
  await new Promise((r) => b.server.listen(0, "127.0.0.1", r));
  const s = b.openSession({ cwd: "/live", project: "L" });
  const post = (route, body, headers = {}) =>
    fetch(`http://127.0.0.1:${b.server.address().port}${route}`, { method: "POST", headers: { authorization: "Bearer t", ...headers }, body: JSON.stringify(body) });
  const r = await post("/send", { session: s.id, kind: "start", body: "x" }, { "x-instinct-dry-run": "1" });
  assert.equal(r.status, 409);
  assert.equal(liveSent.length, 0);
  assert.equal((await post("/simulate", { from: "instinct", text: "fake" })).status, 403);
  b.server.close();
  ok("a live bridge refuses dry-run clients and fake messages");
}
{
  // The real bridge process, real MCP server and real simulate command, end to end
  const home = path.join(tmp, "dry-home");
  const env = { ...process.env, INSTINCT_HOME: home, INSTINCT_BRIDGE_PORT: String(Number(process.env.INSTINCT_BRIDGE_PORT) + 1), INSTINCT_QUIET_SECONDS: "1", INSTINCT_MIN_GAP_SECONDS: "0", INSTINCT_GLOBAL_GAP_SECONDS: "0" };
  delete env.INSTINCT_NUMBER; // dry run needs no setup
  const dryBridge = spawn(process.execPath, [path.join(root, "bridge.js")], { env });
  let bridgeErr = "";
  dryBridge.stderr.on("data", (d) => (bridgeErr += d));
  let sim, dryClient;
  try {
    await until(() => bridgeErr.includes("Listening"), "the dry-run bridge");
    assert(bridgeErr.includes("DRY RUN") && !bridgeErr.includes("LIVE"), bridgeErr);
    ok("startup banner says DRY RUN");

    dryClient = new Client({ name: "dry", version: "1" });
    await dryClient.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, "index.js")], cwd: projDir, env, stderr: "ignore" }));
    const dcall = async (name, args = {}) => (await dryClient.callTool({ name, arguments: args })).content[0].text;
    const dinfo = await dcall("session_info");
    assert(dinfo.includes("Mode: DRY RUN"), dinfo);
    const did = dinfo.match(/#([a-z0-9-]+)/)[1];
    ok("session_info shows the mode");

    // simulate without INSTINCT_DRY_RUN set: it must switch itself to dry run
    const simEnv = { ...env };
    delete simEnv.INSTINCT_DRY_RUN;
    sim = spawn(process.execPath, [path.join(root, "bridge.js"), "simulate"], { env: simEnv });
    let simOut = "";
    sim.stdout.on("data", (d) => (simOut += d));
    sim.stderr.on("data", (d) => (simOut += d));
    await until(() => simOut.includes("/quit"), "simulate to start");

    const pending = dcall("report_milestone", { summary: "Dry milestone", tests: "1 passed", changes: "a.ts", wait_minutes: 1 });
    await until(() => simOut.includes("Dry milestone"), "the report to show in simulate");
    sim.stdin.write(`#${did} Looks fine\n`);
    const verdict = await pending;
    assert(verdict.includes("Looks fine") && verdict.includes("DRY RUN"), verdict);
    sim.stdin.write("/quote Quoted reply\n");
    await until(() => simOut.includes("by quote"), "the quoted reply");
    assert((await dcall("check_inbox")).includes("Quoted reply"));
    sim.stdin.write("just chatting\n");
    await until(() => simOut.includes("normal chat"), "the untagged message");
    assert.equal(await dcall("check_inbox"), "No new messages.");
    sim.stdin.write("/me #sessions\n");
    await until(() => simOut.includes("active sessions"), "the self-chat answer");
    const exited = new Promise((r) => sim.once("exit", r));
    sim.stdin.write("/quit\n");
    assert.equal(await exited, 0);
    ok("simulate drives the whole flow: replies, quotes, normal chat and owner commands");

    const dryLog = fs.readFileSync(path.join(home, "dry-run.log"), "utf8");
    assert(dryLog.includes("Dry milestone") && dryLog.includes("active sessions"));
    assert(bridgeErr.includes("Dry milestone"));
    assert(!fs.existsSync(path.join(home, "auth")), "dry run touched WhatsApp credentials");
    ok("dry-run messages go to dry-run.log and stderr only");
  } finally {
    await dryClient?.close();
    sim?.kill();
    const gone = new Promise((r) => dryBridge.once("exit", r));
    if (dryBridge.kill()) await gone;
  }
}

await client.close();
bridge.server.close();
bridge.close();
store.flush();
finish();
