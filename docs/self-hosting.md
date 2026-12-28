# Self-hosting — the details

The [README](../README.md#self-hosting-quick-start) gets a server of your own running. This page holds what some servers need on top: checked images, a reverse proxy, email, your own AI, and staff accounts that sign in with a provider. Every setting is explained in [`.env.example`](../.env.example); backups are in [backup.md](./backup.md).

## Published images

Each release is also published as three images on GitHub's container registry: `ghcr.io/jagduvi1/cellarion-backend`, `ghcr.io/jagduvi1/cellarion-frontend` and `ghcr.io/jagduvi1/cellarion-rembg`, under the release's version (`1.2.3`) and under `latest`. They are built for `linux/amd64` only; on another platform (an arm64 board, for one), build from source as in the [README](../README.md#run-the-app).

`docker-compose.yml` builds these three services from source and reads no image variable. `docker-compose.images.yml` replaces each build with a published image, so name both files in every command:

```bash
docker compose -f docker-compose.yml -f docker-compose.images.yml pull
docker compose -f docker-compose.yml -f docker-compose.images.yml up -d
```

- With `-f`, Compose reads only the files named. Add `-f docker-compose.override.yml` as well if you use its local ports.
- The second file needs the `docker compose` plugin (Compose v2); `docker-compose` v1 cannot read it.
- Build-time settings (`APP_VERSION` and the `VITE_*` variables) belong to a build from source and have no effect on a published image.

Each image comes from a variable in the `.env` beside the compose files: `CELLARION_BACKEND_IMAGE`, `CELLARION_FRONTEND_IMAGE` and `CELLARION_REMBG_IMAGE`. All three are required. When one is missing or empty, Compose stops and names it; no image has a default, so nothing runs under a moving tag unless you write one there yourself.

**Verifying a release.** The release workflow signs a build provenance attestation for every image it pushes: a statement that this workflow built that image from the release's commit. A tag is a name that can be moved, while a digest names exactly one image, so a deploy can check the release first and then hand the server the digests. Run the check on your own computer, in a clone of this repository, with Node 20 or newer, `git` and the [GitHub CLI](https://cli.github.com) signed in (`gh auth login`). The clone must hold the full history: in a shallow one (`git clone --depth`), run `git fetch --unshallow` first.

```bash
node scripts/release/verify-release.mjs v1.2.3
```

It checks that the tag's commit is on `main`, reads each image's digest from the registry, and has `gh attestation verify` confirm that the release workflow built that digest from that commit, as that image. When all of it holds, it prints three lines and exits 0:

```
CELLARION_BACKEND_IMAGE=ghcr.io/jagduvi1/cellarion-backend@sha256:…
CELLARION_FRONTEND_IMAGE=ghcr.io/jagduvi1/cellarion-frontend@sha256:…
CELLARION_REMBG_IMAGE=ghcr.io/jagduvi1/cellarion-rembg@sha256:…
```

Put them in the `.env`, then pull and start with the two commands above: the server runs exactly the images that were checked. When a check fails, the script says which one, prints no image and exits non-zero. A release that was published without attestations does not pass.

**Without the check.** Write the three lines yourself, each with the version you want, for example `CELLARION_BACKEND_IMAGE=ghcr.io/jagduvi1/cellarion-backend:1.2.3`. The server then runs whatever the registry holds under that tag when it pulls.

## Running behind Traefik

Cellarion is designed to sit behind a Traefik reverse proxy on a shared Docker network called `web`. Traefik handles incoming HTTP on port 80 (SSL termination is handled upstream by Cloudflare or similar).

**Requirements:**
- A running Traefik instance connected to an external Docker network named `web`
- The `web` network must exist before starting Cellarion: `docker network create web`

The frontend service declares the following Traefik labels in `docker-compose.yml`:

```yaml
traefik.enable: "true"
traefik.docker.network: "web"
traefik.http.routers.cellarion.rule: "Host(`cellarion.app`)"
traefik.http.routers.cellarion.entrypoints: "web"
traefik.http.services.cellarion.loadbalancer.server.port: "8080"
```

The upstream port is **8080** (not 80): the frontend image is built on
`nginx/nginx-unprivileged`, whose non-root nginx cannot bind ports below 1024.

Update the `Host(...)` rule to match your own domain.

A different reverse proxy works too: send your domain to port 8080 of the `frontend` container, and set `FRONTEND_URL` and `TRUST_PROXY_HOPS` to match.

## Email

When email is set up, email verification is enabled. Cellarion sends through any SMTP server when `SMTP_HOST` and `MAIL_FROM` are set (port 587 with STARTTLS by default; see [`.env.example`](../.env.example)), and otherwise through Mailgun's API when `MAILGUN_API_KEY` and `MAILGUN_DOMAIN` are set.

- New users receive a verification link after registering and cannot log in until they click it.
- The link expires after **24 hours**. A resend option is available on the login page and the `/verify-email` page.
- If your provider's SMTP password expires (an API key with an expiry date), set `SMTP_PASS_EXPIRES=YYYY-MM-DD`. The contact address set in SuperAdmin → Settings gets an email 30, 14, 7, 3 and 1 day before, and on the day, and SuperAdmin → Services shows the date. Without a new key, all email stops on that day.
- When a contact address is set in SuperAdmin → Settings, it gets a short email for each new support ticket and each reply from a ticket's author, so a ticket never waits unseen. The email names a member's ticket by its category only; what they wrote stays in the app. Turn it off under SuperAdmin → Settings → Support ticket emails.
- The contact address also gets an email within about a minute when an admin-only action happens (an account's roles change, an install setting changes) or something happens to an account that holds a role (a sign-in from an address it has not used before, a password change or reset, a new API token, a connected assistant). The email names the account and what happened, never the address a request came from. SuperAdmin → Audit Log lists the same events. At most one email every 10 minutes; what happens in between comes in the next one.
- **Tripwire accounts** (SuperAdmin → Audit Log): mark an ordinary member account that nobody uses as bait. Nobody has a reason to sign in to it, ask for its password or use its API token, so whatever it does, and every attempt to sign in to it or reset its password, is emailed to the contact address at once. Which account it is, is stored only as a fingerprint keyed with `JWT_SECRET`, so a copy of the database does not show it. After changing `JWT_SECRET` the fingerprints no longer match: the contact address is told, and the account has to be added again.
- If no email is set up, registration issues a token immediately.

**Existing users:** After enabling verification on a running instance, existing accounts will have `emailVerified: false` and will be locked out. Run this once in the MongoDB shell to restore access:

```js
db.users.updateMany({ emailVerified: { $exists: false } }, { $set: { emailVerified: true } })
```

## Your own AI (OpenAI-compatible endpoints)

Self-hosters who prefer not to use an Anthropic API key can point every LLM feature (cellar chat, label scan, import lookup, drink-window / price / profile suggestions) at any endpoint that speaks the OpenAI chat-completions API — Ollama, LM Studio, vLLM, LiteLLM, or OpenAI itself:

```bash
AI_PROVIDER=openai
OPENAI_BASE_URL=http://host.docker.internal:11434/v1   # your endpoint's /v1 root
AI_MODEL=llama3.1:70b                                   # any model your server hosts
AI_VISION_MODEL=qwen2.5-vl:32b                          # optional — used for label scanning
```

Wine **embeddings** (the semantic-search half of cellar chat) can independently be moved off Voyage AI the same way:

```bash
EMBEDDING_PROVIDER=openai
EMBEDDING_MODEL=nomic-embed-text   # any embedding model your server hosts
EMBEDDING_DIMENSION=768            # MUST be that model's real vector size
# EMBEDDING_BASE_URL / EMBEDDING_API_KEY default to OPENAI_BASE_URL / OPENAI_API_KEY
```

Notes:

- Both switches are **opt-in**: without them, nothing changes — Anthropic + Voyage remain the defaults, and they can be switched independently (e.g. local LLM + Voyage embeddings).
- `host.docker.internal` resolves out of the box only on Docker Desktop (Windows/macOS). On a Linux server, either add `extra_hosts: ["host.docker.internal:host-gateway"]` to the backend service in your compose file, or point `OPENAI_BASE_URL` at the host's LAN IP or a service on the compose network.
- The AI usage budgets (per-user/global daily caps, import per-request cap, chat daily limit) were tuned to bound paid Anthropic spend. Against your own hardware they still apply — raise or disable them in SuperAdmin → Rate limits (`0`/`-1` = unlimited) if you don't want your local endpoint metered.
- The admin panel's Claude model settings are ignored in openai mode (the model comes from `AI_MODEL`); the configurable AI **prompts** still apply.
- Label scanning needs a vision-capable model. Extraction quality depends heavily on the model you host — smaller local models will misread more labels than Claude does.
- The stored vectors have the embedding dimension. After changing `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, or `EMBEDDING_DIMENSION`, run a **full** embedding job (SuperAdmin → AI) — it re-embeds every wine in place (search keeps working meanwhile) and then removes the old vectors. Every returned vector is validated against `EMBEDDING_DIMENSION`, so a wrong value fails loudly instead of corrupting search.
- How close a wine lies to a member's own wines (the MCP tool `wine_fit`) is told only when at least 50 wines in the registry have a vector and a tasting profile and are not that member's own, so a server with one household does not show it.
- **Privacy note for multi-user instances:** the bundled Privacy Policy names Anthropic and Voyage AI as the AI sub-processors. Pointing these vars at your own local endpoint (Ollama/vLLM on your hardware) removes third-party AI processing entirely — but if you point them at a remote third-party service (e.g. OpenAI or a hosted proxy), you are responsible for updating your instance's privacy policy and user consent accordingly.

### Notes about wines in your language

The tasting note of a wine and the note under its drink window are written in English. Under *SuperAdmin → AI → Language for AI-written wine texts* you choose one more language: German, French, Swedish, Norwegian Bokmål, Dutch or Estonian. New texts are then translated as they are written, and *Translate the texts you have already* does the others, also those from the Registry Bridge.

Your own AI provider does the work, up to ten texts in a call, so it costs what your provider takes; you can stop it and start again later. The English text always stays: search and similar wines read it, and a reader can switch to it on the page or for good in *Settings*.

## Staff that sign in with Google or OIDC only

A staff account (any role beyond the member's, or the `SUPER_ADMIN_EMAIL` address) that has no password and signs in with a provider this install offers is never given a password by the "Forgot password" email. It also cannot create what is confirmed with the account password: API tokens, climate devices, light controllers and registry keys. An account that needs those sets its password before it becomes staff. One that is staff already stops being staff for that moment (an admin takes the role off, or `SUPER_ADMIN_EMAIL` is cleared), sets the password, and is made staff again.

A sign-in the install does not offer (its settings are not there, or it is of another `OIDC_ISSUER`) does not count, so such an account is sent the email like any other. A staff member who can no longer use the provider account itself needs an admin to take the role off first.
