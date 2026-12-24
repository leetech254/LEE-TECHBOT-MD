# LEE TECHBOT

<div align="center">
  <img src="https://raw.githubusercontent.com/networkserver06-commits/LEE-TECHBOT-MD/main/assets/bot_image.jpg" alt="LEE TECHBOT" height="280">
</div>

A multi-device WhatsApp bot built with Baileys. It includes moderation, media downloads, image creation, AI tools, games, status tools, and owner controls.

## Requirements

- Node.js 20 or newer
- One persistent `AUTH_DIR` per bot process
- Outbound HTTPS and WebSocket access

## Install

```bash
git clone https://github.com/leetech254/LEE-TECHBOT-MD.git
cd LEE-TECHBOT-MD
npm install
cp .env.example .env
npm start
```

Set at least the owner number and prefix in `.env` when needed:

```env
OWNER_NUMBER=254712345678
PREFIX=.
AUTH_DIR=./auth
```

Never commit `.env`, `auth/`, session bundles, or credentials.

## Pairing

On an interactive terminal, start the bot and choose the connection method:

1. Paste a saved session bundle.
2. Enter a phone number and receive a WhatsApp pairing code.
3. Open the bot-host pairing page and choose QR or phone code.

For phone-code pairing, type either format when prompted:

```text
254116553618
+254116553618
```

No phone-number environment variable is required for interactive pairing. The number is normalized automatically.

For hosts without interactive input, use one of these configurations instead:

```env
# Phone-code pairing
AUTH_METHOD=pair
PHONE_NUMBER=254116553618
```

```env
# QR pairing in the host console
AUTH_METHOD=qr
```

To explicitly enable the web pairing page on a hosted service:

```env
PAIRING_WEB_ENABLED=true
```

The default is manual selection; web pairing does not start automatically unless explicitly enabled. Keep the pairing URL private and run only one process per `AUTH_DIR`.

## Hosting

Use `npm start` for a web-capable host. The pairing service uses `PAIRING_WEB_PORT`, then `SERVER_PORT`, then `PORT`, and finally port `8000`. Publish the service port when using a panel or cloud host.

- **Docker / VPS:** persist `AUTH_DIR` as a volume.
- **HostKB:** attach persistent storage at `/app/auth`; see [`HOSTKB.md`](HOSTKB.md).
- **Heroku / ephemeral hosts:** configure durable S3-compatible auth storage before pairing.

### Recommended providers

- [Katabump](https://rl.katabump.fr/2db624)
- [Bot Hosting](https://bot-hosting.net/?aff=leetech254) — referral link

## Useful commands

```text
.menu                 Full command menu
.help <command>       Command help
.ping                 Response speed
.health               Runtime health
.create <description> Generate an image
.create logo <brief>  Generate a logo
.song <query>         Download audio
.play <query>         Download audio
.video <query>        Download video
.vv / .vv2            View-once media tools
```

The menu audit currently verifies all **250 catalog commands** as routed.

## Checks

```bash
npm test
npm run audit:menu -- --strict
```

## Storage and safety

Use `.systemstatus` and `.storage` for owner-only diagnostics. Keep credentials private, avoid running duplicate instances, and use the bot responsibly. LEE TECHBOT is an unofficial WhatsApp automation project and is not affiliated with WhatsApp or Meta.

## Links

- Repository: <https://github.com/leetech254/LEE-TECHBOT-MD>
- HostKB deployment guide: [`HOSTKB.md`](HOSTKB.md)
- Upgrade notes: [`UPGRADE.md`](UPGRADE.md)
