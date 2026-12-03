// The one WhatsApp connection, used only by the bridge process.
import "./quiet.js";
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  generateMessageIDV2,
  jidNormalizedUser,
  proto,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import qrcode from "qrcode-terminal";
import pino from "pino";
import { DRY_RUN } from "./config.js";
import { createReconnectPolicy, describeCode } from "./reconnect.js";

const { PUSH_NAME, NON_BLOCKING_DATA } = proto.HistorySync.HistorySyncType;
const MESSAGE_FREE_SYNC = [PUSH_NAME, NON_BLOCKING_DATA];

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

// The only way anything leaves through WhatsApp. `isAllowed` knows two chats: Instinct
// and the owner's own chat. Everything else throws, whatever the code above asked for.
export function guardSocket(sock, isAllowed) {
  const check = (jid) => {
    if (typeof jid !== "string" || !isAllowed(jidNormalizedUser(jid))) {
      throw new Error("Blocked: instinct-mcp only messages Instinct and your own chat");
    }
  };
  return {
    async sendText(jid, text, messageId) {
      check(jid);
      // linkPreview: null stops Baileys from fetching web addresses found in the text
      return sock.sendMessage(jid, { text: String(text), linkPreview: null }, messageId ? { messageId } : {});
    },
    async typing(jid) {
      check(jid);
      return sock.sendPresenceUpdate("composing", jid);
    },
    async markRead(key) {
      check(key?.remoteJid);
      return sock.readMessages([key]);
    },
  };
}

/**
 * onTrouble(reason) is called when the connection stops for good. It stays stopped until
 * connect() is called again. `openSocket` and `wait` are only replaced by tests.
 */
export function createWhatsApp({ authDir, instinctNumber, loginMode = false, log, maxReconnects, onTrouble = () => {}, openSocket, wait = setTimeout }) {
  if (DRY_RUN && !openSocket) throw new Error("INSTINCT_DRY_RUN is on: refusing to open WhatsApp in a dry run");
  const instinctPn = `${instinctNumber}@s.whatsapp.net`;
  const instinctJids = new Set([instinctPn]);
  const selfJids = [];
  const ownSent = new Set(); // our own notes to self, so we never treat them as commands
  const startedAt = Date.now();
  const isAllowed = (jid) => instinctJids.has(jid) || selfJids.includes(jid);
  // Instinct's second address. Only ever a personal @lid, never a group or the owner.
  const learnAlias = (jid) => {
    const j = jid && jidNormalizedUser(jid);
    if (j?.endsWith("@lid") && !selfJids.includes(j)) instinctJids.add(j);
  };
  let sock;
  let out; // the guarded socket: use this for sending, never `sock`
  let connected = false;
  let stopped = false;
  const policy = createReconnectPolicy({ maxPerHour: maxReconnects });
  let handler = () => {};
  let markReady;
  const ready = new Promise((r) => (markReady = r));

  async function realSocket() {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    if (!loginMode && !state.creds?.me) {
      log('WhatsApp is not linked yet. Run "instinct-mcp login" first.');
      process.exit(2);
    }
    const { version } = await fetchLatestBaileysVersion();
    const s = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: "silent" }),
      markOnlineOnConnect: false, // your phone keeps getting notifications
      syncFullHistory: false,
      // No chat history. Only the message-free types pass, because Baileys gets
      // unstable when every type is refused.
      shouldSyncHistoryMessage: ({ syncType }) => MESSAGE_FREE_SYNC.includes(syncType),
      generateHighQualityLinkPreview: false,
    });
    s.ev.on("creds.update", saveCreds);
    return s;
  }

  function stop(reason) {
    connected = false;
    stopped = true;
    const old = sock;
    sock = out = null;
    try {
      old?.end?.(undefined);
    } catch {}
    log(`Stopped connecting to WhatsApp: ${reason}.`);
    onTrouble(reason);
  }

  async function reconnect() {
    try {
      await connect();
    } catch (e) {
      afterClose(undefined, e.message);
    }
  }

  function afterClose(code, message) {
    connected = false;
    log(`Disconnected from WhatsApp: ${describeCode(code)}${message ? `: ${message}` : ""}`);
    const next = policy.closed(code);
    if (next.stop) return stop(next.stop);
    log(`Trying again in ${Math.round(next.wait / 1000)} seconds.`);
    wait(reconnect, next.wait);
  }

  async function connect() {
    if (stopped) policy.reset(); // the owner decided to try again
    stopped = false;
    const current = await (openSocket ?? realSocket)();
    sock = current;
    out = guardSocket(current, isAllowed);

    current.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
      if (sock !== current) return; // from an older connection
      if (qr) {
        if (!loginMode) return stop('WhatsApp asked for a new QR scan. Run "instinct-mcp login" again');
        console.error("Scan this in WhatsApp > Settings > Linked devices > Link a device:");
        qrcode.generate(qr, { small: true }, (q) => console.error(q));
      }
      if (connection === "open") {
        connected = true;
        policy.opened();
        selfJids.length = 0;
        for (const j of [sock.user?.id, sock.user?.lid]) if (j) selfJids.push(jidNormalizedUser(j));
        log("WhatsApp connected.");
        markReady();
      }
      if (connection === "close") {
        sock = null;
        const code = lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) log(`To link again: delete ${authDir} and run "instinct-mcp login".`);
        afterClose(code, lastDisconnect?.error?.message);
      }
    });

    current.ev.on("messages.upsert", ({ messages, type }) => {
      if (type !== "notify" && type !== "append") return;
      for (const msg of messages) {
        const at = Number(msg.messageTimestamp) * 1000 || Date.now();
        if (at < startedAt - 60_000) continue; // ignore history replays
        const text = textOf(msg);
        if (!text) continue;
        const jids = [msg.key.remoteJid, msg.key.remoteJidAlt].filter(Boolean).map(jidNormalizedUser);
        const quotedId = msg.message?.extendedTextMessage?.contextInfo?.stanzaId || null;

        if (!msg.key.fromMe && jids.some((j) => instinctJids.has(j))) {
          jids.forEach(learnAlias);
          handler({ from: "instinct", text, quotedId, waId: msg.key.id, key: msg.key, at });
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
    if (!connected || !out) throw new Error("WhatsApp is reconnecting, try again shortly");
  }

  return {
    mode: "live",
    connect: reconnect, // a failed attempt counts like a disconnect, so it's retried or stopped the same way
    ready,
    isConnected: () => connected,
    isStopped: () => stopped,
    hold: () => (stopped = true), // start without connecting, after an earlier safety stop
    onMessage: (cb) => (handler = cb),

    newMessageId: () => generateMessageIDV2(sock?.user?.id),

    async send(text, messageId) {
      await whenReady();
      const sent = await out.sendText(instinctPn, text, messageId);
      learnAlias(sent?.key?.remoteJid);
      return sent?.key?.id;
    },

    async typing() {
      if (connected) await out.typing(instinctPn);
    },

    async markRead(key) {
      if (connected) await out.markRead(key);
    },

    async sendToSelf(text, messageId) {
      await whenReady();
      if (!selfJids[0]) throw new Error("Your own chat isn't known yet");
      if (messageId) ownSent.add(messageId); // before sending: our own copy can arrive first
      const sent = await out.sendText(selfJids[0], text, messageId);
      if (sent?.key?.id) ownSent.add(sent.key.id);
      return sent?.key?.id;
    },
  };
}
