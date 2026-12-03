// Makes ~/.instinct-mcp readable by your user account only. On macOS and Linux that's
// chmod. Windows ignores chmod, so there it's icacls.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const WINDOWS = process.platform === "win32";
const system32 = (exe) => path.join(process.env.SystemRoot || "C:\\Windows", "System32", exe);
const run = (exe, args) => spawnSync(system32(exe), args, { encoding: "utf8", windowsHide: true });

let cachedUser;
function windowsUser() {
  if (!cachedUser) {
    const m = (run("whoami.exe", ["/user", "/fo", "csv", "/nh"]).stdout || "").match(/"([^"]+)","(S-1-[\d-]+)"/);
    if (!m) throw new Error("couldn't find out the current Windows user");
    cachedUser = { name: m[1], sid: m[2] };
  }
  return cachedUser;
}

/** Restricts a file or folder (and what's in it) to the current user. Throws if it can't. */
export function restrict(target) {
  const isDir = fs.statSync(target).isDirectory();
  if (!WINDOWS) return fs.chmodSync(target, isDir ? 0o700 : 0o600);
  const { sid } = windowsUser();
  const r = run("icacls.exe", [target, "/inheritance:r", "/grant:r", `*${sid}:${isDir ? "(OI)(CI)" : ""}F`, "/q"]);
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || r.error?.message || "icacls failed").trim());
  // /inheritance:r only removes inherited entries. Remove anyone who was added by hand too.
  for (const who of othersWithAccess(target)) run("icacls.exe", [target, "/remove", who, "/q"]);
  const left = othersWithAccess(target);
  if (left.length) throw new Error(`still open to ${left.join(", ")}`);
}

/** Who else can open it. An empty list is what we want. */
export function othersWithAccess(target) {
  if (!WINDOWS) {
    const mode = fs.statSync(target).mode & 0o077;
    return mode ? [`group or other users (mode ${(fs.statSync(target).mode & 0o777).toString(8)})`] : [];
  }
  const r = run("icacls.exe", [target]);
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || "icacls failed").trim());
  const me = windowsUser().name.toLowerCase();
  return r.stdout
    .replace(target, "")
    .split(/\r?\n/)
    .map((l) => l.trim().match(/^(.+?):(?:\([^)]*\))+$/)?.[1])
    .filter((name) => name && name.toLowerCase() !== me);
}

/** Restricts everything sensitive. Returns a list of problems, empty when all is well. */
export function secureAll(targets) {
  const problems = [];
  for (const t of targets) {
    if (!fs.existsSync(t)) continue;
    try {
      if (othersWithAccess(t).length) restrict(t);
    } catch (e) {
      problems.push(`${t}: ${e.message}`);
    }
  }
  return problems;
}
