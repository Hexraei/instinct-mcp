# Contributing

Thanks for helping. Small, focused pull requests are easiest to review. For anything bigger, open an issue first.

## Set up

You need Node.js 20 or newer and git.

```bash
git clone https://github.com/Hexraei/instinct-mcp.git
cd instinct-mcp
npm install
npm test
```

The tests take a few minutes. They use a fake WhatsApp, temporary folders and made-up secrets, and never touch your `~/.instinct-mcp`.

## Never test against real WhatsApp

Not in CI, not in a script, not "just once". Automated use is how numbers get banned. Use a dry run:

```bash
# terminal 1
node bridge.js simulate

# terminal 2
INSTINCT_DRY_RUN=1 npx @modelcontextprotocol/inspector node index.js
```

In PowerShell, set it first: `$env:INSTINCT_DRY_RUN = "1"`.

The bridge keeps running in the background with the code it started with. After a change, run `node bridge.js stop` with `INSTINCT_DRY_RUN=1` set.

## Where things are

| File | What it does |
| --- | --- |
| `index.js` | The MCP server and its tools |
| `bridge.js` | The background process: sessions, commands, local API |
| `overnight.js` | Runs Claude Code unattended |
| `lib/whatsapp.js` | The only file that talks to WhatsApp |
| `lib/queue.js`, `lib/limits.js`, `lib/pause.js` | When messages may go out |
| `lib/reconnect.js` | Reconnecting and the safety stop |
| `lib/redact.js`, `lib/incoming.js` | Cleaning outgoing and incoming text |

## Ground rules

- The default must be the safe choice. Riskier behaviour needs an explicit opt-in.
- Everything that leaves goes through the queue and `guardSocket` in `lib/whatsapp.js`.
- Every entry point imports `lib/quiet.js` first. It keeps encryption keys out of the output.
- New behaviour needs a test. New settings need a line in `docs/configuration.md` and the changelog.
- It has to work on Windows, macOS and Linux.
- Avoid new dependencies.
- Never commit logs, phone numbers, real messages or anything from `~/.instinct-mcp`.
