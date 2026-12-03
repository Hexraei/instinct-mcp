// Checks before an overnight run, and the summary after it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const run = (cwd, args) => spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
const out = (cwd, args) => (run(cwd, args).stdout || "").trim();

export const isDirty = (cwd) => out(cwd, ["status", "--porcelain"]) !== "";

/**
 * Remotes this machine could probably push to without asking you, each with the reason.
 * Looks at configuration only and never reads a password.
 */
export function pushableRemotes(cwd, { home = os.homedir(), env = process.env } = {}) {
  const found = [];
  for (const name of out(cwd, ["remote"]).split(/\s+/).filter(Boolean)) {
    for (const url of out(cwd, ["remote", "get-url", "--push", "--all", name]).split("\n").filter(Boolean)) {
      if (/^https?:\/\//i.test(url)) {
        if (/^https?:\/\/[^/@]+@/i.test(url) && /^https?:\/\/[^/@]*:[^/@]+@/i.test(url)) found.push(`${name}: a password or token is saved in its address`);
        else {
          const helpers = out(cwd, ["config", "--get-urlmatch", "credential.helper", url]) || out(cwd, ["config", "--get-all", "credential.helper"]);
          if (helpers) found.push(`${name}: git has a credential helper that may have your login saved`);
          else if (fs.existsSync(path.join(home, ".netrc")) || fs.existsSync(path.join(home, "_netrc"))) found.push(`${name}: there's a .netrc file that may hold your login`);
        }
      } else if (/^ssh:\/\//i.test(url) || /^[^/\\:]{2,}:/.test(url)) {
        const keys = fs.existsSync(path.join(home, ".ssh")) && fs.readdirSync(path.join(home, ".ssh")).some((f) => /^id_(?!.*\.pub$)/.test(f));
        if (keys || env.SSH_AUTH_SOCK) found.push(`${name}: you have an SSH key that may be able to push`);
      }
    }
  }
  return found;
}

const quote = (t) => t.split("\n").map((l) => `> ${l}`).join("\n");
const time = (at) => new Date(at).toLocaleString();

export function buildSummary({ project, sessionId, branch, startedAt, endedAt, reason, commits, uncommitted, messages }) {
  const reports = messages.filter((m) => m.from === "claude");
  const replies = messages.filter((m) => m.from !== "claude");
  return [
    `# Overnight run: ${project}`,
    "",
    `- Session: #${sessionId}`,
    `- Branch: ${branch}`,
    `- Started: ${time(startedAt)}`,
    `- Ended: ${time(endedAt)} (${reason})`,
    `- Nothing was pushed by the runner. Check with: git log ${branch}`,
    ...(uncommitted ? ["- There are uncommitted changes in the folder."] : []),
    "",
    `## Commits (${commits.length})`,
    "",
    ...(commits.length ? commits.map((c) => `- ${c}`) : ["None."]),
    "",
    `## Reports (${reports.length})`,
    "",
    ...(reports.length ? reports.flatMap((m) => [`### ${time(m.at)}, ${m.via} (${m.status})`, "", quote(m.text), ""]) : ["None.", ""]),
    `## Replies received (${replies.length})`,
    "",
    ...(replies.length ? replies.flatMap((m) => [`### ${time(m.at)}, ${m.from === "owner" ? "you" : "Instinct"}`, "", quote(m.text), ""]) : ["None.", ""]),
  ].join("\n");
}
