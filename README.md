# Cellarion

**Cellarion is a wine cellar app: [cellarion.app](https://cellarion.app).** Know what you have, where each bottle lies and when to drink it. Create a free account and start; there is nothing to install. **Every feature is free, for everyone.**

- **Use it:** sign up at **[cellarion.app](https://cellarion.app)**, or press *Try the live demo* there to look around without an account. There is also an Android app on [Google Play](https://play.google.com/store/apps/details?id=app.cellarion.twa).
- **Run it yourself:** Cellarion is open source (AGPL-3.0). See [Self-Hosting](#self-hosting-quick-start).
- **Build on it:** there is a documented [API](#api-and-integrations), an [MCP server](#connect-your-ai-mcp) for AI assistants, and [add-ons](#add-ons).

Cellarion lives on voluntary support: [Supporter, Patron and Benefactor](https://cellarion.app/supporter) or [GitHub Sponsors](https://github.com/sponsors/jagduvi1). These unlock nothing extra.

## Features

**Your cellar**
- **Bottles:** vintage, price, purchase, rating and notes for each bottle, and data fields of your own for what we did not think of
- **Finding a bottle:** search that forgives typing mistakes, and filters for type, country, region, grape, vintage, drink window, rating and what you paid
- **Cellars and racks:** as many cellars as you like, in your own order, with grids, X-racks, honeycombs, stacks, open shelves and wine cabinets that match your real storage, and a 3D view of the room
- **Drink windows:** when to drink each wine and vintage, with a reminder before a bottle passes its best
- **Open bottles:** pour by the glass over several days; how long it keeps depends on how you preserve it
- **On order and reserved:** wine that has not been delivered yet, and bottles set aside for somebody or for a day
- **Pick lists:** the bottles to fetch, in the order you walk past them
- **Offline:** browse your cellar, take out bottles and move them with no signal; the changes are sent when you are back online
- **On your home screen:** Cellarion can be added to the home screen of a phone or to the Dock of a Mac, and it shows how, also on iPhone and iPad
- **Statistics:** value over time, a world map, drink windows, a dashboard you build yourself, and your year in wine every New Year
- **Import and export:** bring your bottles from Vivino, CellarTracker, Ploc, Oeno by Vintec, Ma Cave à Vins or any CSV, or from a photo of the receipt; take everything out again as JSON or as a ZIP with your photos

**Adding a wine**
- **Label scanning:** take a photo of the label and AI fills in the rest
- **Barcodes:** scan the bottle; a barcode one member has saved finds the wine for the next
- **A shared wine registry:** search that forgives typing mistakes, checks that keep out duplicates, and a way for every member to report or correct what is wrong

**AI**
- **Cellar Chat:** ask what to open tonight, or what goes with dinner; it answers from the bottles you own
- **Your own AI:** connect Claude or another assistant and let it read and manage your cellar: see [Connect your AI](#connect-your-ai-mcp)

**Together**
- **Shared cellars:** give others the right to look, or to change things too
- **Wine lists:** make a list of your wines, publish it as a page or print it as a PDF
- **Community:** discussions, reviews, recommendations, a journal and a wishlist
- **Tastings** *(early access)*: taste together, open or blind, each from their own phone, and see what everyone thought. Turn it on under *Settings → Early access*

**In the cellar room**
- **[Cellar lights](docs/cellar-lights.md):** LED strips behind the bottles light up where the wine lies ([firmware](https://github.com/jagduvi1/cellarion-lights))
- **[Climate](docs/climate-monitoring.md):** temperature and humidity from your own sensors, with an alert when something is wrong
- **[Home Assistant](https://github.com/jagduvi1/ha-cellarion):** bottles, drink windows and alerts on your dashboard

**Your data**
- **Privacy:** export everything, delete your account, no advertising, and visitor statistics without cookies. The [Privacy Policy](https://cellarion.app/privacy) says what has changed each time it does
- **Your language:** translated by the community: [help translate](#translations). More and more notes about wines are translated too, with the English one tap away

---

## Add-ons

An add-on is an app or a service, by us or by somebody else, that does something extra with a cellar. A member sees everything it asks for before they connect it, and can remove it at any time. An add-on can never delete a bottle, a rack or a cellar.

- **[See the add-ons](https://cellarion.app/add-ons)** that we have checked.
- **[Déjà Bu](https://play.google.com/store/apps/details?id=app.cellarion.scan)** is our own, for Android: point it at a label in the shop and see if you have the wine at home and how you rated it. The [source](https://github.com/jagduvi1/deja-bu) is an example you may copy from.
- **[Build your own](https://cellarion.app/developers):** the guide takes you from registering it to being listed. It may cost money, and we take no cut.

## Connect your AI (MCP)

Cellarion has a built-in **[Model Context Protocol](https://modelcontextprotocol.io)** server, so an AI assistant can work with your cellar: "what should I open tonight?", "add these six bottles", "move the Barolo to the top shelf".

- **Your cellar:** `https://cellarion.app/api/mcp`. You sign in and choose if the assistant may only read or also change things. What it changes is logged, and much of it can be undone.
- **The wine registry:** `https://cellarion.app/api/mcp/public`. Read-only, no account needed.
- **[How to connect](https://cellarion.app/connect-ai)** Claude and other assistants, step by step. Your own server shows the same page with its own address.
- Also on npm as [`cellarion-mcp`](https://www.npmjs.com/package/cellarion-mcp), and in the [MCP registry](https://registry.modelcontextprotocol.io) as `app.cellarion/cellarion` and `app.cellarion/wine-registry`.

## API and integrations

The API is documented at **[cellarion.app/developers](https://cellarion.app/developers)**, and as OpenAPI 3.1 at `/api/openapi.json`. Create a token under *Settings → API tokens*, with only the rights you need. What is documented there is stable: fields are only added, and a removal is announced six months ahead.

| You are building | Use |
|---|---|
| A dashboard, a script, an import tool | The REST API, starting with `GET /api/inventory` |
| Something that reacts when the cellar changes | The event stream, `GET /api/events/stream` |
| An app for other members | An [add-on](#add-ons) |
| An AI assistant | [MCP](#connect-your-ai-mcp) |
| A sensor or a light controller | [Climate](docs/climate-monitoring.md) and [cellar lights](docs/cellar-lights.md) |

Ready-made: [Cellarion for Home Assistant](https://github.com/jagduvi1/ha-cellarion) (HACS) and the Python client [pycellarion](https://pypi.org/project/pycellarion/).

---

## Self-Hosting (Quick Start)

> Only for people who want to run their own server. To just use Cellarion, go to **[cellarion.app](https://cellarion.app)**.

### On TrueNAS SCALE

Cellarion is in the TrueNAS SCALE app catalog (community train), so it installs and updates from the TrueNAS web interface; no Docker Compose needed.

1. In **Apps → Discover Apps**, search for **Cellarion** and click **Install**.
2. Fill in the MongoDB password, the Meilisearch master key (16 characters or more), the JWT secret (32 or more) and the **Frontend URL**: the exact address you will open Cellarion at, for example `http://192.168.1.100:30609`, or `https://cellar.example.com` behind a reverse proxy. An `https://` address also makes the sign-in cookie secure.
3. Open Cellarion and register your own account. Then make it admin: in **Apps**, open Cellarion, open a shell on the **backend** container (under Workloads) and run `node src/scripts/make-admin.js <your username or email>`. Sign out and in again.

New releases reach TrueNAS as app updates, usually within a few hours. Optional [settings](#environment-variables) go under **Additional Environment Variables** in the app's configuration.

### With Docker Compose

You need Docker with the `docker compose` plugin.

#### Run the app

```bash
git clone https://github.com/jagduvi1/Cellarion.git
cd Cellarion
cp .env.example .env
# Edit .env: set JWT_SECRET and MEILI_MASTER_KEY to long random strings
docker network create web        # once; the compose file expects it
docker compose up -d --build
```

Open http://localhost. The backend answers at http://localhost/api/health. To open it from another computer without HTTPS, set `FRONTEND_URL` to that address and `COOKIE_SECURE=false`, or signing in does not last.

On your own domain, set `FRONTEND_URL` and put a reverse proxy in front: the compose file has labels for [Traefik](docs/self-hosting.md#running-behind-traefik). `docker-compose.override.yml` opens local ports for development, so leave it out there: `docker compose -f docker-compose.yml up -d`.

#### Make yourself admin

A fresh install has no admin. Register your own account in the app, then run:

```bash
docker exec cellarion-backend node src/scripts/make-admin.js <your username or email>
```

Sign out and in again to see the admin pages. `--remove` takes the role away again. Before you make somebody admin who signs in with Google or OIDC only, read [this](docs/self-hosting.md#staff-that-sign-in-with-google-or-oidc-only).

#### Seed demo data

```bash
docker exec cellarion-backend node src/seed-demo.js
```

This creates a small wine registry, a cellar with bottles, and two accounts: `admin@cellarion.app` / `Admin1234!demo` and `user@cellarion.app` / `User1234!demo`. The passwords are public, so never do this on a server others can reach.

#### Stop

```bash
docker compose down          # keep data
docker compose down -v       # also remove all volumes (wipes the database)
```

### Upgrade

```bash
git pull
docker compose up -d --build
```

Read the [release notes](https://github.com/jagduvi1/Cellarion/releases) first: each has a part for self-hosters. Coming from v1.241.0 or earlier, also follow the steps in [v1.242.0](https://github.com/jagduvi1/Cellarion/releases/tag/v1.242.0), where the Qdrant container was retired.

Take [backups](docs/backup.md) before you need them.

### Published images

Each release is also published as images on GitHub's container registry (`linux/amd64`), so you do not have to build. `docker-compose.images.yml` uses them, and `scripts/release/verify-release.mjs` checks that an image was built from the release. [Published images](docs/self-hosting.md#published-images) has the commands.

### Shared wine registry for self-hosters (Registry Bridge)

A server of your own starts with an empty wine registry. The **Registry Bridge** connects it to the shared one on cellarion.app, one wine at a time: its wines appear when you add a bottle, and the one you pick is copied to your database with its tasting profile and drink windows. Copies are refreshed weekly, and your own changes to them are kept. Corrections your users file go back to the shared registry. There is no bulk download.

1. Sign in on [cellarion.app](https://cellarion.app), open **Settings → Connect a self-hosted Cellarion**, accept the Registry Data Terms and create a key (two per account, shown once).
2. Add the two lines to your `.env` and restart the backend:

```
REGISTRY_BRIDGE_URL=https://cellarion.app
REGISTRY_BRIDGE_KEY=cbr_…
```

The limits and the protocol are in [docs/registry-bridge.md](docs/registry-bridge.md), the terms at [cellarion.app/terms](https://cellarion.app/terms).

---

## Environment Variables

Copy `.env.example` to `.env`. **It explains every setting.** Only two are required:

| Variable | Description |
|----------|-------------|
| `JWT_SECRET` | Long random string that signs the sessions |
| `MEILI_MASTER_KEY` | Long random string for the search engine |

What people most often add:

| For | Variables | Notes |
|-----|-----------|-------|
| Your own address | `FRONTEND_URL`, `COOKIE_SECURE`, `TRUST_PROXY_HOPS` | Set `COOKIE_SECURE=false` only if you open it without HTTPS |
| Label scanning and Cellar Chat | `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY` | Without them the app works, but not these two. Or use [your own AI](docs/self-hosting.md#your-own-ai-openai-compatible-endpoints): Ollama, vLLM, LM Studio and others |
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Any SMTP server, or Mailgun's API. Turns on [email verification](docs/self-hosting.md#email) |
| Who gets in | `DEMO_ENABLED`, `PASSWORD_SIGNUP_ENABLED` | On a private server, set both to `false` once you have your accounts: no demo for visitors, no new sign-ups with a password |
| Sign in with Google, or your own provider | `GOOGLE_*`, `OIDC_*` | Pocket ID, Authentik, Keycloak, Zitadel, Authelia |
| Super admin | `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_IPS` | System settings, AI models and limits |
| Shared wine registry | `REGISTRY_BRIDGE_*` | See [Registry Bridge](#shared-wine-registry-for-self-hosters-registry-bridge) |
| Push notifications | `VAPID_*` | |
| Sensors and lights | `CLIMATE_*`, `LIGHTS_MAX_CONTROLLERS_PER_USER` | Limits, and how long readings are kept |
| Visitor statistics | `UMAMI_*`, `VITE_UMAMI_*` | Your own Umami, without cookies: `--profile analytics` |
| Payments | `STRIPE_*` | Only if you want supporters of your own |

---

## Development

### Stack

| Part | Technology |
|------|-----------|
| Frontend | React 19, React Router 7, Vite 7, served by nginx |
| Backend | Node.js 24, Express 4, Mongoose 9 |
| Database | MongoDB 7. It also holds the wine vectors for the AI search |
| Search | Meilisearch |
| AI | Anthropic Claude and Voyage embeddings, both replaceable |
| Photos | rembg, a small Python service that removes the background |

### Where things are

```
Cellarion/
├── backend/src/
│   ├── models/        # Mongoose schemas
│   ├── routes/        # REST routes; admin/ and somm/ need those roles
│   ├── services/      # The work itself, shared by the routes and the MCP tools
│   ├── mcp/           # The MCP server and its tools
│   ├── openapi/       # The public API's document and the developer guide
│   ├── middleware/    # Sign-in, roles, access to a cellar
│   ├── config/        # Settings, limits, feature flags, error codes
│   └── utils/
├── frontend/src/
│   ├── pages/         # One screen each
│   ├── components/    # Shared parts
│   ├── api/           # Every call to the backend goes through here
│   └── locales/       # Texts; Weblate writes all but en
├── cellarion-mcp/     # The npm package
├── mcp-registry/      # Our entries in the MCP registry
├── firmware/          # ESPHome example for a climate sensor
├── rembg/             # Background removal
├── scripts/           # Release and repository checks
└── docs/              # How the harder parts work
```

Start with [docs/README.md](docs/README.md), the index of the documents.

### Words

| Word | Meaning |
|------|---------|
| **WineDefinition** | A wine in the shared registry, without a vintage |
| **Bottle** | Somebody's bottle: points to a wine and adds vintage, price, rating, notes and place |
| **Cellar** | A named collection of bottles. One owner, and others with the right to look or to edit |
| **Rack** | A place for bottles in a cellar |
| **WineVintageProfile** | The drink window of a wine in one vintage |
| **Taxonomy** | The countries, regions, appellations and grapes a wine can have |

| Role | Can |
|------|-----|
| **user** | Manage their own cellars, and the ones shared with them |
| **sommelier** | Also curate drink windows, prices and tasting profiles in the registry |
| **admin** | Also manage the registry, users, photos and tickets |
| **super admin** | Also change system settings, limits and AI models |

### Tests

```bash
cd frontend && npm test      # Vitest
cd backend && npm test       # Jest
```

Both run once and stop. Pull requests need both to pass.

## Contributing

Bug fixes, features, documentation and translations are welcome. **[CONTRIBUTING.md](CONTRIBUTING.md)** has the full guide. In short:

1. Fork the repo and create a branch off `main` (`feat/`, `fix/`, `docs/`…)
2. Make your change, with tests, and run both suites
3. Try it in Docker: `docker compose up --build`
4. Sign your commits with `git commit -s` ([Developer Certificate of Origin](https://developercertificate.org/))
5. Open a pull request against `main`

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

### Translations

[![Translation status](https://hosted.weblate.org/widget/cellarion/frontend/svg-badge.svg)](https://hosted.weblate.org/engage/cellarion/)

The community translates Cellarion with **[Weblate](https://hosted.weblate.org/engage/cellarion/)**, in the browser: no Git and no code.

| Language | What it needs |
|---|---|
| **French, German** | Readers. The texts were written by AI, so the work is to read and correct them |
| **Swedish, Norwegian Bokmål** | Most of it is translated: the rest, and a second pair of eyes |
| **Spanish, Portuguese, Dutch, Estonian** | Just begun: translators, from the top |
| **Another language** | Ask for it in Weblate and start |

**[TRANSLATING.md](TRANSLATING.md)** has the guidelines and tells when a language appears in the app. Please don't open pull requests that edit translation files; they conflict with Weblate.

## Reporting a Vulnerability

Please do not open a public issue for a security problem. Use GitHub's [private vulnerability reporting](https://github.com/jagduvi1/Cellarion/security/advisories/new), or email **info@cellarion.app** with "SECURITY" in the subject. **[SECURITY.md](SECURITY.md)** says what happens then.

## License

[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE). You are free to use, change and self-host Cellarion, and even to offer it as a service. The one condition: if you run a changed version for other people, you must make your source available to them.

One exception: the example code of the developer guide (the samples on `/developers` and `backend/src/openapi/example-add-on.mjs`) is under [MIT-0](https://spdx.org/licenses/MIT-0.html), so you can copy it into a program of your own, whatever its license.

---

Cellarion is developed together with [Claude Code](https://claude.com/claude-code) by Anthropic.
