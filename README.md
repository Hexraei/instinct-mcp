# instinct-mcp

Connects the AI that codes on your computer (Claude Code, Cursor, Gemini CLI, Codex and others) to [Instinct](https://instinct.com), the personal AI agent you text on WhatsApp.

Your coding AI finishes a piece of work and sends Instinct a short report with the test results. Instinct reviews it and replies on WhatsApp. The reply goes back to your coding AI, which carries on. You can follow along, step in or stop everything from your phone.

> **Beta, and unofficial.** Not affiliated with or endorsed by Instinct (Spear Street Technology, Inc.), WhatsApp or Meta. It uses an unofficial WhatsApp client, which WhatsApp's terms don't allow, so **your number could be restricted or banned**. The limits below lower that risk but can't remove it. Read [How to lower ban risk](#how-to-lower-ban-risk) first, or try it [without WhatsApp](#try-it-without-whatsapp).

## How it works

```
Claude Code ──> instinct-mcp ──┐
Cursor ───────> instinct-mcp ──┼──> bridge ──> WhatsApp <──> Instinct
overnight run ─────────────────┘    (one, on your computer)
```

- **One bridge** runs in the background and holds the WhatsApp link. All your AI apps share it. It starts by itself.
- **Each project gets a tag**, like `#my-app-3b91`. Reports start with `[DEV #my-app-3b91]`, and Instinct starts its reply with the same tag, so the answer reaches the right project.
- **Your normal chat stays private.** Messages without a tag are never stored and never shown to your coding AI.
- **It can only message two chats**: Instinct and your own "Message yourself" chat. Anything else is refused in the code that sends.

## Set up

You need Node.js 20 or newer, WhatsApp on your phone, and a chat with Instinct that already works.

**1. Install**

```bash
npm install -g https://github.com/Hexraei/instinct-mcp/releases/download/v0.3.0/instinct-mcp-0.3.0.tgz
```

Or from source:

```bash
git clone https://github.com/Hexraei/instinct-mcp.git
cd instinct-mcp
npm install
npm link
```

> `npx -y instinct-mcp` will work once the package is on npm. Until this note is gone, don't install `instinct-mcp` from npm: it isn't ours.

**2. Link WhatsApp, once.** Find Instinct's number by tapping its name in WhatsApp. Write it as digits with the country code.

```bash
instinct-mcp login --number 14155550123
```

On your phone, open WhatsApp > Settings > Linked devices > Link a device, and scan the code.

**3. Tell Instinct about the tags, once.** Send it this in WhatsApp:

> When a message starts with [DEV #something], always start your reply with that same #something tag.

**4. Add it to your AI app** (next section) and restart the app.

**5. Check it**

```bash
instinct-mcp doctor
```

## Add it to your AI app

**Claude Code**

```bash
claude mcp add instinct --scope user -- instinct-mcp
```

**Claude Desktop** (`claude_desktop_config.json`) and **Cursor** (`.cursor/mcp.json`). These don't always start the server inside your project, so name the folder:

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

**VS Code** (`.vscode/mcp.json`)

```json
{
  "servers": {
    "instinct": {
      "type": "stdio",
      "command": "instinct-mcp",
      "env": { "INSTINCT_PROJECT_DIR": "${workspaceFolder}" }
    }
  }
}
```

**Gemini CLI** (`~/.gemini/settings.json`)

```json
{ "mcpServers": { "instinct": { "command": "instinct-mcp" } } }
```

**Codex CLI** (`~/.codex/config.toml`)

```toml
[mcp_servers.instinct]
command = "instinct-mcp"
```

If an app can't find the command, use `node` as the command and the full path to `index.js` as its argument. `npm root -g` shows where global packages are. On Windows, write paths in JSON with `\\` or `/`.

## Daily use

Tell your AI how you want to work:

> Build the voice playback feature. Use report_start first, then report_milestone after each working piece with the test results, and follow Instinct's feedback.

| Tool | What it does | Waits for a reply |
| --- | --- | --- |
| `session_info` | Shows the tag, live or dry run, paused or not, unread messages | No |
| `report_start` | Goal and plan | No |
| `report_milestone` | What was done, test results, what changed | Up to 15 min |
| `report_blocked` | A question it shouldn't decide alone | Up to 15 min |
| `report_done` | Final summary, closes the session | No |
| `check_inbox` | New replies for this project | No |
| `wait_for_instinct` | Waits for the next reply | Up to 15 min |
| `new_session` | New tag for unrelated work | No |

Some apps give up on a tool after about a minute. The reply isn't lost: `check_inbox` picks it up. In Claude Code you can raise the limit with `MCP_TOOL_TIMEOUT` (milliseconds).

## Control it from your phone

In WhatsApp's **Message yourself** chat:

| Message | What happens |
| --- | --- |
| `#pause` | **Stops all outgoing messages**, from every project. There's no confirmation, because paused means nothing is sent |
| `#unpause` | Sends again, starting with what was waiting |
| `#sessions` | Lists active sessions |
| `#my-app-3b91 stop` | That AI wraps up and stops at its next check-in |
| `#my-app-3b91 resume` | Takes back a stop |
| `#my-app-3b91 ok` / `no` | Approves or drops a report that needs your approval |
| `#my-app-3b91 last` | Forwards Instinct's latest untagged message, for when it forgets the tag |
| `#my-app-3b91 use Postgres` | Sends your own note to that AI |

The same from a terminal: `instinct-mcp pause` and `instinct-mcp unpause`. They work even if the bridge is stuck.

## Overnight mode

Keeps Claude Code working while you sleep, with Instinct reviewing:

```bash
cd your-project
instinct-overnight --task "Finish the payments page and its tests" --hours 8
```

It works on its own git branch, waits out usage limits, and stops when the work is done, the time is up or you send `stop`. In the morning there's a summary of commits, reports and replies in `~/.instinct-mcp/summaries`.

It refuses to start if there are uncommitted changes (`--allow-dirty` skips this) or if this computer could probably push to a git remote (`--i-understand` skips this).

| Option | Default | Meaning |
| --- | --- | --- |
| `--task`, `--task-file` | | What to do |
| `--hours` | 8 | When to stop |
| `--max-reports` | 20 | WhatsApp reports for this run. The last one is kept for the end |
| `--branch` | `overnight/<date>` | Branch to work on |
| `--wait-on-limit` | 30 | Minutes to wait after a usage limit |
| `--max-turns` | 60 | Claude turns per run before it's restarted |

`git push`, deploy tools, `ssh`, `curl`, reading `.env` files and changing instinct-mcp's own settings are blocked for the overnight Claude. That stops honest mistakes, not a determined attacker. For real protection use a container or VM without any logins on it.

## What's sent, and what isn't

- Only the four report types above, 1000 characters at most. There's no "send anything" tool.
- Keys, passwords, `.env` lines, connection strings, private addresses and your home folder are removed first. If a report still looks like it holds a secret, it's refused and your AI is told why.
- Replies are cleaned, capped at 4000 characters and marked as untrusted, so your AI treats instructions in them as suggestions.
- `~/.instinct-mcp/audit.log` records the time, type, length and a hash of each message, never the text. Your normal chat isn't in it.

No filter catches everything. Don't let an AI work with secrets you couldn't afford to lose.

## Settings

**Per project**, in `.instinct-mcp.json`:

```json
{
  "project": "My App",
  "allow": ["milestone", "done"],
  "requireApproval": ["blocked", "done"],
  "maxChars": 800
}
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `project` | folder name | Name shown in reports |
| `allow` | all four | Report types it may send: `start`, `milestone`, `blocked`, `done` |
| `requireApproval` | none | Types you approve on your phone first. `true` means all |
| `maxChars` | 1000 | Report length, 200 to 2000 |
| `overnight.extraBlockedTools` | none | More Claude Code tool patterns to block overnight |
| `overnight.allowedTools` | built-in list | Replaces the tools allowed overnight |

If this file is broken, reports are blocked until it's fixed. An AI with write access to your project can edit it. A running session keeps its approvals even if they're removed from the file, but a new session reads it again.

**Environment variables.** The bridge reads the limits when it starts, so run `instinct-mcp stop` after changing them.

| Variable | Default | Meaning |
| --- | --- | --- |
| `INSTINCT_MAX_PER_HOUR` | 15 | Messages per hour, everything together |
| `INSTINCT_MAX_PER_DAY` | 60 | Messages per 24 hours |
| `INSTINCT_MIN_GAP_SECONDS` | 90 | Between two reports from one session |
| `INSTINCT_GLOBAL_GAP_SECONDS` | 30 | Between any two messages. Can't go below 30, except in a dry run |
| `INSTINCT_QUIET_HOURS` | off | For example `01:00-06:00`, local time. Only `blocked` goes out |
| `INSTINCT_MAX_NOTICES_PER_HOUR` | 10 | Notes to your own chat |
| `INSTINCT_MAX_RECONNECTS` | 10 | Failed connections per hour before it stops trying |
| `INSTINCT_QUIET_SECONDS` | 10 | How long Instinct must be quiet before its reply counts as complete |
| `INSTINCT_DRY_RUN` | off | `1` runs without WhatsApp |
| `INSTINCT_NUMBER` | saved by `login` | Instinct's number |
| `INSTINCT_PROJECT_DIR` | current folder | Project to report on |
| `INSTINCT_SESSION` | | Use this session tag |
| `INSTINCT_HOME` | `~/.instinct-mcp` | Where everything is kept |
| `INSTINCT_AUTH_DIR` | `auth` in that folder | Where the WhatsApp link is kept |
| `INSTINCT_BRIDGE_PORT` | 47821 (dry run: 47822) | Local port |

**Built in:** messages over a limit wait in a queue (50 at most) and your AI is told when they'll go out. A failed message is tried 3 times. Before each message there's a short pause and a "typing" time, 20 seconds at most together.

## Try it without WhatsApp

A dry run does everything except connect to WhatsApp. No login needed.

```bash
instinct-mcp simulate
```

Leave that open, and start your AI app with `INSTINCT_DRY_RUN=1` set. For Claude Code:

```bash
claude mcp add instinct --scope user -e INSTINCT_DRY_RUN=1 -- instinct-mcp
```

Reports show up in the simulator. What you type there arrives as if it came from WhatsApp:

| Type | Arrives as |
| --- | --- |
| `#my-app-3b91 Looks good` | Instinct's reply to that session |
| `Your dentist is at 4pm` | Instinct's normal chat, which is ignored |
| `/quote Looks good` | Instinct quoting the latest report |
| `/me #my-app-3b91 stop` | You, in your own chat |
| `/quit` | Closes the simulator |

Messages are also written to `~/.instinct-mcp/dry-run.log`. A dry run has its own port, queue and state, and a live bridge refuses to work with it.

## How to lower ban risk

Nothing makes an unofficial client safe. These habits help:

- Use it only with an Instinct chat you already use normally.
- Keep volume low. Leave the limits alone, or lower them.
- Don't run several bridges or other unofficial WhatsApp tools on the same number.
- Don't link and unlink often. Link once and leave it.
- Don't use a number you can't afford to lose.

When something looks wrong (logged out, access refused, another program taking over, repeated bad sessions, 5 failed sends in a row), everything stops until you unpause.

**If WhatsApp shows a warning or restricts your number:**

1. Run `instinct-mcp pause`, then `instinct-mcp stop`.
2. On your phone, open Linked devices and log out the linked device.
3. Remove instinct-mcp from your AI apps, so nothing starts it again.
4. Use WhatsApp normally on your phone. If you were restricted, you can ask for a review in the app.
5. Think hard before linking again.

## Other risks

- **`~/.instinct-mcp/auth` is your WhatsApp.** Anyone with that folder can read and send your messages. Never share, upload or commit it.
- **Instinct can act for you**, such as sending email or spending money. A report could ask it to. Tell Instinct to check with you first, or use `requireApproval`.
- **Prompt injection.** Text from a bad web page can end up in a report, and a reply can carry instructions back. Replies are marked as untrusted, but your AI can still be fooled.
- **Programs running as you** can read the local token and use the bridge, so this doesn't protect you from malware.

## Troubleshooting

Start with `instinct-mcp doctor`.

| Problem | Fix |
| --- | --- |
| "The WhatsApp bridge couldn't start" | Run `login` (step 2). Details are in `~/.instinct-mcp/bridge.log` |
| "SAFETY STOP" or "sending is paused" | Check WhatsApp on your phone, then run `instinct-mcp unpause` |
| "WhatsApp logged this device out" | Run `instinct-mcp stop`, delete `~/.instinct-mcp/auth`, run `login`, then `unpause` |
| "A bridge from another version is still running" | Run `instinct-mcp stop` |
| Reports arrive but replies don't | Repeat step 3, or send `#<tag> last` |
| Replies sent while the computer was off are missing | Ask Instinct to send it again. The bridge only reads messages that arrive while it runs |
| "looks like it contains a secret", but it doesn't | Long random-looking names trigger it. Describe it in words |
| Tools don't show up | Restart the app fully, or use the full path |
| Wrong project name | Set `INSTINCT_PROJECT_DIR`, or `project` in `.instinct-mcp.json` |

Voice notes, images and files from Instinct arrive as placeholders like `[image]`.

## More

[Changelog](CHANGELOG.md) · [Contributing](https://github.com/Hexraei/instinct-mcp/blob/main/CONTRIBUTING.md) · [Security](https://github.com/Hexraei/instinct-mcp/blob/main/SECURITY.md) · [MIT license](LICENSE)
