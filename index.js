#!/usr/bin/env node
// Instinct MCP: lets any MCP client (Claude Desktop, Claude Code, Cursor...)
// talk to Instinct by messaging it on WhatsApp from your own account.
//
//   node index.js login   -> scan the QR once to link WhatsApp
//   node index.js         -> run as an MCP server over stdio
//
// Everything is logged to stderr, because stdout carries the MCP protocol.

import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import qrcode from "qrcode-terminal";
import pino from "pino";
import path from "node:path";
import os from "node:os";

// Stored outside the project so it never ends up in a git commit.
const AUTH_DIR = process.env.INSTINCT_AUTH_DIR || path.join(os.homedir(), ".instinct-mcp", "auth");
const NUMBER = (process.env.INSTINCT_NUMBER || "").replace(/\D/g, "");
const LOGIN_MODE = process.argv[2] === "login";
const log = (...a) => console.error("[instinct-mcp]", ...a);

if (["-h", "--help", "help"].includes(process.argv[2])) {
  console.error(`instinct-mcp: talk to Instinct from any MCP client, through your WhatsApp

  node index.js login    link your WhatsApp (scan the QR code once)
  node index.js          run the MCP server (your AI app starts this for you)

  Env: INSTINCT_NUMBER    Instinct's WhatsApp number, digits with country code
       INSTINCT_AUTH_DIR  where the WhatsApp session is saved (default ~/.instinct-mcp/auth)`);
  process.exit(0);
}

if (!NUMBER && !LOGIN_MODE) {
  log("Set INSTINCT_NUMBER to Instinct's WhatsApp number with country code, e.g. 14155550123");
  process.exit(1);
}

const INSTINCT_PN = `${NUMBER}@s.whatsapp.net`;
const instinctJids = new Set([INSTINCT_PN]); // its LID gets added once seen

// Every message Instinct sends us, oldest first (kept in memory).
const inbox = [];
const MAX_INBOX = 200;
let waiters = [];
let sock;
let ready;
let markReady;

function resetReady() {
  ready = new Promise((r) => (markReady = r));
}

function textOf(msg) {
  const m = msg.message || {};
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    (m.audioMessage ? "[voice note]" : null) ||
    (m.imageMessage ? "[image]" : null) ||
    (m.documentMessage ? `[file: ${m.documentMessage.fileName || "document"}]` : null) ||
    null
  );
}

function isFromInstinct(key) {
  const ids = [key.remoteJid, key.remoteJidAlt].filter(Boolean).map(jidNormalizedUser);
  const hit = ids.some((j) => instinctJids.has(j));
  if (hit) ids.forEach((j) => instinctJids.add(j)); // learn the @lid alias
  return hit;
}

async function connect() {
  resetReady();
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();
  sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: "silent" }),
    markOnlineOnConnect: false, // keeps your phone getting notifications
    syncFullHistory: false,
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      if (!LOGIN_MODE) {
        log("Not linked yet. Run `node index.js login` first.");
        process.exit(1);
      }
      log("Scan this in WhatsApp > Linked devices > Link a device:");
      qrcode.generate(qr, { small: true }, (q) => console.error(q));
    }
    if (connection === "open") {
      log("WhatsApp connected.");
      markReady();
      if (LOGIN_MODE) {
        log(`Linked. Session saved in ${AUTH_DIR}. You can close this now.`);
        setTimeout(() => process.exit(0), 3000);
      }
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        log(`Logged out from the phone. Delete ${AUTH_DIR} and run login again.`);
        process.exit(1);
      }
      log(`Connection closed (${code ?? "unknown"}), reconnecting...`);
      setTimeout(connect, 2000);
    }
  });

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      if (msg.key.fromMe || !isFromInstinct(msg.key)) continue;
      const text = textOf(msg);
      if (!text) continue;
      const entry = { text, at: Number(msg.messageTimestamp) * 1000 || Date.now() };
      inbox.push(entry);
      if (inbox.length > MAX_INBOX) inbox.shift();
      waiters.forEach((w) => w(entry));
    }
  });
}

// Send a message, then collect Instinct's replies until it goes quiet.
async function ask(message, waitSeconds, quietSeconds) {
  await ready;
  const replies = [];
  let quietTimer;
  let done;
  const finished = new Promise((r) => (done = r));

  const onReply = (entry) => {
    replies.push(entry.text);
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => done("quiet"), quietSeconds * 1000);
  };
  waiters.push(onReply);
  const hardStop = setTimeout(() => done("timeout"), waitSeconds * 1000);

  try {
    const sent = await sock.sendMessage(INSTINCT_PN, { text: message });
    if (sent?.key?.remoteJid) instinctJids.add(jidNormalizedUser(sent.key.remoteJid));
    const why = await finished;
    return { replies, timedOut: why === "timeout" };
  } finally {
    clearTimeout(hardStop);
    clearTimeout(quietTimer);
    waiters = waiters.filter((w) => w !== onReply);
  }
}

function startMcp() {
  const server = new McpServer({ name: "instinct", version: "0.1.0" });

  server.registerTool(
    "ask_instinct",
    {
      title: "Ask Instinct",
      description:
        "Send a message to Instinct (the user's personal AI agent) over WhatsApp and wait for its reply. " +
        "Instinct can act on the user's email, calendar and other connected apps. " +
        "It keeps one continuous conversation, so include enough context in each message. " +
        "Long tasks may reply after the wait ends; use get_instinct_messages to check later.",
      inputSchema: {
        message: z.string().min(1).describe("What to say to Instinct"),
        wait_seconds: z.number().int().min(5).max(600).default(120)
          .describe("Max time to wait for a reply"),
        quiet_seconds: z.number().int().min(2).max(60).default(10)
          .describe("Stop waiting once Instinct has been silent this long after replying"),
      },
    },
    async ({ message, wait_seconds, quiet_seconds }) => {
      const { replies, timedOut } = await ask(message, wait_seconds, quiet_seconds);
      let text = replies.join("\n\n");
      if (!replies.length) text = `No reply within ${wait_seconds}s. Instinct may still be working; check get_instinct_messages later.`;
      else if (timedOut) text += "\n\n(Stopped waiting; more replies may come in.)";
      return { content: [{ type: "text", text }] };
    }
  );

  server.registerTool(
    "get_instinct_messages",
    {
      title: "Get Instinct messages",
      description: "Read recent messages Instinct has sent since this server started, newest last.",
      inputSchema: {
        limit: z.number().int().min(1).max(MAX_INBOX).default(10),
        since_minutes: z.number().min(0).optional()
          .describe("Only messages from the last N minutes"),
      },
    },
    async ({ limit, since_minutes }) => {
      const cutoff = since_minutes ? Date.now() - since_minutes * 60_000 : 0;
      const items = inbox.filter((m) => m.at >= cutoff).slice(-limit);
      const text = items.length
        ? items.map((m) => `[${new Date(m.at).toLocaleString()}] ${m.text}`).join("\n\n")
        : "No messages from Instinct yet.";
      return { content: [{ type: "text", text }] };
    }
  );

  server.connect(new StdioServerTransport()).then(() => log("MCP server ready on stdio."));
}

await connect();
if (!LOGIN_MODE) startMcp();
