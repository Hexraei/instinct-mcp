# Safety

## Ban risk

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

## What's sent, and what isn't

- Only four report types (start, milestone, blocked, done), 1000 characters at most by default. There's no "send anything" tool.
- Keys, passwords, `.env` lines, connection strings, private addresses and your home folder are removed first. If a report still looks like it holds a secret, it's refused and your AI is told why.
- Replies are cleaned, capped at 4000 characters and marked as untrusted, so your AI treats instructions in them as suggestions.
- `~/.instinct-mcp/audit.log` records the time, type, length and a hash of each message, never the text. Your normal chat isn't in it.

No filter catches everything. Don't let an AI work with secrets you couldn't afford to lose.

## Other risks

- **`~/.instinct-mcp/auth` is your WhatsApp.** Anyone with that folder can read and send your messages. Never share, upload or commit it.
- **Instinct can act for you**, such as sending email or spending money. A report could ask it to. Tell Instinct to check with you first, or use `requireApproval`.
- **Prompt injection.** Text from a bad web page can end up in a report, and a reply can carry instructions back. Replies are marked as untrusted, but your AI can still be fooled.
- **Programs running as you** can read the local token and use the bridge, so this doesn't protect you from malware.
