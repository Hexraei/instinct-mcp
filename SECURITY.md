# Security

## Report a problem privately

Use **[Report a vulnerability](https://github.com/Hexraei/instinct-mcp/security/advisories/new)** on GitHub. Please don't open a public issue for it.

Say what could happen, how to reproduce it (use a [dry run](README.md#try-it-without-whatsapp)), and your version and operating system. This is a small project run in spare time, so a first answer can take a week.

**Never send or post these, not even privately:**

- anything from `~/.instinct-mcp/auth`. It gives full access to your WhatsApp
- `~/.instinct-mcp/token`
- `bridge.log`, especially from 0.2.0 or older, which can contain encryption keys
- phone numbers or real messages

If you already shared the auth folder or an old log, open WhatsApp > Linked devices on your phone and log out the linked device.

## In scope

- Messaging anyone other than Instinct or the owner's own chat
- Getting past the limits, the pause, the safety stop or an approval
- Secrets or personal messages leaking into reports, logs or the AI's view
- Using the local bridge from a web page or another user account
- Text in a reply escaping its untrusted markers

## Out of scope

- WhatsApp restricting a number. That's a known risk of unofficial clients
- Programs already running as your own user
- An AI being talked into something by text that was correctly marked as untrusted
- Problems in Baileys, WhatsApp or Instinct themselves. Please report those to them

## Supported versions

Only the latest release gets fixes.
