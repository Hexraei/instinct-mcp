// Keeps WhatsApp encryption keys out of the log. libsignal passes whole session
// objects, private keys included, to console.*, and the bridge's output goes to
// bridge.log. Text still prints; objects never do.
const safe = (a) => {
  if (a instanceof Error) return a.stack || a.message;
  return (typeof a === "object" && a !== null) || typeof a === "function" ? "[object hidden]" : a;
};

let installed = false;

export function hideObjectsInConsole() {
  if (installed) return;
  installed = true;
  for (const level of ["log", "info", "warn", "error", "debug", "trace"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => original(...args.map(safe));
  }
  console.dir = () => {};
}
