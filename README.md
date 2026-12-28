# Cablegram Community Server

[![CI](https://github.com/seep-labs/cablegram-server/actions/workflows/ci.yml/badge.svg)](https://github.com/seep-labs/cablegram-server/actions/workflows/ci.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-blue)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)](CONTRIBUTING.md)

Cablegram Community is the open-source, self-hosted control-plane server for Cablegram households. It lets your phone and TV pair, manage profiles and profile locks, sync your video catalog, play videos directly over your home LAN or from your own Telegram channel, and use your phone as a TV remote.

<p align="center">
  <a href="https://github.com/seep-labs/cablegram-apps"><img src="https://raw.githubusercontent.com/seep-labs/cablegram-apps/main/docs/screenshots/hero.png" width="800" alt="Cablegram: the TV library and the phone remote"></a>
</p>

The phone and TV apps are open source too, in [cablegram-apps](https://github.com/seep-labs/cablegram-apps). If Cablegram is useful to you, a ⭐ on either repository helps other people find it.

## What Is Included in Community

- **Device-based sign-in:** First-start setup code for your first phone, and existing-phone approval for additional phones (no email server or OAuth setup required).
- **TV pairing and trust levels:** 6-digit PIN / QR pairing, Home TV vs. Temporary TV trust with automatic expiry.
- **Profiles and privacy:** Household profiles, optional profile PINs, profile lock switch requests, and per-attempt phone approval for private videos.
- **Plain catalog and manual metadata:** Register phone-local and Telegram videos, organize collections and My List, and edit titles, years, and summaries manually.
- **Direct LAN and Telegram playback:** Stream directly from your phone over LAN TLS or from your linked Telegram library channel.
- **Remote control and watch progress:** WebSocket and HTTP remote commands, live playback state, and per-profile resume positions.

## Quick Start with Docker Compose

You need a computer with [Docker](https://docs.docker.com/get-started/get-docker/) 24 or later and Docker Compose v2, and the [Cablegram apps](https://github.com/seep-labs/cablegram-apps#get-the-apps) on your phone and TV.

1. Get the code:
   ```bash
   git clone https://github.com/seep-labs/cablegram-server && cd cablegram-server
   ```
   Then start the server in one of two ways:

   - **On your home network only** (no domain needed):
     ```bash
     docker compose -f docker-compose.lan.yml up -d
     ```
     Your server URL is `http://<IP address of this computer>:3000`, for example `http://192.168.1.20:3000`.
   - **With your own domain and HTTPS:** run `cp .env.example .env`, set `CABLEGRAM_DOMAIN` and `PUBLIC_BASE_URL` in `.env` to your domain, then:
     ```bash
     docker compose up -d
     ```
2. View the first-start setup code printed in the server logs:
   ```bash
   docker compose logs cablegram
   ```
   If the logs show more than one code, use the last one. A restart before setup replaces the code.
3. In the Cablegram phone app, choose **Join a server** at the bottom of the sign-in screen. Enter your server URL, then the 6-digit setup code on the next screen.
4. On the TV's **Pair this TV** screen, choose **Use your own server** and enter the same URL. Ignore the PIN shown before that: it belongs to the hosted service. Then enter the new PIN in the phone app, in the **TV code** field.

If you ever lose all signed-in phones, mint a new recovery setup code from the server host:
```bash
docker compose exec cablegram node dist/apps/community/src/index.js setup-code
```

See [`docs/self-hosting.md`](docs/self-hosting.md) for full configuration, LAN-only mode, Telegram setup, backups, and upgrades.

## Building and Testing from Source

Requires Node.js 22+:

```bash
npm install
npm run build
npm test
```

## Support the project

Cablegram is free and open source. If it makes your movie nights easier, you can help cover server costs and keep development going on [Ko-fi](https://ko-fi.com/cablegram).

## License

Cablegram Community Server is licensed under the [GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`).
