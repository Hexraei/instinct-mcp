// Strips secrets and personal paths from anything sent to WhatsApp.
import os from "node:os";

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private key removed]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[key removed]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, "[key removed]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[key removed]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[key removed]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[key removed]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[key removed]"],
  [/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g, "[key removed]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, "[token removed]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1 [removed]"],
  // ENV_STYLE_SECRET=value
  [/\b([A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|CREDENTIAL)[A-Z0-9_]*)\s*[=:]\s*["']?[^\s"']+["']?/g, "$1=[removed]"],
  // "apiKey": "value" style
  [/(["']?(?:api[_-]?key|secret|token|password|passwd|client[_-]?secret)["']?\s*:\s*)["'][^"']+["']/gi, '$1"[removed]"'],
  // user:password@ inside URLs
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s:@/]+:[^\s@/]+@/gi, "$1[credentials removed]@"],
];

export function redact(text) {
  let out = String(text ?? "");
  for (const [re, sub] of RULES) out = out.replace(re, sub);
  const home = os.homedir();
  if (home && home.length > 3) out = out.split(home).join("~");
  out = out
    .replace(/(?:\/Users|\/home)\/[^/\s]+/g, "~")
    .replace(/[A-Za-z]:\\Users\\[^\\\s]+/g, "~");
  return out;
}

/** Cuts at the end of a line or sentence where possible. */
export function clip(text, max) {
  const t = String(text ?? "").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 12);
  const end = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(". ") + 1, cut.lastIndexOf(" ", max - 12) - 20);
  return `${cut.slice(0, end > max / 2 ? end : undefined).trimEnd()} (trimmed)`;
}

export function prepareOutgoing(text, maxChars = 1000) {
  const tidy = redact(text).replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
  return clip(tidy, maxChars);
}
