// Strips secrets and personal paths from anything sent to WhatsApp. No filter is perfect,
// so there are two steps: redact() removes what it recognises, then suspicious() looks at
// what's left, and the report is refused if it still looks like it contains a secret.
import os from "node:os";

const SECRET_WORD = "(?:api[ _-]?key|access[ _-]?key|secret|token|password|passwd|passphrase|pwd|credentials?|private[ _-]?key|client[ _-]?secret|auth)";

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private key removed]"],
  // Known key formats
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[key removed]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, "[key removed]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[key removed]"],
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, "[key removed]"],
  [/\bnpm_[A-Za-z0-9]{30,}/g, "[key removed]"],
  [/\bhf_[A-Za-z0-9]{30,}/g, "[key removed]"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, "[key removed]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[key removed]"],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, "[key removed]"],
  [/\bxox[abeprs]-[A-Za-z0-9-]{10,}/g, "[key removed]"],
  [/https:\/\/hooks\.slack\.com\/\S+/gi, "[webhook removed]"],
  [/https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\S+/gi, "[webhook removed]"],
  [/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g, "[key removed]"], // Telegram bots
  [/\b(?:sk|pk|rk|whsec)_(?:(?:live|test)_)?[A-Za-z0-9]{10,}/g, "[key removed]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]{5,})?/g, "[token removed]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, "$1 [removed]"],
  // Connection strings
  [/\b(?:jdbc:)?(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|clickhouse|nats|ldaps?|smtps?|ftps?|sftp):\/\/[^\s"'`<>]+/gi, "[connection string removed]"],
  [/\b(?:Server|Data Source|Host|AccountName|DefaultEndpointsProtocol|Endpoint)\s*=[^;\n]+;[^\n]*(?:Password|Pwd|AccountKey|SharedAccessKey)\s*=[^\n]*/gi, "[connection string removed]"],
  // user:password@ inside other URLs
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s@/]*:[^\s@/]+@/gi, "$1[credentials removed]@"],
  [/([?&](?:[\w-]*(?:key|token|secret|signature|sig|password|auth|code))=)[^&\s"'`]+/gi, "$1[removed]"],
  // Two or more NAME=value lines in a row: an .env file
  [/(?:^[ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]*=[ \t]*\S.*(?:\n|$)){2,}/gm, (block) => block.replace(/^([ \t]*(?:export[ \t]+)?[A-Za-z_][A-Za-z0-9_]*[ \t]*=).*$/gm, "$1[removed]")],
  // ENV_STYLE_SECRET=value, db_password=value
  [/\b([A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|CREDENTIAL)[A-Z0-9_]*)\s*[=:]\s*["']?[^\s"']+["']?/g, "$1=[removed]"],
  [new RegExp(String.raw`\b([\w-]*${SECRET_WORD}[\w-]*)\s*=\s*["']?[^\s"']+["']?`, "gi"), "$1=[removed]"],
  // "apiKey": "value" style
  [new RegExp(String.raw`(["']?[\w-]*${SECRET_WORD}["']?\s*:\s*)(["'])[^"'\n]+\2`, "gi"), '$1"[removed]"'],
  // Private networks
  [/(?<![\d.])(?:10\.\d{1,3}|192\.168|169\.254|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.\d{1,3}\.\d{1,3}(?![\d.]*\d)(?::\d+)?/g, "[private address removed]"],
  [/(?<![\w:])f[cd][0-9a-f]{2}:[0-9a-f:]{2,}/gi, "[private address removed]"],
  [/(?<![\w.\\-])(?<![^/]\/)[a-z0-9][\w-]*(?:\.[\w-]+)*\.(?:local|internal|intranet|lan|corp|localdomain)(?![\w(-]|\.\w)(?::\d+)?/gi, "[private address removed]"],
];

// ---------- long random-looking text ----------

function entropy(s) {
  const n = {};
  for (const c of s) n[c] = (n[c] || 0) + 1;
  return -Object.values(n).reduce((sum, k) => sum + (k / s.length) * Math.log2(k / s.length), 0);
}

/**
 * Names and paths split into readable pieces (get, File, Data) of about 4 to 5 characters.
 * Random text splits into fragments of about 2.
 */
function pieceLength(s) {
  const pieces = s.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g) || [s];
  return pieces.join("").length / pieces.length;
}

function looksRandom(s, minLength = 18) {
  const plain = s.replace(/[^A-Za-z0-9]/g, "");
  if (/^[0-9a-f]{32,}$/i.test(plain) && /[0-9]/.test(plain) && /[a-f]/i.test(plain)) return true; // hex keys and full hashes
  if (plain.length < minLength || !/[A-Za-z]/.test(plain) || entropy(plain) < 3.2) return false;
  if (plain.length >= 30 && !/[-_/]/.test(s) && entropy(plain) >= 4.35) return true; // long names repeat letters more than this
  const oneCase = !/[a-z]/.test(plain) || !/[A-Z]/.test(plain);
  if (oneCase) return plain.length >= 20 && (plain.match(/[0-9]+/g) || []).length >= 3 && pieceLength(s) < 3.6;
  return pieceLength(s) < (plain.length >= 28 ? 2.9 : 2.7);
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const CANDIDATE = /[A-Za-z0-9+/_=-]{20,}/g;

// The whole thing, or one part of a path
const hasRandomPart = (text, minLength) => looksRandom(text, minLength) || text.split(/[/=]/).some((part) => looksRandom(part, minLength));

// ---------- the two steps ----------

const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g;

export function redact(text) {
  let out = String(text ?? "").replace(/\r\n?/g, "\n").replace(INVISIBLE, "");
  for (const [re, sub] of RULES) out = out.replace(re, sub);
  out = out.replace(UUID, "[id removed]").replace(CANDIDATE, (m) => (hasRandomPart(m) ? "[token removed]" : m));
  const home = os.homedir();
  if (home && home.length > 3) out = out.split(home).join("~");
  return out
    .replace(/(?:\/Users|\/home)\/[^/\s]+/g, "~")
    .replace(/[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s]+/gi, "~");
}

/** Looks at redacted text. Returns why it still seems to hold a secret, or null. */
export function suspicious(text) {
  const t = String(text);
  if (/PRIVATE KEY/.test(t.replace("[private key removed]", ""))) return "it contains part of a private key";
  // "the password is hunter2!" or "token: abc123"
  const said = new RegExp(String.raw`\b${SECRET_WORD}s?\b["'\`]?\s*(?:is|are|was|=|:|->|=>)\s*["'\`]?([^\s"'\`]{6,})`, "gi");
  for (const m of t.matchAll(said)) {
    const value = m[1].replace(/[.,;:!?)]+$/, "");
    if (!value.startsWith("[") && /\d|[^\w.\-/]/.test(value) && /[A-Za-z]/.test(value)) return "a word like password or token is followed by what looks like its value";
  }
  for (const [word] of t.matchAll(/[A-Za-z0-9+/_=-]{14,}/g)) {
    if (hasRandomPart(word, 16)) return "it contains a long random-looking string";
  }
  // A key split up with spaces or line breaks
  for (const [run] of t.matchAll(/(?:\b[A-Za-z0-9+/]{4,12}\b[ \n]+){4,}[A-Za-z0-9+/]{4,12}\b/g)) {
    const parts = run.split(/\s+/);
    const odd = parts.filter((p) => /\d/.test(p) && /[A-Za-z]/.test(p) && pieceLength(p) < 2.1);
    if (odd.length >= 4 && odd.length / parts.length > 0.7) return "it looks like a key split into pieces";
  }
  return null;
}

// ---------- shape ----------

/** Cuts at the end of a line or sentence where possible. */
export function clip(text, max) {
  const t = String(text ?? "").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 12);
  const end = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(". ") + 1, cut.lastIndexOf(" ", max - 12) - 20);
  return `${cut.slice(0, end > max / 2 ? end : undefined).trimEnd()} (trimmed)`;
}

export function prepareOutgoing(text, maxChars = 1000) {
  const tidy = redact(text).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n");
  return clip(tidy, maxChars);
}
