<div align="center">
  <h1>LEE TECHBOT</h1>
  <a href="https://git.io/typing-svg">
    <img src="https://readme-typing-svg.demolab.com?font=Rockwell&size=45&pause=1000&color=33ff00&center=true&width=800&height=80&lines=LEE+TECHBOT;Multi+Device+WhatsApp+Bot;Made+by+LEE+TECH" alt="LEE TECHBOT" />
  </a>
</div>

<div align="center">
  <img src="https://raw.githubusercontent.com/networkserver06-commits/LEE-TECHBOT-MD/main/assets/bot_image.jpg" alt="LEE TECHBOT" height="280">
</div>

---

<div align="center">
  <img src="https://readme-typing-svg.demolab.com/?lines=Deploy+LEE+TECHBOT;On+free+hosting+panels+easily" alt="Deploy LEE TECHBOT on free hosting panels" />
</div>

---

> ⚡ **Quick Actions**

<div align="center">

| Action | Link |
|--------|------|
| **Fork Repository** | <a href="https://github.com/networkserver06-commits/LEE-TECHBOT-MD/fork"><img src="https://img.shields.io/badge/Fork%20Repo-24292e?style=for-the-badge&logo=github&logoColor=white" alt="Fork repository"></a> |
| **Download ZIP** | <a href="https://github.com/networkserver06-commits/LEE-TECHBOT-MD/archive/refs/heads/main.zip"><img src="https://img.shields.io/badge/Download-2ea043?style=for-the-badge&logo=github&logoColor=white" alt="Download ZIP"></a> |
| **Deploy to Heroku** | <a href="https://heroku.com/deploy?template=https://github.com/leetech254/LEE-TECHBOT-MD"><img src="https://www.herokucdn.com/deploy/button.svg" alt="Deploy to Heroku"></a> |

</div>

---

> 🌐 **Free Deployment Options**

<div align="center">

| Platform | Button |
|----------|--------|
| **Katabump** | <a href="https://rl.katabump.fr/2db624"><img src="https://img.shields.io/badge/Katabump-5b21b6?style=for-the-badge&logo=server&logoColor=white" alt="Deploy on Katabump"></a> |
| **Bot Hosting** | <a href="https://bot-hosting.net/?aff=leetech254"><img src="https://img.shields.io/badge/Bot%20Hosting-111827?style=for-the-badge&logo=server&logoColor=white" alt="Deploy on Bot Hosting"></a> |

</div>

> **Recommended start command:** `npm start`
> **Node.js:** 20 or newer.
> **Important:** Free hosts may sleep, restart, or delete storage. Keep the bot’s auth/session directory persistent and run one instance only.

### Production diagnostics

Owner-only commands help verify deployment safety without exposing credentials:

- `.systemstatus` shows the detected host, Node.js process, memory, disk pressure, session storage mode, and whether a restart is safe.
- `.storage` shows local-volume and S3/Bucketeer backup state.
- `.storage test` performs a temporary local write test and verifies durable-provider access when configured.
- `/health` exposes a safe machine-readable readiness response for host monitoring. It never returns S3 credentials, pairing codes, QR data, or phone numbers.

The bot also acquires a lock inside `AUTH_DIR` so two processes cannot use the same WhatsApp session simultaneously. Startup cleanup removes only safe temporary files, stale caches, partial downloads, old logs, and expired Bad-MAC recovery folders; it never removes the active auth directory.

### One-click Heroku deployment

Use the **Deploy to Heroku** button above. Heroku reads `app.json`, creates the app automatically, provisions the Bucketeer S3 add-on, installs Node.js dependencies, and starts exactly one `web` dyno. `OWNER_NUMBER` is optional: leave it empty to let the paired WhatsApp account be recognized from the active linked session, or enter the owner’s international number for an explicit authorization fallback. Bucketeer automatically injects the S3 bucket and credentials into the app as `BUCKETEER_*` Config Vars. The bot detects those variables automatically, verifies bucket access before opening WhatsApp, restores the latest session, and completes an initial backup before connecting. If the bucket or credentials are unavailable, startup fails instead of allowing a new pairing that could be lost. Bucketeer is a paid Heroku add-on, so review its current plan price before confirming deployment. Pair the bot at the new app URL followed by `/pairing`.

AWS S3 or another S3-compatible provider can still be used manually by setting `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and, when needed, `S3_ENDPOINT`. Cloudflare R2 users should set `S3_REGION=auto` and provide the account R2 endpoint. Use a unique `S3_PREFIX` for each deployed bot.

### Cross-host deployment

The bot's direct-pairing web listener binds to `0.0.0.0` and uses `PAIRING_WEB_PORT`, then `SERVER_PORT` (panel hosts such as Bot-Hosting), then `PORT` (Heroku, Render, Railway, Koyeb and many other Node PaaS providers), then `8000` for local use. Use a **web service/process** when you want a public pairing page; a worker-only process has no public HTTP route.

| Host type | Start configuration | Port / storage notes |
|---|---|---|
| Heroku | The included `Procfile` runs `web: npm start`. | Heroku injects `PORT`. Its filesystem is ephemeral, so `AUTH_DIR` will not survive dyno replacement; use durable external session storage before relying on Heroku for a long-lived linked bot. |
| HostKB Cloud | Use the included `Dockerfile`; HostKB builds the image and runs `npm start`. | HostKB injects `PORT` and provides HTTPS/logs. Attach a persistent HostKB volume at `/app/auth`; this profile saves sessions locally without an external database. See [`HOSTKB.md`](HOSTKB.md). |
| Render / Railway / Koyeb | Set the Node web-service start command to `npm start`. | Uses `PORT`; attach persistent storage for `AUTH_DIR` if the provider offers it. |
| Bot-Hosting / panel hosts | Use `npm start` or the panel's Node startup command. | Uses `SERVER_PORT` first; expose that port through the panel's domain/proxy setting. |
| Docker / VPS | Run `npm start` and publish the service port. | Uses `PORT` or local fallback `8000`; persist `AUTH_DIR` as a volume/disk. |

For every host, use one running bot process per `AUTH_DIR`, allow outbound HTTPS/WebSocket connections to WhatsApp, and keep the service awake while pairing. This app uses a live Baileys WebSocket, so serverless functions that pause or end between requests are not supported. The direct-pair page and `/health` route share the bot's single Node process and provider-assigned port.

### Outbound advert and channel safety

Automated adverts and channel forwarding use a shared outbound queue. Deliveries are serialized, paced, capped per rolling window, and retried with backoff for transient WhatsApp or network errors. Replayed channel message IDs are suppressed, and repeated command-throttle notices are cooled down so a burst does not create a second burst of bot replies. Defaults are conservative and can be tuned with `OUTBOUND_MIN_DELAY_MS` (350 ms), `OUTBOUND_MAX_PER_WINDOW` (30), `OUTBOUND_RATE_WINDOW_MS` (60 seconds), `OUTBOUND_MAX_RETRIES` (2), `OUTBOUND_RETRY_BACKOFF_MS` (1500 ms), and `COMMAND_RATE_NOTICE_COOLDOWN_MS` (30 seconds). Use `.ownerstatus` to inspect pending outbound work, recent delivery rate, throttling, retries, and failures. These controls reduce spam and rate-limit risk but cannot guarantee immunity from WhatsApp enforcement.

---

> 🔑 **Session & Pairing**

<div align="center">

| Method | Button |
|--------|--------|
| **Pairing Site** | <a href="https://lee-techbot-mdpair-hmtloa.hostkb.com/"><img src="https://img.shields.io/badge/Pair%20WhatsApp-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="Open pairing site"></a> |

</div>

1. For bundle-based linking, open the pairing site and use **QR scan** or **Pairing code**. To link directly into the bot host instead, use the site’s **On bot host** tab and follow the section below.
2. For the bundle-based flow only, copy the complete single-line `LEE-TECHBOT~...` token sent first to WhatsApp.
3. Add it to your host environment variables:

```env
BOT_MODE=private
PREFIX=.
AUTH_DIR=./auth
SESSION_BUNDLE=LEE-TECHBOT~your_complete_session_token
```

4. Start or restart the bot with `npm start`.

### Pair directly on the bot host (third website option)

By default (`PAIRING_WEB_ENABLED=auto`), the bot serves `/pairing` on every normal boot, so its public domain answers even while a saved session is in use. With no registered session, the page opens a method selector; QR data and phone-number pairing codes are only shown after the user explicitly chooses that method. It binds to `0.0.0.0` on `PAIRING_WEB_PORT`, then `SERVER_PORT`, then `PORT`, then `8000`. Credentials save directly into `AUTH_DIR`, so no `SESSION_BUNDLE` copy is needed. If a previously saved session is rejected with 401, the bot clears that stale auth and reopens the method selector in the same process—no manual process restart. The page displays live host/API, WhatsApp connection, pairing-method, and last-check status; QR changes are polled automatically only after QR mode is selected.

For a public URL, expose this same Node service through the hosting panel's HTTP/domain feature. On Bot-Hosting.net, use the service's **Domains** tab to activate the HTTPS subdomain; the app binds to `SERVER_PORT`. On Heroku and other common PaaS services, the app reads the assigned `PORT`; the included `Procfile` declares a public `web` process. Open `<assigned-public-url>/pairing`, or enter the public service URL in the pairing site's **On bot host** tab and use **Check bot-host status**. The panel's dashboard URL is not the app URL. `PAIRING_WEB_PUBLIC_URL` is optional and only makes the bot print the assigned URL in its logs.

Set `PAIRING_WEB_ENABLED=true` to force the page on alongside explicit terminal settings, or `false` to opt out of web pairing and use terminal methods/menu. The page deliberately needs no manual access key: anyone who gets the link while pairing is open can control pairing, so keep it private. Pairing stops once linked; an unlinked window closes after 30 minutes, but the page's **Start a new pairing** button opens another window without restarting the process. Keep `AUTH_DIR` on persistent storage and run only one bot process against it. **Heroku-specific:** the process and port binding work through the included `Procfile`, but Heroku dyno disk is ephemeral; without a durable external auth store, WhatsApp login credentials can be lost when the dyno is replaced. Do not treat a passing `/health` check as proof that the auth directory is persistent.

For hosts without an interactive console, leave the default `auto` setting and expose the HTTP domain/port. If a host cannot expose HTTP, set `PAIRING_WEB_ENABLED=false` and use one of these environment configurations:

```env
# Direct QR pairing; scan the QR displayed in the host console/logs
AUTH_METHOD=qr
AUTH_DIR=./auth
```

```env
# Direct phone-number code pairing
AUTH_METHOD=pair
PHONE_NUMBER=254712345678
AUTH_DIR=./auth
```

Keep `AUTH_DIR` on persistent host storage and run only one bot process against it. If you want the interactive menu instead of automatic website startup, set `SESSION_TERMINAL_PROMPT=true`; option **3** starts the host page. For console-only pairing, set `AUTH_METHOD=qr` or provide `PHONE_NUMBER` with `AUTH_METHOD=pair`.

### Troubleshooting updates and occupied ports

If startup reports `EADDRINUSE` for `SERVER_PORT`/`PORT`, another process still owns the pairing web listener. Stop the app completely in the hosting panel, confirm the old console process has exited, and start exactly one instance. Check that the panel startup command, PM2, or a custom `RESTART_COMMAND` is not launching a second copy. Keep the existing `AUTH_DIR`; do not delete or regenerate the WhatsApp session to fix a port collision. Repeated WhatsApp 503/428 disconnects can be transient, but if they continue, first rule out multiple bot processes using the same `AUTH_DIR` and ensure the host permits outbound WebSocket connections.

The updater compares local files with the fetched `origin/main` version. Files already identical to that version (for example, files copied by an earlier ZIP update) are safe to normalize during the update; genuinely different source edits are still protected from being overwritten.

> Never share `SESSION_BUNDLE`, commit `.env`, or run multiple bot processes with the same auth directory.

---

> 🛠️ **Useful Commands**

```text
.menu                 # Show the full command menu
.help <command>       # Command help
.ping                 # Check response speed
.health               # Check bot health
.mode private         # Restrict use to owner and sudo users
.tostatus hello 👋    # Post text to WhatsApp Status
.create a cinematic mountain sunrise with a lake reflection
.create logo a clean blue-and-silver logo for LEE TECH
.logo minimalist logo for a coffee shop named Sunrise
.antilink on all silent  # Silently delete links in this group
.antilink action warn    # Or: delete, kick, ban
.antilink threshold 3
.antilink get            # Show mode, action, threshold, silence, and domain rules
```

Anti-link configuration is saved per group. Use `.antilink set <all|scam|whatsapp|telegram|custom> [silent|loud] [allow domains] [deny domains]` to tune link rules; `.antilink off` pauses enforcement without erasing those settings, and `.antilink on` resumes them. Silent mode suppresses only the deleted-link notice; configured warning/removal actions still run. The bot must be a group admin to delete links or remove members. The linked owner can also manage a group from DM using `.antilink <group-number|group-jid> <setting>`.

Image creation is available through `.create`, `.design`, `.imagine`, `.flux`, `.dalle`, `.logo`, and `.firelogo`. The default image endpoint is configurable with `IMAGE_GENERATION_URL` (an HTTPS URL template containing `{prompt}`); an optional bearer token can be set with `IMAGE_GENERATION_API_KEY`. Image requests have a timeout and a 12 MB response cap; provider/network errors return actionable feedback instead of leaving the command hanging.

The bot also includes group moderation, anti-link controls, stickers, downloads, text-to-speech, AI integrations, games, media tools, and owner-only group management.

---

> 💬 **Community & Support**

<div align="center">

| Platform | Link |
|----------|------|
| **WhatsApp Group** | <a href="https://chat.whatsapp.com/HyRgJzzjaVrI1ofiuKDHS2?s=cl&p=a&mlu=4&ilr=4"><img src="https://img.shields.io/badge/WhatsApp%20Group-25D366?style=for-the-badge&logo=whatsapp&logoColor=white" alt="Join WhatsApp group"></a> |
| **Telegram** | <a href="https://t.me/techleetel"><img src="https://img.shields.io/badge/Telegram-229ED9?style=for-the-badge&logo=telegram&logoColor=white" alt="Join Telegram"></a> |
| **YouTube** | <a href="https://www.youtube.com/@techlee-z2f"><img src="https://img.shields.io/badge/YouTube-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Visit YouTube channel"></a> |

</div>

---

> ⚠️ **Disclaimer**

LEE TECHBOT is an unofficial WhatsApp automation project and is not affiliated with WhatsApp or Meta. Use it responsibly, do not spam, and follow WhatsApp’s terms and applicable laws. Account restrictions or bans are possible.

<div align="center">
  <sub>Built with Baileys by <a href="https://github.com/networkserver06-commits">LEE TECH</a></sub>
</div>
