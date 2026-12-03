// Stand-in for lib/whatsapp.js when INSTINCT_DRY_RUN is on. Same interface, but it
// never opens a connection: messages go to dry-run.log and stderr.
import fs from "node:fs";

const MAX_OUTBOX = 200;

export function createDryRun({ logFile, log }) {
  const outbox = []; // recent messages, shown by "instinct-bridge simulate"
  const run = Date.now().toString(36); // keeps message ids unique across restarts
  let n = 0;
  let handler = () => {};

  async function record(to, text, waId = `DRY-${run}-${n + 1}`) {
    const entry = { n: ++n, to, text, waId, at: Date.now() };
    outbox.push(entry);
    if (outbox.length > MAX_OUTBOX) outbox.shift();
    fs.appendFileSync(logFile, `--- ${new Date(entry.at).toISOString()} to ${to}\n${text}\n\n`, { mode: 0o600 });
    log(`DRY RUN, not sent. To ${to}:\n${text}`);
    return entry.waId;
  }

  return {
    mode: "dry-run",
    connect: async () => {},
    isStopped: () => false,
    hold: () => {},
    ready: Promise.resolve(),
    isConnected: () => false,
    onMessage: (cb) => (handler = cb),
    send: (text, id) => record("instinct", text, id),
    sendToSelf: (text, id) => record("self", text, id),

    // For "instinct-bridge simulate"
    receive: (evt) => handler(evt),
    outboxAfter: (after) => outbox.filter((m) => m.n > after),
    lastReportId: () => outbox.findLast((m) => m.to === "instinct")?.waId ?? null,
  };
}
