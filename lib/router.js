// Decides which local session a message from Instinct belongs to.
const TAG_RE = /#([a-z0-9][a-z0-9-]{2,40})/gi;

// A few wordings each, so the chat doesn't fill up with identical lines
export const LABELS = {
  start: ["Starting work", "Getting started", "Beginning work"],
  milestone: ["Milestone ready for review", "Ready for your review", "Please review this step"],
  blocked: ["Need a decision", "Question for you", "Waiting on a decision"],
  done: ["Work finished", "All done", "Finished"],
  notice: ["Notice", "Heads-up"],
};
const ASKS_FOR_REPLY = ["milestone", "blocked"];
const pick = (list, random) => list[Math.floor(random() * list.length)];
export const FINAL_KINDS = ["done", "notice"];

/** The reply hint is only added when an answer is wanted, or for a session's first message. */
export function formatOutgoing(sessionId, project, kind, body, { first = false, random = Math.random } = {}) {
  const head = `[DEV #${sessionId}] ${pick(LABELS[kind], random)} (${project})`;
  const hint = pick([`(Reply starting with #${sessionId})`, `Please start your reply with #${sessionId}`, `(Tag your reply #${sessionId})`], random);
  return `${head}\n\n${body}${first || ASKS_FOR_REPLY.includes(kind) ? `\n\n${hint}` : ""}`;
}

/**
 * Returns { session, via } or null.
 * 1. A #tag naming a known session anywhere in the text.
 * 2. Otherwise, a WhatsApp quote-reply to a message we sent for a session.
 * Anything else is the owner's normal conversation with Instinct and is ignored.
 */
export function findSession(text, knownIds, quotedId, sentIndex) {
  for (const m of String(text).matchAll(TAG_RE)) {
    const id = m[1].toLowerCase();
    if (knownIds.has(id)) return { session: id, via: "tag" };
  }
  if (quotedId && sentIndex[quotedId]) return { session: sentIndex[quotedId], via: "quote" };
  return null;
}
