// The MCP tools, the command line, and the package as a stranger would install it.
import { finish, ok, root, tmp, until } from "./helper.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crossSpawn from "cross-spawn";
import Ajv from "ajv";
import addFormats from "ajv-formats";

const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const env = { ...process.env, INSTINCT_GLOBAL_GAP_SECONDS: "0", INSTINCT_MIN_GAP_SECONDS: "0", INSTINCT_QUIET_SECONDS: "1" };
delete env.INSTINCT_NUMBER;
const node = (args, opts = {}) => spawnSync(process.execPath, args, { encoding: "utf8", env, timeout: 60_000, ...opts });
const bridge = (...args) => node([path.join(root, "bridge.js"), ...args]);

// ---- metadata
{
  const server = JSON.parse(fs.readFileSync(path.join(root, "server.json"), "utf8"));
  const schema = JSON.parse(fs.readFileSync(path.join(root, "test/server.schema.json"), "utf8"));
  assert.equal(server.$schema, schema.$id);
  const ajv = new Ajv.default({ strict: false, allErrors: true });
  addFormats.default(ajv);
  const valid = ajv.compile(schema);
  assert(valid(server), JSON.stringify(valid.errors, null, 1));
  assert(server.description.length <= 100);
  assert.equal(server.name, pkg.mcpName);
  assert.deepEqual([server.version, server.packages[0].version, server.packages[0].identifier], [pkg.version, pkg.version, pkg.name]);
  assert(pkg.engines.node === ">=20");
  assert(fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8").includes(`## ${pkg.version}`));
  ok("server.json follows the official schema and matches package.json");
}

// ---- tools
async function tryServer(command, args, cwd, what) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StdioClientTransport({ command, args, cwd, env, stderr: "ignore" }));
  const call = async (name, a = {}) => {
    const r = await c.callTool({ name, arguments: a });
    return { text: r.content[0].text, isError: Boolean(r.isError) };
  };
  try {
    assert.equal(c.getServerVersion().version, pkg.version);
    assert(c.getInstructions().includes("session_info"));
    const { tools } = await c.listTools();
    assert.equal(tools.length, 9);
    for (const t of tools) {
      assert(t.title && t.description.length > 60, t.name);
      assert.equal(t.annotations.destructiveHint, false, t.name);
      assert.equal(typeof t.annotations.openWorldHint, "boolean", t.name);
      for (const [k, p] of Object.entries(t.inputSchema.properties ?? {})) assert(p.description, `${t.name}.${k} needs a description`);
    }
    const hint = (h) => tools.filter((t) => t.annotations[h]).map((t) => t.name).sort();
    assert.deepEqual(hint("readOnlyHint"), ["check_inbox", "report_status", "session_info", "wait_for_instinct"]);
    assert(hint("openWorldHint").includes("report_start") && !hint("openWorldHint").includes("session_info"));

    const info = await call("session_info");
    assert(info.text.includes("Mode: DRY RUN") && info.text.includes("Sending: allowed"), info.text);
    for (const [name, a] of [["report_start", { goal: "Try it" }], ["new_session", {}], ["report_done", { summary: "Tried it" }], ["check_inbox", {}]]) {
      const r = await call(name, a);
      assert(!r.isError, `${name}: ${r.text}`);
    }
    assert.equal(bridge("pause").status, 0);
    const paused = await call("report_blocked", { question: "Which one?", options: ["a", "b"] });
    assert(paused.text.includes("NOT SENT") && paused.text.includes("paused by the owner"), paused.text);
    assert((await call("session_info")).text.includes("Sending: PAUSED"));
    assert((await call("check_inbox")).text.includes("Sending is paused"));
    bridge("unpause");
    const refused = await call("report_start", { goal: "Use the password hunter2!x: password is hunter2!x" });
    assert(refused.isError && refused.text.includes("looks like it contains a secret"), refused.text);
    assert((await call("report_start", {})).isError, "bad input is reported, not a crash");
  } finally {
    await c.close();
  }
  ok(`every tool lists, runs and explains itself (${what})`);
}
await tryServer(process.execPath, [path.join(root, "index.js")], tmp, "from source");

// ---- doctor and stop
{
  const before = fs.readdirSync(process.env.INSTINCT_HOME).sort();
  const d = bridge("doctor");
  assert.equal(d.status, 0, d.stdout + d.stderr);
  for (const s of ["DRY RUN", "bridge is running", "Lock file: held by the bridge", "Safety stop: not triggered", "15 per hour, 60 per day", "Queue:", "Only you can open token"]) assert(d.stdout.includes(s), `${s}\n${d.stdout}`);
  assert.deepEqual(fs.readdirSync(process.env.INSTINCT_HOME).sort(), before, "doctor must not change anything");
  assert.match(bridge("stop").stdout, /Stopped the dry-run bridge/);
  await until(() => bridge("stop").stdout.includes("No bridge is running"), "the bridge to stop");

  const live = node([path.join(root, "index.js"), "doctor"], { env: { ...env, INSTINCT_DRY_RUN: "0", INSTINCT_HOME: path.join(tmp, "nothing-here") } });
  assert.equal(live.status, 1);
  assert(live.stdout.includes("LIVE") && live.stdout.includes("WhatsApp isn't linked") && live.stdout.includes("number isn't set"), live.stdout);
  assert(!fs.existsSync(path.join(tmp, "nothing-here")), "doctor must not create the folder");

  fs.writeFileSync(path.join(process.env.INSTINCT_HOME, "dry-run-pause.json"), JSON.stringify({ breaker: { at: Date.now(), reason: "code 403" } }));
  const tripped = bridge("doctor");
  assert(tripped.status === 1 && tripped.stdout.includes("Safety stop since") && tripped.stdout.includes("code 403"), tripped.stdout);
  bridge("unpause");
  ok("doctor reports problems without touching anything, and stop stops the bridge");
}

// ---- the package, installed somewhere else
{
  const npm = (args, cwd) => {
    const r = crossSpawn.sync("npm", args, { cwd, encoding: "utf8", env: process.env });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const [packed] = JSON.parse(npm(["pack", "--json", "--pack-destination", tmp], root));
  const names = packed.files.map((f) => f.path).sort();
  for (const n of names) assert(/^(index|bridge|overnight)\.js$|^lib\/[\w-]+\.js$|^(README|CHANGELOG)\.md$|^LICENSE$|^package\.json$/.test(n), `${n} shouldn't be published`);
  for (const f of fs.readdirSync(path.join(root, "lib"))) assert(names.includes(`lib/${f}`), `lib/${f} is missing from the package`);
  ok(`the npm package has runtime files only (${names.length} files)`);

  const prefix = path.join(tmp, "global");
  fs.mkdirSync(prefix);
  npm(["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund", "--prefer-offline", path.join(tmp, packed.filename)], tmp);
  const bin = process.platform === "win32" ? prefix : path.join(prefix, "bin");
  const run = (name, ...args) => crossSpawn.sync(path.join(bin, name), args, { cwd: tmp, encoding: "utf8", env, timeout: 60_000 });
  assert(run("instinct-mcp", "--version").stderr.includes(pkg.version));
  assert.equal(run("instinct-mcp", "nonsense").status, 1);
  assert(run("instinct-bridge", "--help").stderr.includes("simulate"));
  assert(run("instinct-overnight", "--help").stderr.includes("--max-reports"));
  assert.equal(run("instinct-bridge", "doctor").status, 0);
  assert(run("instinct-mcp", "login", "--number", "14155550123").stderr.includes("never connects to WhatsApp"));
  const where = path.join(tmp, "someproject");
  fs.mkdirSync(where);
  try {
    if (process.platform === "win32") await tryServer("cmd.exe", ["/c", path.join(bin, "instinct-mcp.cmd")], where, "installed package");
    else await tryServer(path.join(bin, "instinct-mcp"), [], where, "installed package");
  } finally {
    run("instinct-bridge", "stop");
    await until(() => bridge("stop").stdout.includes("No bridge is running"), "the bridge to stop");
  }
}

finish();
