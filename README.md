![Instinct connected through MCP to Claude, ChatGPT, Cursor, Antigravity and Codex](https://raw.githubusercontent.com/Hexraei/instinct-mcp/main/docs/banner.png)

# instinct-mcp

[![Tests](https://github.com/Hexraei/instinct-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/Hexraei/instinct-mcp/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

An MCP server that lets coding agents such as Claude Code, Cursor, Gemini CLI and Codex report to [Instinct](https://instinct.com) over WhatsApp and act on its review.

> [!WARNING]
> Beta and unofficial. Not affiliated with Instinct, WhatsApp or Meta. It uses an unofficial WhatsApp client, so **your number could be restricted or banned**. Read [Safety](https://github.com/Hexraei/instinct-mcp/blob/main/docs/safety.md) before linking your account.

## Features

- **Review loop:** your agent reports progress with test results, and Instinct's reply goes back to it.
- **Private by default:** your normal Instinct chat is never stored or shown to your agent.
- **Restricted sending:** it can only message Instinct and your own chat, with rate limits and secret removal.
- **Phone control:** pause everything, stop an agent or approve reports from WhatsApp.
- **Overnight mode:** runs Claude Code unattended on its own git branch.

## Quick start

Requires Node.js 20+ and an existing WhatsApp chat with Instinct.

1. **Install**

   ```bash
   npm install -g https://github.com/Hexraei/instinct-mcp/releases/download/v0.3.0/instinct-mcp-0.3.0.tgz
   ```

   The package isn't on npm yet. Don't install `instinct-mcp` from there until this note is gone.

2. **Link WhatsApp** using Instinct's number (digits only, with country code), then scan the QR code

   ```bash
   instinct-mcp login --number 14155550123
   ```

3. **Send Instinct this once** in WhatsApp

   > When a message starts with [DEV #something], always start your reply with that same #something tag.

4. **Add it to your agent** and restart the app

   ```bash
   claude mcp add instinct --scope user -- instinct-mcp
   ```

   For other apps, see [Configuration](https://github.com/Hexraei/instinct-mcp/blob/main/docs/configuration.md#ai-apps).

Run `instinct-mcp doctor` to check the setup. To try it without WhatsApp, use a [dry run](https://github.com/Hexraei/instinct-mcp/blob/main/docs/usage.md#dry-run).

## Usage

Ask your agent to report as it works:

> Build the voice playback feature. Send Instinct a report_start, then a report_milestone after each working piece, and follow its feedback.

| Tool | Purpose |
| --- | --- |
| `session_info` | Show the session tag and status |
| `report_start` | Share the goal and plan |
| `report_milestone` | Request a review and wait for it |
| `report_blocked` | Ask for a decision and wait for it |
| `report_done` | Send a final summary and close the session |
| `check_inbox` | Read new replies |
| `wait_for_instinct` | Wait for the next reply |
| `new_session` | Start a new session tag |

To stop all outgoing messages, send `#pause` in WhatsApp's "Message yourself" chat. Send `#unpause` to resume.

## Documentation

- [Usage](https://github.com/Hexraei/instinct-mcp/blob/main/docs/usage.md): phone commands, overnight mode, dry run, troubleshooting
- [Configuration](https://github.com/Hexraei/instinct-mcp/blob/main/docs/configuration.md): AI apps, project settings, limits
- [Safety](https://github.com/Hexraei/instinct-mcp/blob/main/docs/safety.md): ban risk, privacy, known risks
- [Changelog](CHANGELOG.md) · [Contributing](https://github.com/Hexraei/instinct-mcp/blob/main/CONTRIBUTING.md) · [Security policy](https://github.com/Hexraei/instinct-mcp/blob/main/SECURITY.md)

## License

[MIT](LICENSE)
