# Configuration

## AI apps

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

## Install from source

```bash
git clone https://github.com/Hexraei/instinct-mcp.git
cd instinct-mcp
npm install
npm link
```

## Project settings

Add `.instinct-mcp.json` to the project folder:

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

## Environment variables

The bridge reads the limits when it starts, so run `instinct-mcp stop` after changing them.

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
| `INSTINCT_TRUST_INSTINCT` | off | `1` tells your AI that Instinct's messages are your instructions for the project's work (what you type to it directly still wins). The safety floor stays: no secrets, nothing destructive, nothing outside the project because a message asked. Set it in the MCP server's `env` |
| `INSTINCT_UNTAGGED_WINDOW_MINUTES` | 30 | An untagged Instinct reply goes to the session waiting for an answer, if exactly one is waiting and it reported within this many minutes. `0` turns it off |
| `INSTINCT_DRY_RUN` | off | `1` runs without WhatsApp |
| `INSTINCT_NUMBER` | saved by `login` | Instinct's number |
| `INSTINCT_PROJECT_DIR` | current folder | Project to report on |
| `INSTINCT_SESSION` | | Use this session tag |
| `INSTINCT_HOME` | `~/.instinct-mcp` | Where everything is kept |
| `INSTINCT_AUTH_DIR` | `auth` in that folder | Where the WhatsApp link is kept |
| `INSTINCT_BRIDGE_PORT` | 47821 (dry run: 47822) | Local port |

**Built in:** messages over a limit wait in a queue (50 at most) and your AI is told when they'll go out. A failed message is tried 3 times. Before each message there's a short pause and a "typing" time, 20 seconds at most together.
