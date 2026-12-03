// Keeps WhatsApp encryption keys out of everything this process prints.
// libsignal passes whole session objects, private keys included, to console.*, and
// the bridge's output ends up in bridge.log. Every entry point imports this first.
//
//  1. console.* never prints objects, only text.
//  2. stdout and stderr are filtered for key material, whoever writes to them.
//  3. Crashes print a stack trace only. Node would also dump the error's properties.

const KEY_NAMES =
  "privKey|privateKey|pubKey|rootKey|baseKey|chainKey|remoteIdentityKey|lastRemoteEphemeralKey|ephemeralKeyPair|" +
  "noiseKey|pairingEphemeralKeyPair|signedIdentityKey|signedPreKey|advSecretKey|identityKey|senderSigningKey|senderChainKey|encKey|macKey";

// A quote, possibly escaped because the JSON sits inside another JSON string
const Q = String.raw`\\*["']`;

// Replacements never add or remove quotes or backslashes, so JSON (the MCP protocol
// on stdout) stays valid.
const RULES = [
  // <Buffer 9f 47 ...>
  [/<(Buffer|SlowBuffer)(?: [0-9a-f]{2})+[^>]*>/g, "<$1 hidden>"],
  // Uint8Array(32) [ 1, 2, ... ]
  [/((?:Uint8Array|Buffer)\(\d+\) \[)[\d,\s]+(?:\.\.\. \d+ more items?\s*)?\]/g, "$1hidden]"],
  // {"type":"Buffer","data":[1,2]} and {"type":"Buffer","data":"base64"}
  [new RegExp(String.raw`(${Q}type${Q}\s*:\s*${Q}Buffer${Q}\s*,\s*${Q}data${Q}\s*:\s*)\[[\d,\s]*\]`, "g"), "$1[]"],
  [new RegExp(String.raw`(${Q}type${Q}\s*:\s*${Q}Buffer${Q}\s*,\s*${Q}data${Q}\s*:\s*${Q})[A-Za-z0-9+/=]+`, "g"), "$1hidden"],
  // rootKey: 'base64...'
  [new RegExp(String.raw`((?:${KEY_NAMES})(?:${Q})?[\s:=]+(?:${Q})?)[A-Za-z0-9+/_=-]{16,}`, "g"), "$1hidden"],
];

export function scrub(text) {
  let out = text;
  for (const [re, sub] of RULES) out = out.replace(re, sub);
  return out;
}

const plain = (a) => {
  if (a instanceof Error) return a.stack || a.message;
  return (typeof a === "object" && a !== null) || typeof a === "function" ? "[object hidden]" : a;
};

function filterStream(stream) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, encoding, cb) => {
    if (typeof chunk === "string") return write(scrub(chunk), encoding, cb);
    // latin1 maps every byte to one character and back, so other bytes are untouched
    const raw = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("latin1");
    return write(Buffer.from(scrub(raw), "latin1"), encoding, cb);
  };
}

const INSTALLED = Symbol.for("instinct-mcp.quiet");
if (!process[INSTALLED]) {
  process[INSTALLED] = true;
  for (const level of ["log", "info", "warn", "error", "debug", "trace"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => original(...args.map(plain));
  }
  console.dir = console.table = () => {};
  filterStream(process.stdout);
  filterStream(process.stderr);
  const crash = (e) => {
    process.stderr.write(`Crashed: ${plain(e)}\n`);
    process.exit(1);
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
}
