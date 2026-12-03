// Shared by every test file. Import it first: it makes sure nothing can reach real
// WhatsApp or your real ~/.instinct-mcp folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "instinct-test-"));
for (const k of Object.keys(process.env)) if (k.startsWith("INSTINCT_")) delete process.env[k];
process.env.INSTINCT_DRY_RUN = "1";
process.env.INSTINCT_HOME = path.join(tmp, "home");
process.env.INSTINCT_BRIDGE_PORT = String(40000 + Math.floor(Math.random() * 20000));
process.env.INSTINCT_NUMBER = "14155550123";

let passed = 0;
export const ok = (name) => (passed++, console.log("  ok", name));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, what, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

export function finish() {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  console.log(`\n${passed} checks passed`);
  process.exit(0);
}

/** A stand-in for lib/whatsapp.js that records what would be sent. */
export function fakeWhatsApp(extra = {}) {
  const wa = {
    mode: "live", // behaves like the real one, but nothing here can connect
    online: true,
    sent: [],
    isConnected: () => wa.online,
    onMessage: (cb) => (wa.incoming = cb),
    send: async (text, id) => (wa.sent.push({ to: "instinct", text, id, at: Date.now() }), id),
    sendToSelf: async (text, id) => (wa.sent.push({ to: "self", text, id, at: Date.now() }), id),
    ...extra,
  };
  return wa;
}
