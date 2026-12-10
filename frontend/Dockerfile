# ── Stage 1: build React app ──────────────────────────────────────────────────
# Digest-pinned (security audit L-11); Dependabot's docker ecosystem bumps it.
FROM node:24-alpine@sha256:0b019592717d952c939500c73f855a8441f7b6d0b9ad4b4cdcaf086c7de477c4 AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps

COPY . .

# APP_VERSION is passed by CI but not read by the frontend (useVersion hook
# fetches /api/health instead). Kept as a placeholder for future image labels.
ARG APP_VERSION=

# Umami analytics (optional): if these are set at build time, the Analytics component
# injects the tracker script. Empty values are a no-op (no script, no CSP impact).
ARG VITE_UMAMI_URL=
ARG VITE_UMAMI_WEBSITE_ID=
# Pins the address in share links and canonical/SEO meta tags (config/siteUrl.js).
# Empty: the address the app is opened at, so one image serves every install.
ARG VITE_SITE_URL=
ENV VITE_UMAMI_URL=$VITE_UMAMI_URL \
    VITE_UMAMI_WEBSITE_ID=$VITE_UMAMI_WEBSITE_ID \
    VITE_SITE_URL=$VITE_SITE_URL

RUN npm run build

# ── Stage 2: serve with nginx ─────────────────────────────────────────────────
# Unprivileged variant: master + workers run as the non-root `nginx` user
# (uid 101), so an nginx compromise never holds root in the container (audit
# L-25). Non-root cannot bind <1024, so the server listens on 8080 — compose
# and Traefik map onto that port.
# Published under Docker Hub's `nginx/` organisation. The `nginxinc/` one no
# longer receives tags, so a pin there never gets an update offered.
FROM nginx/nginx-unprivileged:alpine@sha256:0f745d7ec5cb09d75655840bbb697623f07feff3a35c5d9125c2275639c5bf55

COPY --from=builder /app/dist /usr/share/nginx/html
# The stock main config with more connections per worker (see its header).
COPY nginx-main.conf /etc/nginx/nginx.conf
# A template, not the config itself: the image's entrypoint renders it into
# conf.d/default.conf at start, filling ${NGINX_LOCAL_RESOLVERS} from the
# container's /etc/resolv.conf (see the upstream block in nginx.conf). Only
# names of set environment variables are substituted, so nginx's own
# $variables are left alone. The entrypoint fills the variable only when
# asked to (NGINX_ENTRYPOINT_LOCAL_RESOLVERS); a value set in the
# environment wins over the file.
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
# The one host search engines may index; every other host answers with
# X-Robots-Tag: noindex (the $robots_tag map in robots-tag.conf). A self-hoster
# who wants their own public install in search results sets this to its bare
# host name (no scheme, no port) in the frontend's environment.
ENV CELLARION_INDEXABLE_HOST=cellarion.app
COPY nginx.conf /etc/nginx/templates/default.conf.template
# Rendered first (00-), next to default.conf: defines $robots_tag even for an
# install that mounts its own nginx.conf.
COPY robots-tag.conf /etc/nginx/templates/00-robots-tag.conf.template
# Shared security-header snippet, include'd by every HTML-serving location.
# Lives outside conf.d/ so nginx does not auto-load it a second time at the
# http{} level.
COPY security-headers.conf /etc/nginx/snippets/security-headers.conf

EXPOSE 8080

CMD ["nginx", "-g", "daemon off;"]
