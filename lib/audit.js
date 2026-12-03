// A record of what went in and out, without the text itself: one JSON object per line.
// Your normal WhatsApp messages never get here at all.
import crypto from "node:crypto";
import fs from "node:fs";

const MAX_BYTES = 5 * 1024 * 1024;
const KEEP = 5;

export function createAudit(file, { maxBytes = MAX_BYTES, log = () => {} } = {}) {
  function rotate() {
    fs.rmSync(`${file}.${KEEP}`, { force: true });
    for (let i = KEEP - 1; i >= 1; i--) if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    fs.renameSync(file, `${file}.1`);
  }

  /** direction: "out" or "in". event: queued, sent, failed, received, approved... */
  return function audit({ session = null, direction, type, event, text }) {
    if (!file) return;
    const line = JSON.stringify({
      at: new Date().toISOString(),
      session,
      direction,
      type,
      event,
      length: text === undefined ? undefined : text.length,
      sha256: text === undefined ? undefined : crypto.createHash("sha256").update(text).digest("hex"),
    });
    try {
      const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size && size + line.length + 1 > maxBytes) rotate();
      fs.appendFileSync(file, `${line}\n`, { mode: 0o600 });
    } catch (e) {
      log("Couldn't write the audit log:", e.message);
    }
  };
}
