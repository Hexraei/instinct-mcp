// Decides which local session a message from Instinct belongs to.
const TAG_RE = /#([a-z0-9][a-z0-9-]{2,40})/gi;

export const LABELS = {
  start: "Starting work",
  milestone: "Milestone ready for review",
  blocked: "Need a decision",
  done: "Work finished",
  notice: "Notice",
};
export const FINAL_KINDS = ["done", "notice"];

export function formatOutgoing(sessionId, project, kind, body) {
  return `[DEV #${sessionId}] ${LABELS[kind]} (${project})\n\n${body}\n\n(Reply starting with #${sessionId})`;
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
