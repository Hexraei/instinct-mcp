// Sessions and session messages, saved to ~/.instinct-mcp/state.json.
// Only messages that belong to a dev session are stored. Normal chats are never saved.
import crypto from "node:crypto";
import { readJson, writeJsonAtomic } from "./config.js";

const MAX_MESSAGES = 2000;
const MAX_INDEX = 2000;

export function createStore(file) {
  const state = readJson(file, null) || { seq: 0, sessions: {}, messages: [], sentIndex: {} };
  let timer = null;

  const flush = () => {
    clearTimeout(timer);
    timer = null;
    if (file) writeJsonAtomic(file, state);
  };
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, 200);
  };

  function slug(name) {
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20) || "dev";
  }

  return {
    state,
    save,
    flush,

    activeForDir(cwd) {
      return Object.values(state.sessions).find((s) => s.cwd === cwd && s.status === "active");
    },

    createSession({ cwd, project }) {
      let id;
      do id = `${slug(project)}-${crypto.randomBytes(2).toString("hex")}`;
      while (state.sessions[id]);
      const s = {
        id, project, cwd,
        createdAt: Date.now(),
        status: "active",
        stopRequested: false,
        readUpTo: state.seq,
        lastSentAt: 0,
      };
      state.sessions[id] = s;
      save();
      return s;
    },

    addMessage({ session, from, text, via }) {
      const m = { seq: ++state.seq, session, from, text, via, at: Date.now() };
      state.messages.push(m);
      if (state.messages.length > MAX_MESSAGES) state.messages.splice(0, state.messages.length - MAX_MESSAGES);
      save();
      return m;
    },

    indexSent(waId, session) {
      if (!waId) return;
      state.sentIndex[waId] = session;
      const keys = Object.keys(state.sentIndex);
      if (keys.length > MAX_INDEX) for (const k of keys.slice(0, keys.length - MAX_INDEX)) delete state.sentIndex[k];
      save();
    },

    unread(sessionId) {
      const s = state.sessions[sessionId];
      return state.messages.filter((m) => m.session === sessionId && m.seq > s.readUpTo && m.from !== "claude");
    },

    markRead(sessionId, upTo) {
      const s = state.sessions[sessionId];
      if (upTo > s.readUpTo) {
        s.readUpTo = upTo;
        save();
      }
    },
  };
}
