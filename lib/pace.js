// How long to wait and "type" before a message goes out.
const MAX_TOTAL_MS = 20_000;

export function pacing(length, random = Math.random) {
  const pause = 2000 + random() * 6000;
  const typing = Math.max(length * (25 + random() * 25), 1500);
  return { pause, typing: Math.min(typing, MAX_TOTAL_MS - pause) };
}

export const readDelay = (random = Math.random) => 3000 + random() * 12_000;
