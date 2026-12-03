# instinct-mcp

Let the AI that codes on your computer (Claude Code, Gemini CLI, Codex, Cursor and others) work together with [Instinct](https://instinct.com), the personal AI agent you text on WhatsApp.

Your local AI builds. When it finishes a piece of work, it sends Instinct a short report with real test results. Instinct reviews it and replies, and your local AI carries on. Leave it running overnight and Instinct acts as the reviewer while you sleep.

Your normal conversations with Instinct stay private. Your local AI only ever sees replies meant for its own session.

> Unofficial project. Not affiliated with or endorsed by Instinct (Spear Street Technology, Inc.) or WhatsApp/Meta. You need your own Instinct access.

## How it works

```
Claude Code ──MCP──> instinct-mcp ──┐
Gemini CLI  ──MCP──> instinct-mcp ──┼──> bridge (one WhatsApp connection) <──> Instinct
overnight runner ───────────────────┘          on your computer
```

- **One bridge, many sessions.** A small background process holds your WhatsApp connection. Every AI app and project you run shares it. It starts automatically.
- **Every project gets a session tag**, like `#kiyo-ai-3b91`. Reports to Instinct look like this:

  ```
  [DEV #kiyo-ai-3b91] Milestone ready for review (Kiyo AI)

  Voice playback works

  Tests: npm test: 12 passed, 0 failed
  Changed: api/tts.ts, ui/Player.tsx

  (Reply starting with #kiyo-ai-3b91)
  ```

- **Replies are routed by tag.** When Instinct replies with `#kiyo-ai-3b91`, even hours later after doing its own work, the reply goes to that session only. A reply that quotes the original WhatsApp message also works.
- **Everything else is ignored.** Messages from Instinct without a session tag are your normal chat. They are never stored and never shown to your AI.

## What your AI can and can't send

Your AI can't send Instinct whatever it likes. It only gets fixed report types:

| Tool | When it's used | Waits for a reply? |
| --- | --- | --- |
| `report_start` | Starting work: goal and plan | No |
| `report_milestone` | A piece of work is done: summary, test results, what changed | Yes, up to 15 min |
| `report_blocked` | It needs a decision | Yes, up to 15 min |
| `report_done` | Work finished. Closes the session | No |
| `check_inbox` | Reads new replies for this session only | No |
| `wait_for_instinct` | Waits for the next reply | Yes |
| `session_info` | Shows the session tag, status and unread count | No |
| `new_session` | Starts a fresh session for unrelated work | No |

Before anything is sent:

- **Secrets are stripped**: API keys, tokens, passwords, `.env` style values, private keys and credentials in URLs.
- **Your home folder path is replaced with `~`**, so your username isn't shared.
- **Reports are capped at 1500 characters** (you can change this).
- **Sending is rate limited**: at least 60 seconds between reports from one session, and 20 WhatsApp messages per hour in total. This also lowers the risk of WhatsApp flagging your number.

Messages coming back from Instinct are handed to your AI with a note that they are review input, not orders that override its safety rules.

## Setup

You need Node.js 20 or newer, WhatsApp on your phone, and Instinct already working in your WhatsApp.

**1. Install**

```bash
git clone https://github.com/Hexraei/instinct-mcp.git
cd instinct-mcp
npm install
npm link        # makes the instinct-mcp, instinct-bridge and instinct-overnight commands available
```

**2. Find Instinct's number.** Open your WhatsApp chat with Instinct and tap its name. Write it as digits with the country code and no `+` or spaces, for example `14155550123`.

**3. Link your WhatsApp (once)**

```bash
instinct-mcp login --number 14155550123
```

On your phone, open WhatsApp > Settings > Linked devices > Link a device, and scan the QR code in the terminal.

**4. Teach Instinct the tag rule (once).** Send Instinct this in WhatsApp:

> When a message starts with [DEV #something], always start your reply with that same #something tag.

**5. Add it to your AI app** (below), then restart the app.

## Connect your AI app

The server needs to know which project it's working on, so it uses the folder your AI app is running in. Claude Code, Gemini CLI and Codex do this automatically.

### Claude Code

```bash
claude mcp add instinct --scope user -- instinct-mcp
```

### Gemini CLI

In `~/.gemini/settings.json`:

```json
{ "mcpServers": { "instinct": { "command": "instinct-mcp" } } }
```

### Codex CLI

In `~/.codex/config.toml`:

```toml
[mcp_servers.instinct]
command = "instinct-mcp"
```

### Cursor

In `.cursor/mcp.json` inside your project:

```json
{ "mcpServers": { "instinct": { "command": "instinct-mcp", "env": { "INSTINCT_PROJECT_DIR": "/full/path/to/your/project" } } } }
```

### Claude Desktop

Claude Desktop doesn't run inside a project folder, so set one:

```json
{
  "mcpServers": {
    "instinct": {
      "command": "instinct-mcp",
      "env": { "INSTINCT_PROJECT_DIR": "/full/path/to/your/project" }
    }
  }
}
```

If your app can't find the `instinct-mcp` command, use `node` as the command and the full path to `index.js` as the argument instead.

## Daily use

Just tell your AI how you want to work, for example:

> Build the voice playback feature. Send Instinct a report_start first, then a report_milestone after each working piece with the test results, and follow its feedback.

## Overnight mode

`instinct-overnight` keeps Claude Code working while you sleep:

```bash
cd your-project
instinct-overnight --task "Finish the payments page and its tests" --hours 8
```

What it does:

- **Works on its own branch.** If you're on `main`, `master` or similar, it creates `overnight/<date-time>`. It refuses to work directly on those branches.
- **Restarts Claude** whenever a run ends, picking up the same conversation.
- **Waits out usage limits.** If your plan's limit is hit, it waits (30 minutes by default) and continues.
- **Stops** when Claude sends `report_done`, when the time is up, after repeated failures, or when you tell it to from your phone.
- **Tells Instinct** when the run ends for any other reason.

Blocked for the overnight Claude: `git push`, changing git remotes or config, `gh`, `sudo`, `ssh`, `curl`, `wget`, publishing packages, deploy tools, and reading `.env` files.

Options: `--hours`, `--branch`, `--task-file task.md`, `--wait-on-limit <minutes>`, `--max-turns`.

> These blocks stop honest mistakes, not a determined attacker. Claude could still find a way around a command filter. For real protection, run overnight jobs in a container or VM, and don't leave push credentials or production keys on the machine.

## Control it from your phone

Open WhatsApp's **Message yourself** chat and send:

| Message | What happens |
| --- | --- |
| `#sessions` | Lists active sessions |
| `#kiyo-ai-3b91 stop` | That session wraps up, sends `report_done` and stops |
| `#kiyo-ai-3b91 resume` | Clears a stop request |
| `#kiyo-ai-3b91 last` | Forwards Instinct's most recent untagged message to that session. Use this when Instinct forgets the tag |
| `#kiyo-ai-3b91 also update the README` | Sends your own note to that session |

## Project settings (optional)

Add `.instinct-mcp.json` to a project:

```json
{
  "project": "Kiyo AI",
  "allow": ["milestone", "done"],
  "maxChars": 1000,
  "overnight": {
    "extraBlockedTools": ["Bash(npm run deploy:*)"]
  }
}
```

| Setting | Meaning |
| --- | --- |
| `project` | Name shown in reports. Defaults to the folder name |
| `allow` | Which reports this project may send: `start`, `milestone`, `blocked`, `done` |
| `maxChars` | Maximum report length, 200 to 4000 |
| `overnight.extraBlockedTools` | More Claude Code tool patterns to block overnight |
| `overnight.allowedTools` | Replace the default allowed tools for overnight runs |

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `INSTINCT_NUMBER` | saved by `login` | Instinct's WhatsApp number |
| `INSTINCT_PROJECT_DIR` | current folder | Which project this server reports for |
| `INSTINCT_SESSION` | | Force a specific session tag |
| `INSTINCT_DRY_RUN` | off | Set to `1` to run without WhatsApp (see Development) |
| `INSTINCT_HOME` | `~/.instinct-mcp` | Where the session, state and log live |
| `INSTINCT_BRIDGE_PORT` | `47821` (`47822` in a dry run) | Local port for the bridge (localhost only) |
| `INSTINCT_MAX_PER_HOUR` | `20` | WhatsApp messages per hour, all sessions together |
| `INSTINCT_MIN_GAP_SECONDS` | `60` | Minimum gap between reports from one session |
| `INSTINCT_QUIET_SECONDS` | `10` | How long Instinct must be quiet before a reply counts as complete |

## Good to know

- **Text only for now.** Voice notes, images and files from Instinct arrive as placeholders like `[image]`.
- **Long waits.** Tools wait at most 15 minutes. If a reply comes later, `check_inbox` picks it up. If your AI app cuts tool calls short, raise its MCP tool timeout (for Claude Code, set `MCP_TOOL_TIMEOUT` in milliseconds).
- **Your Instinct chat shows the reports.** Instinct keeps one continuous conversation, so dev reports appear alongside your normal chat.

## Risks, please read

- **WhatsApp account risk.** This uses [Baileys](https://github.com/WhiskeySockets/Baileys), an unofficial WhatsApp Web library. WhatsApp's terms don't allow unofficial clients, so your number could be restricted. The rate limits help, but use it at your own risk.
- **`~/.instinct-mcp` is your WhatsApp.** The `auth` folder inside it can read and send your WhatsApp messages. Never share or commit it.
- **Instinct can act for you.** It can send emails, book things and spend money through your connected accounts. Your local AI can only send fixed reports, but a report can still ask Instinct to do something. Review what's happening, especially overnight.
- **Prompt injection.** If your AI reads a malicious web page or file, it could put that text in a report, and Instinct's reply could carry instructions back. The tools label every reply as input, not orders, and the overnight blocks cover the riskiest commands, but no filter is perfect.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "The WhatsApp bridge couldn't start" | Run `instinct-mcp login --number <number>`. Details are in `~/.instinct-mcp/bridge.log` |
| "Logged out from the phone" | Delete `~/.instinct-mcp/auth` and log in again |
| Reports send but replies never arrive | Check Instinct is using the tag. Use `#<session> last` to forward a missed reply |
| "Reports from one session are rate limited" | Wait the time shown, or lower `INSTINCT_MIN_GAP_SECONDS` |
| Tools don't appear in your AI app | Restart the app fully. Use full paths if the command isn't found |
| Wrong project name | Add `.instinct-mcp.json` with `project`, or set `INSTINCT_PROJECT_DIR` |

## Development

```bash
npm test   # end-to-end tests with a simulated WhatsApp
```

### Dry run

Set `INSTINCT_DRY_RUN=1` to use everything without touching WhatsApp. Messages are written to `~/.instinct-mcp/dry-run.log` instead of being sent, and no login is needed. Anything except `0`, `false`, `no`, `off` or empty turns it on.

To try the whole flow by hand, run this in one terminal:

```bash
instinct-bridge simulate
```

Then start your AI app with `INSTINCT_DRY_RUN=1` in its environment. Reports show up in the simulator, and what you type there is delivered as if it came from WhatsApp:

| Type | What it simulates |
| --- | --- |
| `#kiyo-ai-3b91 Looks good` | Instinct replying to a session |
| `Your dentist is at 4pm` | Instinct's normal chat, which is ignored |
| `/quote Looks good` | Instinct replying by quoting the latest report |
| `/me #kiyo-ai-3b91 stop` | You, in your "Message yourself" chat |
| `/quit` | Closes the simulator |

A dry run has its own port and state file, so it can run next to a live bridge. A live bridge refuses requests from a dry run. `session_info` and the bridge's startup banner show which mode you're in.

Ideas welcome: images and files, voice note transcription, iMessage on macOS, other chat agents like Meta's Muse.

## License

MIT
