// "instinct-bridge simulate": type fake WhatsApp messages into a dry-run bridge.
import readline from "node:readline";
import { files } from "./config.js";
import { api, ensureBridge } from "./client.js";

const HELP = `  #tag some text      Instinct replies to a session
  some text           Instinct sends a normal message (no tag)
  /quote some text    Instinct replies by quoting the latest report
  /me #tag stop       you type in your own "Message yourself" chat
  /help, /quit`;

export async function simulate() {
  const health = await ensureBridge();
  console.log(`DRY RUN simulator, attached to bridge ${health.pid}. Nothing reaches WhatsApp.
Start your AI app with INSTINCT_DRY_RUN=1 so it uses this bridge too.
Messages are also saved in ${files.dryLog}

${HELP}
`);

  let seen = (await api("GET", "/simulate/outbox?after=0")).messages.at(-1)?.n ?? 0;
  const showNew = async () => {
    const { messages } = await api("GET", `/simulate/outbox?after=${seen}`);
    for (const m of messages) {
      if (m.n <= seen) continue; // two checks can overlap
      seen = m.n;
      console.log(`\n[to ${m.to === "self" ? "your own chat" : "Instinct"}]\n${m.text}\n`);
    }
  };
  const timer = setInterval(() => {
    showNew().catch((e) => {
      console.error(`Lost the dry-run bridge: ${e.message}`);
      process.exit(1);
    });
  }, 500);

  const rl = readline.createInterface({ input: process.stdin });
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "/quit") break;
    const [, command, rest] = line.match(/^\/(\w+)\s*([\s\S]*)$/) || [null, null, line];
    if ((command && !["me", "quote"].includes(command)) || !rest) {
      console.log(HELP);
      continue;
    }
    try {
      const r = await api("POST", "/simulate", { from: command === "me" ? "self" : "instinct", text: rest, quote: command === "quote" });
      if (command !== "me") {
        console.log(r.routed ? `-> delivered to #${r.routed.session} (by ${r.routed.via})` : "-> no session matched: treated as normal chat, not stored");
      }
      await showNew();
    } catch (e) {
      console.error(e.message);
    }
  }
  clearInterval(timer);
  rl.close();
  console.log(`Bye. The dry-run bridge (process ${health.pid}) keeps running in the background.`);
}
