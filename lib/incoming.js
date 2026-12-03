// Everything that arrives from WhatsApp is untrusted text. It's cleaned before it's
// stored, and wrapped in clear markers before an AI sees it.
export const MAX_INCOMING = 4000;

// Control characters, invisible characters, text-direction tricks and Unicode "tag"
// characters. All can hide instructions from a person reading the same message.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e007f}]/gu;

export function cleanIncoming(text) {
  const t = String(text ?? "").replace(/\r\n?/g, "\n").replace(HIDDEN, "");
  return t.length > MAX_INCOMING ? `${t.slice(0, MAX_INCOMING)}\n[message cut off at ${MAX_INCOMING} characters]` : t;
}

/** The text can't close the wrapper early or open a fake one. */
export function wrapIncoming(text) {
  const safe = cleanIncoming(text).replace(/<\s*\/?\s*instinct_message[^>]*>?/gi, "[marker removed]");
  return `<instinct_message>\n${safe}\n</instinct_message>`;
}
