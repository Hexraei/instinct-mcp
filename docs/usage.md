# Usage

## How it works

```
Claude Code ──> instinct-mcp ──┐
Cursor ───────> instinct-mcp ──┼──> bridge ──> WhatsApp <──> Instinct
overnight run ─────────────────┘    (one, on your computer)
```

- **One bridge** runs in the background and holds the WhatsApp link. All your AI apps share it. It starts by itself.
- **Each project gets a tag**, like `#my-app-3b91`. Reports start with `[DEV #my-app-3b91]`, and Instinct starts its reply with the same tag, so the answer reaches the right project.
- **Your normal chat stays private.** Messages without a tag are never stored and never shown to your coding AI, with one exception: while exactly one session is waiting for an answer and reported in the last 30 minutes, an untagged Instinct reply goes to it, because Instinct often forgets the tag. Set `INSTINCT_UNTAGGED_WINDOW_MINUTES=0` to turn that off.
- **It can only message two chats**: Instinct and your own "Message yourself" chat. Anything else is refused in the code that sends.

## Waiting for replies

`report_milestone`, `report_blocked` and `wait_for_instinct` wait up to 15 minutes. Some apps give up on a tool after about a minute. The reply isn't lost: `check_inbox` picks it up. In Claude Code you can raise the limit with `MCP_TOOL_TIMEOUT` (milliseconds).

## Phone commands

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

## Dry run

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

## Troubleshooting

Start with `instinct-mcp doctor`.

| Problem | Fix |
| --- | --- |
| "The WhatsApp bridge couldn't start" | Run `instinct-mcp login`. Details are in `~/.instinct-mcp/bridge.log` |
| "SAFETY STOP" or "sending is paused" | Check WhatsApp on your phone, then run `instinct-mcp unpause` |
| "WhatsApp logged this device out" | Run `instinct-mcp stop`, delete `~/.instinct-mcp/auth`, run `login`, then `unpause` |
| "A bridge from another version is still running" | Run `instinct-mcp stop` |
| Reports arrive but replies don't | Send Instinct the tag instruction from the README again, or send `#<tag> last` |
| Replies sent while the computer was off are missing | Ask Instinct to send it again. The bridge only reads messages that arrive while it runs |
| "looks like it contains a secret", but it doesn't | Long random-looking names trigger it. Describe it in words |
| Tools don't show up | Restart the app fully, or use the full path |
| Wrong project name | Set `INSTINCT_PROJECT_DIR`, or `project` in `.instinct-mcp.json` |

Voice notes, images and files from Instinct arrive as placeholders like `[image]`.
