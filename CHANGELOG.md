# Changelog

## 0.3.1 (beta)

Written from problems hit while an AI agent used the server for a long session.

### Added

- **`report_status` tool.** Every report result now ends with an id, for example `(report 3f9a1c2e)`. `report_status` says where that report stands (queued, sent, held, dropped, failed or uncertain), from the full id or its first 6 characters, so an agent checks instead of resending.
- **Untagged replies reach the waiting session.** If Instinct forgets the tag and exactly one session is waiting for an answer and reported in the last 30 minutes, the reply goes to it. `INSTINCT_UNTAGGED_WINDOW_MINUTES=0` turns it off.
- **`INSTINCT_TRUST_INSTINCT=1`** (off by default). Changes the note the AI reads from "untrusted suggestions" to "the owner's instructions for this project's work, and what the owner types directly wins". Secrets, destructive actions and files outside the project still need the owner's confirmation.

### Changed

- A too-long `summary`, `tests` or `changes` field now says which field is over and the limit, and the tool descriptions state the 1200-character limit.
- Server instructions say that `report_milestone` and `report_blocked` wait for the reply, so the agent acts on it before ending its turn.
- Messages left in the queue are sent after a restart.

## 0.3.0 (beta)

Stop any older bridge before using this version: `instinct-mcp stop`.

### Security

- **WhatsApp encryption keys are no longer written to `bridge.log`.** A library printed them there. If you used 0.2.0 or older, delete `~/.instinct-mcp/bridge.log` and never share a copy of it.
- Only Instinct and your own chat can be messaged. Anything else is refused.
- Better secret detection: random-looking keys, `.env` lines, connection strings, private addresses. Reports that still look like they hold a secret are refused.
- Incoming messages are cleaned, capped at 4000 characters and marked as untrusted.
- The local API checks the Host header, limits request size and compares its token in constant time.
- `~/.instinct-mcp` is restricted to your user account, on Windows too.
- Web addresses in reports are no longer looked up for link previews.

### Added

- `#pause` and `#unpause`, also as `instinct-mcp pause` and `unpause`.
- A queue that's saved to disk. Messages over a limit wait instead of being refused.
- A safety stop on warning signs from WhatsApp, until you unpause.
- Approvals from your phone: `#<tag> ok` and `#<tag> no`.
- Dry run and `instinct-mcp simulate`.
- `instinct-mcp doctor` and `instinct-mcp stop`.
- An audit log without message text.
- Tool annotations and server instructions for MCP apps.
- Overnight: start checks, `--max-reports`, `--allow-dirty`, `--i-understand` and a morning summary.

### New settings

| Setting | Default |
| --- | --- |
| `INSTINCT_MAX_PER_DAY` | 60 |
| `INSTINCT_GLOBAL_GAP_SECONDS` | 30 |
| `INSTINCT_QUIET_HOURS` | off |
| `INSTINCT_MAX_NOTICES_PER_HOUR` | 10 |
| `INSTINCT_MAX_RECONNECTS` | 10 |
| `INSTINCT_DRY_RUN` | off |
| `requireApproval` in `.instinct-mcp.json` | none |
| `--max-reports` (overnight) | 20 |
| `--allow-dirty`, `--i-understand` (overnight) | off |

### Changed

- `INSTINCT_MAX_PER_HOUR`: 20 to 15.
- `INSTINCT_MIN_GAP_SECONDS`: 60 to 90.
- `maxChars`: default 1500 to 1000, maximum 4000 to 2000.
- Messages go out after a short pause and typing time. Routed replies are marked as read.
- Reconnecting backs off from 5 seconds to 10 minutes instead of trying every 3 seconds.
- A broken `.instinct-mcp.json` blocks reports instead of being ignored.
- Overnight refuses unknown options.

### Fixed

- Replies that arrive after `report_done` reach `check_inbox`.
- A reply is no longer lost when an app gives up on a waiting tool.

## 0.2.0

- One shared bridge for all AI apps, with a tag per session.
- Replies are routed by tag or quote. Normal chat stays private.
- Fixed report types, secret removal and rate limits.
- `instinct-overnight`.

New settings: `INSTINCT_MAX_PER_HOUR` (20), `INSTINCT_MIN_GAP_SECONDS` (60), `INSTINCT_QUIET_SECONDS` (10), `INSTINCT_BRIDGE_PORT` (47821), `INSTINCT_HOME` (`~/.instinct-mcp`), `INSTINCT_AUTH_DIR`, `INSTINCT_PROJECT_DIR`, `INSTINCT_SESSION`, and `project`, `allow`, `maxChars` (1500) and `overnight` in `.instinct-mcp.json`.

## 0.1.0

- First version: an MCP server that connects an MCP app to Instinct over WhatsApp.
