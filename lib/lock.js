// Only one process may use the WhatsApp link. Two at once would keep kicking each other
// off, which looks bad to WhatsApp. The port check alone misses a second bridge on
// another port, so there's a lock file as well.
import fs from "node:fs";
import net from "node:net";
import { readJson } from "./config.js";

const STARTING_MS = 30_000;
const LOGIN_MS = 3_600_000;

export function portInUse(port) {
  return new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1");
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM"; // exists, but belongs to someone else
  }
}

/** Who holds the lock, or null if it's free or left over from a crash. */
export async function lockHolder(file) {
  const l = readJson(file, null);
  if (!l) {
    // Being written right now, or damaged
    const age = Date.now() - (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    return age < 2000 ? { pid: "unknown", role: "bridge" } : null;
  }
  if (!alive(l.pid)) return null;
  // The process id may have been reused by some other program since a crash
  const age = Date.now() - l.at;
  if (l.role === "bridge" && age > STARTING_MS && !(await portInUse(l.port))) return null;
  if (l.role === "login" && age > LOGIN_MS) return null;
  return l;
}

/** Takes the lock. Returns { ok: true, release } or { ok: false, holder }. */
export async function takeLock(file, { role, port = null }) {
  const mine = { pid: process.pid, role, port, at: Date.now() };
  for (let i = 0; i < 3; i++) {
    try {
      fs.writeFileSync(file, JSON.stringify(mine), { flag: "wx", mode: 0o600 });
      await new Promise((r) => setTimeout(r, 50)); // someone clearing an old lock could have replaced ours
      const now = readJson(file, null);
      if (now?.pid !== mine.pid) return { ok: false, holder: now };
      const release = () => {
        if (readJson(file, null)?.pid === mine.pid) fs.rmSync(file, { force: true });
      };
      process.on("exit", release);
      return { ok: true, release };
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const holder = await lockHolder(file);
      if (holder) return { ok: false, holder };
      fs.rmSync(file, { force: true });
    }
  }
  return { ok: false, holder: await lockHolder(file) };
}
