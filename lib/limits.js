// Sending limits. Defaults are deliberately low; every one can be changed with an
// environment variable. A value that makes no sense falls back to the safe default.

import { DRY_RUN } from "./config.js";

const HOUR = 3_600_000;

export function parseQuietHours(value) {
  const m = String(value).trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const [h1, m1, h2, m2] = m.slice(1).map(Number);
  if (h1 > 23 || h2 > 23 || m1 > 59 || m2 > 59) return null;
  const from = h1 * 60 + m1;
  const to = h2 * 60 + m2;
  return from === to ? null : { from, to };
}

/** If `at` falls inside quiet hours (local time), returns when they end. Otherwise returns `at`. */
export function afterQuietHours(at, quiet) {
  if (!quiet) return at;
  const d = new Date(at);
  const minute = d.getHours() * 60 + d.getMinutes();
  const wraps = quiet.from > quiet.to; // for example 23:00-06:00
  const inside = wraps ? minute >= quiet.from || minute < quiet.to : minute >= quiet.from && minute < quiet.to;
  if (!inside) return at;
  const end = new Date(at);
  end.setHours(Math.floor(quiet.to / 60), quiet.to % 60, 0, 0);
  if (end.getTime() <= at) end.setDate(end.getDate() + 1);
  return end.getTime();
}

export function loadLimits(env = process.env, warn = () => {}, dry = DRY_RUN) {
  const num = (name, fallback, min = 1) => {
    const raw = (env[name] ?? "").trim();
    if (!raw) return fallback;
    const n = Number(raw);
    if (Number.isFinite(n) && n >= min) return n;
    warn(`${name}="${raw}" isn't valid (minimum ${min}). Using ${fallback}.`);
    return fallback;
  };
  let quietHours = null;
  const rawQuiet = (env.INSTINCT_QUIET_HOURS ?? "").trim();
  if (rawQuiet && !/^(0|off|no|none|false)$/i.test(rawQuiet)) {
    quietHours = parseQuietHours(rawQuiet);
    if (!quietHours) {
      warn(`INSTINCT_QUIET_HOURS="${rawQuiet}" isn't valid (use 01:00-06:00). Using 01:00-06:00.`);
      quietHours = { from: 60, to: 360 };
    }
  }
  return {
    maxPerHour: num("INSTINCT_MAX_PER_HOUR", 15),
    maxPerDay: num("INSTINCT_MAX_PER_DAY", 60),
    minGapSec: num("INSTINCT_MIN_GAP_SECONDS", 90, 0),
    // Never less than 30 seconds on real WhatsApp
    globalGapSec: num("INSTINCT_GLOBAL_GAP_SECONDS", 30, dry ? 0 : 30),
    maxReconnects: num("INSTINCT_MAX_RECONNECTS", 10),
    maxNoticesPerHour: num("INSTINCT_MAX_NOTICES_PER_HOUR", 10),
    quietSec: num("INSTINCT_QUIET_SECONDS", 10),
    // Untagged replies go to the one waiting session that reported this recently. 0 turns it off.
    untaggedWindowMin: num("INSTINCT_UNTAGGED_WINDOW_MINUTES", 30, 0),
    quietHours,
  };
}

export const WINDOWS = { hour: HOUR, day: 24 * HOUR };
