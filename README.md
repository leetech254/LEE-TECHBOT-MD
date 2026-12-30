<div align="center">
  <h1>LEE TECHBOT</h1>
  <a href="https://git.io/typing-svg">
    <img src="https://readme-typing-svg.demolab.com?font=Rockwell&size=34&pause=1000&color=33ff00&center=true&width=700&height=60&lines=Multi+Device+WhatsApp+Bot;Powerful+%7C+Fast+%7C+Reliable;Built+by+LEE+TECH" alt="LEE TECHBOT">
  </a>
  <br>
  <img src="https://raw.githubusercontent.com/networkserver06-commits/LEE-TECHBOT-MD/main/assets/bot_image.jpg" alt="LEE TECHBOT" width="520">
  <br><br>
  <a href="https://github.com/leetech254/LEE-TECHBOT-MD/fork"><img src="https://img.shields.io/badge/Fork%20Repository-24292e?style=for-the-badge&logo=github&logoColor=white" alt="Fork repository"></a>
  <a href="https://github.com/leetech254/LEE-TECHBOT-MD/archive/refs/heads/main.zip"><img src="https://img.shields.io/badge/Download%20ZIP-2ea043?style=for-the-badge&logo=github&logoColor=white" alt="Download ZIP"></a>
  <a href="https://heroku.com/deploy?template=https://github.com/leetech254/LEE-TECHBOT-MD"><img src="https://www.herokucdn.com/deploy/button.svg" alt="Deploy to Heroku"></a>
  <br>
  <a href="https://bothost.devs.surf"><img src="https://img.shields.io/badge/OUR%20PLATFORM-0891b2?style=for-the-badge&logo=rocket&logoColor=white" alt="Our Platform"></a>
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
- **Heroku / ephemeral hosts:** attach PostgreSQL and configure durable database auth storage before pairing.

### Deployment options

<div align="center">

| Provider | Deploy / join |
|---|---|
| **Heroku** | <a href="https://heroku.com/deploy?template=https://github.com/leetech254/LEE-TECHBOT-MD"><img src="https://img.shields.io/badge/Deploy%20to%20Heroku-6762A6?style=for-the-badge&logo=heroku&logoColor=white" alt="Deploy to Heroku"></a> |
| **Railway** | <a href="https://railway.app/new"><img src="https://img.shields.io/badge/Railway-0B0D0E?style=for-the-badge&logo=railway&logoColor=white" alt="Deploy on Railway"></a> |
| **Render** | <a href="https://render.com"><img src="https://img.shields.io/badge/Render-0099ff?style=for-the-badge&logo=render&logoColor=white" alt="Deploy on Render"></a> |
| **Koyeb** | <a href="https://app.koyeb.com/deploy"><img src="https://img.shields.io/badge/Koyeb-6C4CF1?style=for-the-badge&logo=koyeb&logoColor=white" alt="Deploy on Koyeb"></a> |
| **Katabump** | <a href="https://rl.katabump.fr/2db624"><img src="https://img.shields.io/badge/Deploy%20on%20Katabump-5b21b6?style=for-the-badge&logo=server&logoColor=white" alt="Deploy on Katabump"></a> |
| **Bot Hosting** | <a href="https://bot-hosting.net/?aff=leetech254"><img src="https://img.shields.io/badge/Bot%20Hosting-111827?style=for-the-badge&logo=server&logoColor=white" alt="Bot Hosting referral link"></a> |
| **Our Platform** | [![Our Platform](https://img.shields.io/badge/-OUR_PLATFORM-2563eb?style=for-the-badge&logo=rocket&logoColor=white)](https://bothost.devs.surf) |</div>

For free or panel hosting, keep `AUTH_DIR` on persistent storage. On Render, configure `RENDER_EXTERNAL_URL` (or the service hostname), `HEALTHCHECK_AUTO_PING=true`, and a managed PostgreSQL `DATABASE_URL` with `AUTH_STORE=postgres`; the bot restores the WhatsApp auth snapshot before connecting and synchronizes credential updates automatically. The internal `/health` heartbeat can help with provider idle policies, but it cannot prevent provider maintenance, redeploys, or plan-level suspension.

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
- DEPLOY IN OUR PLATFORM: <https://bothost.devs.surf>
- HostKB deployment guide: [`HOSTKB.md`](HOSTKB.md)
- Upgrade notes: [`UPGRADE.md`](UPGRADE.md)
