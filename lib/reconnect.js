// Decides what to do when WhatsApp disconnects: try again later, or stop and wait for
// the owner. Pushing on after a warning sign is how numbers get banned.
const HOUR = 3_600_000;
const FIRST_WAIT = 5000;
const LONGEST_WAIT = 600_000;
const STABLE_MS = 60_000;

const CODES = {
  401: "loggedOut", 403: "forbidden", 408: "timedOut", 411: "multideviceMismatch", 428: "connectionClosed",
  440: "connectionReplaced", 500: "badSession", 503: "unavailableService", 515: "restartRequired",
};

const STOP = {
  401: "WhatsApp logged this device out",
  403: "WhatsApp refused access to this account (code 403). Open WhatsApp on your phone and look for a warning",
  411: "WhatsApp reported a linked-device problem (code 411)",
  440: "another program took over this WhatsApp link (code 440). Only run one bridge",
};

export const describeCode = (code) => `code ${code ?? "unknown"} (${CODES[code] ?? "no known reason"})`;

export function createReconnectPolicy({ maxPerHour = 10, maxBadSessions = 3, random = Math.random, now = Date.now } = {}) {
  let failures = [];
  let badSessions = [];
  let restarts = 0;
  let streak = 0;
  let openedAt = null;

  return {
    opened() {
      openedAt = now();
      restarts = 0;
    },

    /** Returns { wait: ms } or { stop: reason } */
    closed(code) {
      const t = now();
      if (openedAt !== null && t - openedAt >= STABLE_MS) streak = 0; // it was a good connection
      openedAt = null;
      if (STOP[code]) return { stop: STOP[code] };
      // WhatsApp asks for one restart right after linking. That's normal.
      if (code === 515 && restarts++ < 2) return { wait: 1000 };

      if (code === 500) {
        badSessions = [...badSessions.filter((x) => t - x < HOUR), t];
        if (badSessions.length >= maxBadSessions) return { stop: `WhatsApp reported a bad session ${badSessions.length} times within an hour` };
      }
      failures = [...failures.filter((x) => t - x < HOUR), t];
      if (failures.length > maxPerHour) return { stop: `the WhatsApp connection failed ${failures.length} times within an hour` };
      const base = Math.min(FIRST_WAIT * 2 ** streak++, LONGEST_WAIT);
      return { wait: Math.round(Math.min(base * (1 + random() * 0.3), LONGEST_WAIT)) };
    },

    reset() {
      failures = [];
      badSessions = [];
      streak = 0;
    },
  };
}
