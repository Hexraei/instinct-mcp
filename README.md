# instinct-mcp

Connect [Instinct](https://instinct.com), the personal AI agent you text, to the AI you use on your computer: Claude, Gemini CLI, Cursor, Codex, VS Code or anything else that supports MCP.

Instinct has no public API. This server links to **your own WhatsApp** as a linked device (the same way WhatsApp Web does), sends messages to Instinct for your AI, and hands back Instinct's replies.

So you can tell Claude Code "ask Instinct what's on my calendar tomorrow and plan the work around it", and it will.

> Unofficial project. Not affiliated with or endorsed by Instinct (Spear Street Technology, Inc.) or WhatsApp/Meta. You need your own Instinct access.

## What your AI gets

| Tool | What it does |
| --- | --- |
| `ask_instinct` | Sends a message to Instinct and waits for the reply. It stops waiting once Instinct has replied and gone quiet for 10 seconds, or after 2 minutes. Both are adjustable per call. |
| `get_instinct_messages` | Reads replies that arrived later, for tasks that take Instinct a while. |

## Setup

You need Node.js 20 or newer, WhatsApp on your phone, and Instinct already working in your WhatsApp.

**1. Install**

```bash
git clone https://github.com/Hexraei/instinct-mcp.git
cd instinct-mcp
npm install
```

**2. Link your WhatsApp (once)**

```bash
node index.js login
```

On your phone, open WhatsApp > Settings > Linked devices > Link a device, and scan the QR code shown in the terminal. The session is saved in `~/.instinct-mcp/auth`.

**3. Find Instinct's number**

Open your WhatsApp chat with Instinct and tap its name to see the number. Write it as digits with the country code and no `+` or spaces, for example `14155550123`.

**4. Add it to your AI app** (see below), then restart the app.

## Connect your AI app

Replace `/full/path/to/instinct-mcp` with where you cloned it, and the number with Instinct's number. On Windows, use forward slashes in the path, like `C:/Users/you/instinct-mcp/index.js`.

### Claude Code

```bash
claude mcp add instinct -e INSTINCT_NUMBER=14155550123 -- node /full/path/to/instinct-mcp/index.js
```

### Claude Desktop

Settings > Developer > Edit Config, then add:

```json
{
  "mcpServers": {
    "instinct": {
      "command": "node",
      "args": ["/full/path/to/instinct-mcp/index.js"],
      "env": { "INSTINCT_NUMBER": "14155550123" }
    }
  }
}
```

### Cursor

Same JSON as Claude Desktop, in `~/.cursor/mcp.json`.

### Gemini CLI

Same `mcpServers` block, in `~/.gemini/settings.json`.

### Codex CLI

In `~/.codex/config.toml`:

```toml
[mcp_servers.instinct]
command = "node"
args = ["/full/path/to/instinct-mcp/index.js"]
env = { INSTINCT_NUMBER = "14155550123" }
```

### VS Code (Copilot agent mode)

In `.vscode/mcp.json`:

```json
{
  "servers": {
    "instinct": {
      "type": "stdio",
      "command": "node",
      "args": ["/full/path/to/instinct-mcp/index.js"],
      "env": { "INSTINCT_NUMBER": "14155550123" }
    }
  }
}
```

### Anything else

Any MCP client that can start a local stdio server works. The command is `node /full/path/to/instinct-mcp/index.js` with `INSTINCT_NUMBER` set.

## Try it

Ask your AI something like:

- "Ask Instinct what meetings I have tomorrow."
- "Ask Instinct to find the last email from my landlord and summarise it."
- "Tell Instinct to remind me at 6pm to push this branch."

You'll see the conversation appear in your WhatsApp chat with Instinct too.

## Settings

| Variable | Required | Default | Meaning |
| --- | --- | --- | --- |
| `INSTINCT_NUMBER` | Yes | | Instinct's WhatsApp number, digits with country code |
| `INSTINCT_AUTH_DIR` | No | `~/.instinct-mcp/auth` | Where your WhatsApp session is saved |

## Good to know

- **It uses your real Instinct chat.** Instinct keeps one continuous conversation, so messages your AI sends show up there, and Instinct remembers them.
- **Text only for now.** Voice notes, images and files from Instinct come through as placeholders like `[image]`.
- **Replies are kept in memory only.** Restarting your AI app clears the list `get_instinct_messages` reads from. Your WhatsApp chat still has everything.
- **Your phone keeps getting notifications** as normal.

## Risks, please read

- **WhatsApp account risk.** This uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial WhatsApp Web library. WhatsApp's terms don't allow unofficial clients, so there is some chance your number gets restricted. Keep usage light and human-paced. Use at your own risk.
- **The session folder is your WhatsApp.** Anyone with `~/.instinct-mcp/auth` can read and send your WhatsApp messages. Never share or commit it.
- **Instinct can act for you.** It can send emails, book things and spend money through your connected accounts. Your local AI can now ask it to do those things, so review what your AI sends, especially if it has been reading untrusted web pages or files that might contain hidden instructions.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "Not linked yet" | Run `node index.js login` and scan the QR code. |
| "Logged out from the phone" | Delete `~/.instinct-mcp/auth` and log in again. |
| Messages send but no replies come back | Check `INSTINCT_NUMBER` is exactly the number in your Instinct chat. Then open an issue with what the terminal shows. |
| Tools don't appear in your AI app | Use the full absolute path to `index.js`, then fully restart the app. |

## Contributing

Issues and pull requests are welcome. Ideas on the list: sending images and files, voice note transcription, iMessage support on macOS, and keeping message history across restarts.

## License

MIT
