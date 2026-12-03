// "instinct-bridge doctor": checks the setup. Only looks: it never starts a bridge,
// connects to WhatsApp, sends anything or changes a file.
import fs from "node:fs";
import path from "node:path";
import { AUTH_DIR, DRY_RUN, HOME_DIR, PORT, VERSION, files, instinctNumber, modeLabel, readJson } from "./config.js";
import { bridgeIfRunning } from "./client.js";
import { loadLimits } from "./limits.js";
import { lockHolder } from "./lock.js";
import { createPause } from "./pause.js";
import { othersWithAccess } from "./secure.js";

const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Prints the report. Returns false if something needs fixing. */
export async function doctor(print = console.log) {
  let good = true;
  const ok = (t) => print(`  ok    ${t}`);
  const note = (t) => print(`  note  ${t}`);
  const bad = (t) => ((good = false), print(`  FIX   ${t}`));

  print(`instinct-mcp ${VERSION}, Node ${process.version}, ${process.platform}`);
  print(`Folder: ${HOME_DIR}\n`);

  const major = Number(process.versions.node.split(".")[0]);
  if (major >= 20) ok("Node 20 or newer");
  else bad(`Node 20 or newer is needed, this is ${process.version}`);
  ok(`Mode: ${modeLabel(DRY_RUN ? "dry-run" : "live")}`);

  // The link to WhatsApp and Instinct's number
  const linked = Boolean(readJson(path.join(AUTH_DIR, "creds.json"), null)?.me);
  const number = instinctNumber();
  const missing = DRY_RUN ? note : bad;
  if (linked) ok("WhatsApp is linked");
  else missing(`WhatsApp isn't linked${DRY_RUN ? " (not needed for a dry run)" : '. Run "instinct-mcp login --number <Instinct\'s number>"'}`);
  if (/^\d{8,15}$/.test(number)) ok(`Instinct's number is set (ends in ${number.slice(-2)})`);
  else if (number) bad("Instinct's number looks wrong. Use digits only, with the country code");
  else missing(`Instinct's number isn't set${DRY_RUN ? " (not needed for a dry run)" : '. Run "instinct-mcp login --number <number>"'}`);

  // The bridge
  let bridge = null;
  try {
    bridge = fs.existsSync(files.token) ? await bridgeIfRunning() : null;
    if (!bridge) note("The bridge isn't running. Your AI app starts it when needed");
    else if (bridge.version !== VERSION) bad(`The running bridge is version ${bridge.version ?? "0.2.0 or older"}. Run "instinct-bridge stop"`);
    else if ((bridge.mode === "dry-run") !== DRY_RUN) bad(`The bridge on port ${PORT} is running in the other mode (${bridge.mode})`);
    else ok(`The bridge is running (process ${bridge.pid}, port ${PORT})`);
    if (bridge?.mode === "live") {
      if (bridge.whatsapp) ok("The bridge is connected to WhatsApp");
      else note("The bridge isn't connected to WhatsApp right now");
    }
  } catch (e) {
    bad(`Port ${PORT} is used by something else (${e.message}). Set INSTINCT_BRIDGE_PORT to another port`);
  }

  // The lock file
  const holder = fs.existsSync(files.lock) ? await lockHolder(files.lock) : null;
  if (holder && !bridge && holder.role !== "login") bad(`Another bridge holds the lock (process ${holder.pid}, port ${holder.port ?? "unknown"})`);
  else if (holder) ok(`Lock file: held by ${holder.role === "login" ? "a login" : "the bridge"} (process ${holder.pid})`);
  else if (fs.existsSync(files.lock)) note("Lock file: left over from a crash. The next start clears it");
  else ok("Lock file: free");

  // Pause and safety stop
  const pause = createPause(files.pause).get();
  if (pause.breaker) bad(`Safety stop since ${new Date(pause.breaker.at).toLocaleString()}: ${pause.breaker.reason}. Check WhatsApp on your phone, then run "instinct-bridge unpause"`);
  else ok("Safety stop: not triggered");
  if (pause.manual) note('Sending is paused. Run "instinct-bridge unpause" to continue');
  else if (!pause.breaker) ok("Sending is allowed");

  // Queue and limits
  const limits = loadLimits(process.env, bad);
  ok(
    `Limits: ${limits.maxPerHour} per hour, ${limits.maxPerDay} per day, ${limits.minGapSec}s between reports of one session, ` +
      `${limits.globalGapSec}s between any two messages, quiet hours ${limits.quietHours ? `${clock(limits.quietHours.from)}-${clock(limits.quietHours.to)}` : "off"}`
  );
  const q = fs.existsSync(files.queue) ? readJson(files.queue, null) : { items: [], sent: [] };
  if (!Array.isArray(q?.items) || !Array.isArray(q?.sent)) bad(`The queue file is damaged: ${files.queue}`);
  else {
    const n = (s) => q.items.filter((i) => i.status === s).length;
    const day = q.sent.filter((s) => Date.now() - s.at < 86_400_000).length;
    ok(`Queue: ${n("queued")} waiting, ${n("held")} waiting for your approval, ${day} sent in the last 24 hours`);
  }

  // Who can read the files
  for (const f of [HOME_DIR, files.token, files.config, AUTH_DIR]) {
    if (!fs.existsSync(f)) continue;
    try {
      const others = othersWithAccess(f);
      if (others.length) bad(`${f} can be opened by ${others.join(", ")}. Starting the bridge fixes this`);
      else ok(`Only you can open ${path.relative(HOME_DIR, f) || "the folder"}`);
    } catch (e) {
      bad(`Couldn't check who can open ${f}: ${e.message}`);
    }
  }

  print(good ? "\nEverything looks fine." : "\nSome things need fixing, see FIX above.");
  return good;
}
