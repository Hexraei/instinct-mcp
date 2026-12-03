// The kill switch. Kept in its own small file so "instinct-bridge pause" works even when
// the bridge is stuck or not running. The bridge reads it again right before every send.
import fs from "node:fs";
import { writeJsonAtomic } from "./config.js";

export function createPause(file) {
  let memory = {}; // used when there is no file (tests)

  function read() {
    if (!file) return memory;
    let raw;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (e.code === "ENOENT") return {};
      return { manual: { at: Date.now() }, unreadable: true };
    }
    try {
      return JSON.parse(raw) || {};
    } catch {
      return { manual: { at: Date.now() }, unreadable: true }; // can't tell: stay paused
    }
  }

  const write = (next) => (file ? writeJsonAtomic(file, next) : (memory = next));

  return {
    /** { paused, reason, manual, breaker } */
    get() {
      const s = read();
      const reason = s.unreadable
        ? "the pause file can't be read"
        : [s.breaker && `safety stop: ${s.breaker.reason}`, s.manual && "paused by the owner"].filter(Boolean).join("; ");
      return { paused: Boolean(s.manual || s.breaker), reason, manual: s.manual || null, breaker: s.breaker || null };
    },
    pause() {
      const { breaker } = read();
      write({ breaker, manual: { at: Date.now() } });
    },
    /** offline: also stay disconnected from WhatsApp until someone unpauses */
    trip(reason, { offline = false } = {}) {
      const { manual, breaker } = read();
      write({ manual, breaker: { at: breaker?.at ?? Date.now(), reason: breaker?.reason ?? reason, offline: offline || Boolean(breaker?.offline) } });
    },
    clear() {
      write({});
    },
  };
}
