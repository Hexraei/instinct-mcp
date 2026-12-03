// The one WhatsApp connection, used only by the bridge process.
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import qrcode from "qrcode-terminal";
import pino from "pino";
import { DRY_RUN } from "./config.js";
import { hideObjectsInConsole } from "./quiet.js";

hideObjectsInConsole();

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

export function createWhatsApp({ authDir, instinctNumber, loginMode = false, log }) {
  if (DRY_RUN) throw new Error("INSTINCT_DRY_RUN is on: refusing to open WhatsApp in a dry run");
  const instinctPn = `${instinctNumber}@s.whatsapp.net`;
  const instinctJids = new Set([instinctPn]);
  const selfJids = [];
  const ownSent = new Set(); // our own notes to self, so we never treat them as commands
  const startedAt = Date.now();
  let sock;
  let connected = false;
  let handler = () => {};
  let markReady;
  const ready = new Promise((r) => (markReady = r));

  async function connect() {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    if (!loginMode && !state.creds?.me) {
      log('WhatsApp is not linked yet. Run "instinct-mcp login" first.');
      process.exit(2);
    }
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: "silent" }),
      markOnlineOnConnect: false, // your phone keeps getting notifications
      syncFullHistory: false,
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (qr) {
        if (!loginMode) {
          log('WhatsApp asked for a new QR scan. Run "instinct-mcp login" again.');
          process.exit(2);
        }
        console.error("Scan this in WhatsApp > Settings > Linked devices > Link a device:");
        qrcode.generate(qr, { small: true }, (q) => console.error(q));
      }
      if (connection === "open") {
        connected = true;
        selfJids.length = 0;
        for (const j of [sock.user?.id, sock.user?.lid]) if (j) selfJids.push(jidNormalizedUser(j));
        log("WhatsApp connected.");
        markReady();
      }
      if (connection === "close") {
        connected = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          log(`Logged out from the phone. Delete ${authDir} and run "instinct-mcp login" again.`);
          process.exit(3);
        }
        log(`Connection closed (${code ?? "unknown"}), reconnecting...`);
        setTimeout(() => connect().catch((e) => log("Reconnect failed:", e.message)), 3000);
      }
    });

    sock.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify" && type !== "append") return;
      for (const msg of messages) {
        const at = Number(msg.messageTimestamp) * 1000 || Date.now();
        if (at < startedAt - 60_000) continue; // ignore history replays
        const text = textOf(msg);
        if (!text) continue;
        const jids = [msg.key.remoteJid, msg.key.remoteJidAlt].filter(Boolean).map(jidNormalizedUser);
        const quotedId = msg.message?.extendedTextMessage?.contextInfo?.stanzaId || null;

        if (!msg.key.fromMe && jids.some((j) => instinctJids.has(j))) {
          jids.forEach((j) => instinctJids.add(j)); // learn Instinct's @lid alias
          handler({ from: "instinct", text, quotedId, waId: msg.key.id, at });
        } else if (msg.key.fromMe && jids.some((j) => selfJids.includes(j)) && !ownSent.has(msg.key.id)) {
          handler({ from: "self", text, waId: msg.key.id, at });
        }
      }
    });
  }

  async function whenReady() {
    let t;
    const timeout = new Promise((_, rej) => (t = setTimeout(() => rej(new Error("WhatsApp is not connected right now")), 30_000)));
    try {
      await Promise.race([ready, timeout]);
    } finally {
      clearTimeout(t);
    }
    if (!connected) throw new Error("WhatsApp is reconnecting, try again shortly");
  }

  return {
    mode: "live",
    connect,
    ready,
    isConnected: () => connected,
    onMessage: (cb) => (handler = cb),

    async send(text) {
      await whenReady();
      const sent = await sock.sendMessage(instinctPn, { text });
      if (sent?.key?.remoteJid) instinctJids.add(jidNormalizedUser(sent.key.remoteJid));
      return sent?.key?.id;
    },

    async sendToSelf(text) {
      await whenReady();
      if (!selfJids[0]) return null;
      const sent = await sock.sendMessage(selfJids[0], { text });
      if (sent?.key?.id) ownSent.add(sent.key.id);
      return sent?.key?.id;
    },
  };
}
