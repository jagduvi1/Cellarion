# MCP OAuth 2.1 — connector authorization server

Lets **claude.ai / ChatGPT / Claude Desktop** connect to Cellarion's MCP
endpoint with one click ("Add connector → paste `https://cellarion.app/api/mcp`
→ approve"), instead of a user pasting a `cel_` token. Cellarion acts as both
the OAuth **resource server** (`/api/mcp`) and the **authorization server**.

Standards: OAuth 2.1 + PKCE (RFC 7636, S256 only) + Dynamic Client Registration
(RFC 7591) + AS metadata (RFC 8414) + protected-resource metadata (RFC 9728) +
resource indicators (RFC 8707). MCP Authorization spec (2025-06-18).

## How it fits the existing token model

An OAuth access token **is a scoped, expiring `cel_` `ApiToken`** (`origin:
'oauth'`). So it flows through the same auth path as a user-minted PAT: the
per-tool registry filter decides which tools an AI connection sees, and instant
revoke works. Settings lists an AI connection among the user's API tokens and
an add-on in a list of its own (see Connecting an add-on). The additions are
`expiresAt` (1h access token) + `refreshTokenHash` (rotated every refresh) +
`oauthClientId` + `resource`, and `audience` and `consent` on an add-on's key.

What confines an AI connection to `/api/mcp` is the audience rule in
`middleware/apiTokenAuth.js` (`audienceRefusal`), not the `SCOPE_ALLOWLIST`:
its scopes `read`, `consume` and `write` also have rules for REST routes, and
the audience rule refuses those before the scopes are looked at. Nothing about
the REST surface changes.

## Two audiences

A key is issued for one of two surfaces, and the client's own `OAuthClient` row
decides which. The request and the browser never do.

| `audience` on the client row and its keys | The key reaches | Rights |
|---|---|---|
| absent (an AI connection) | the MCP endpoint only | `read`, `consume`, `write` |
| `api` (an add-on) | the REST API only, never `/api/mcp` | from the list in `config/addOnRights.js`: `identity` always, the others only when they are in the `scopes` on the client's row |

Dynamic Client Registration can never set `audience` or `scopes`: `/register`
stores a fixed list of fields. An add-on's row is made when a signed-in member
registers the add-on (`POST /api/add-ons`, `services/addOnOps.js`), which also
writes the `AddOn` row that says who built it and what it is. The client row
holds the add-on's name, its rights, its return addresses, the salt of the ids it
knows its members by (`GET /api/add-ons/me`) and, for one that runs on a server,
the hash of its secret. It has no `expiresAt`, so it is never reaped as unused,
and no reference to the member who built it.

**Stopping an add-on.** An admin can stop one at `/admin/add-ons`
(`services/addOnAdmin.js`). `stopped` on the client row then answers for it
everywhere: its requests get `403 addon_stopped`, the approve page says why, and
`/token` answers `invalid_client`, on which an app keeps its keys. Nothing else is
touched, so started again it works for everybody who had connected it. Its builder and
those members are told both times. While one is stopped its builder can register no
other and cannot remove it.

**The add-on every server has.** Our own app for a phone, *Déjà Bu*, is not
registered by anybody: `config/builtInAddOn.js` holds what it says about itself,
and `services/builtInAddOn.js` writes its client row at every start, with the same
id on every server (`addon_deja_bu`) and no secret. It has no `AddOn` row and so no
owner: it is in nobody's list, and no member can change or remove it or register
another add-on under its name. A member connects and removes it like any other,
and the same switch closes it. Its return address is `…/connected` on
cellarion.app and `…/connected/own` on every other server (`FRONTEND_URL` decides):
the comment on `returnAddress` says why no server may accept both.

No other add-on can give the app's own host as its website, its privacy policy or a
return address, and an AI client that calls itself Déjà Bu is shown without a name.
An add-on somebody had registered as Déjà Bu before keeps what it has. The app's id
is public and it has no secret, so any program can ask in its name: the approve page
says to allow it only after pressing Connect in the app.

The calls each right opens are its rules in `middleware/apiTokenAuth.js`. Beside
those a key can only end itself (`DELETE /api/tokens/self`). On a route that
another right would open, it is told which one: `403 addon_right_missing`.

The cellars an add-on adds to, and the ones a wine check counts, are those the
member owns or may edit (`editableCellars` in `utils/cellarAccess.js`): what a
personal token and a connected assistant reach too. A cellar the member may only
view is answered like one that does not exist. The add-on is told that a cellar is
shared (`userRole`), not whose it is. A wine check also tells whether the one wine
is on the member's own wishlist, and for which years; no right shows the list.

A wine that is told (`wine_tell`, `services/apiWineTell.js`) becomes a row of that
member's own, which waits for a curator; on a server that does not check its
members' wines it is public at once. While it waits, nothing an add-on is answered
shows that another member told the same wine. Only the curators' queue puts such
rows together, and it shows how many people told a wine, never who
(`services/wineTips.js`).

**Rights are judged live.** An add-on's key lists the rights its member
approved, but `middleware/apiTokenAuth.js` reads the add-on's client row on
every request and counts only the ones that row still has (`identity` always
counts). An edit that takes a right away also takes it off the stored keys; the
live check is what holds for a key made while the edit was running. A right the
builder takes away ends at the next request, and so does every key when the row
is deleted: it is answered `401` like a revoked one. `/token` follows the same
row. A code gives only the approved rights that are left, and nothing at all
when the return address it was sent to is no longer registered; a refresh names
only the rights that are left. No other key costs that extra read, and nothing
in this paragraph applies to an AI connection.

**The switch.** Add-ons sit behind the feature flag `addOns`
(SuperAdmin → Feature flags). While it is off:

- `/api/add-ons` answers `404`, except `/api/add-ons/connected`: a member can
  always see what they connected, and remove it. `/api/wines/check` answers `404`
  too;
- `/authorize` sends the browser of anybody who asks for an add-on, known or not,
  on to `/add-ons/connect` with the request as it came. The page asks its reader to
  sign in, asks the server, and says that the link leads to no add-on;
- `/approve` and `/token` answer an add-on as they answer an add-on they do not
  know;
- an add-on's key counts as one without rights, so it can only end itself;
- `/revoke` works as always;
- the API document and the guide on `/developers` do not mention add-ons.

In the state *Only me* (`superadmin`) all of this stays true for everybody but
the account with the address `SUPER_ADMIN_EMAIL`, so our own app can be tried on a
live server. No answer to a member or a stranger says that it is so: every one is
that of the state off, headers included. For that one account the pages, the
approval and its own keys work, from any address: `SUPER_ADMIN_IPS` guards the
SuperAdmin panel only, and the phone an add-on runs on has another one. That is why
`/authorize`, which knows nobody, does not judge the request in either state. The
API document and `/developers` are the same for every reader, so they do not
mention add-ons to that account either (`services/featureAccess.js`).

- Déjà Bu is the only add-on that works then. One that a member registered while
  add-ons were open stays closed for that account too, or its builder would be
  handed a key of it.
- It reaches the cellars that account owns, and none that is shared with it: what
  an add-on adds stands in the owner's log and data export.
- Another account with the admin role is told by the records an administrator can
  always read: the audit log has the change of the flag and what the super admin
  does with the feature, and the MCP usage page lists the tools of one that has
  any. They are kept whole on purpose.

AI connections, personal tokens and device tokens are the same in every state of
the flag.

`resource` on a key is a record of what the consent named. It is not compared
when the key is used, because the address follows `FRONTEND_URL`.

## Connecting an add-on

**The page.** `/authorize` sends the browser to `/add-ons/connect` with the same
parameters the AI page gets. Neither address holds a name: the page asks the server
who is asking (`GET /api/add-ons/consent`, for an assistant `GET
/api/mcp/oauth/consent`). It shows what the builder says about the add-on, whether Cellarion
has checked it and when (or, for our own app, that it is ours), and the list of what the
add-on gets. The member allows the whole list or cancels. Only a right the builder marked as
optional has a box, and it is not ticked beforehand. (The add-on's `needs` holds the
others.) `/approve` takes the rights the member allowed and the `version` of what the page
showed, and answers `400 addon_rights_required` when one that is not optional is missing. If the add-on was edited
meanwhile it answers `409 addon_changed`, and the page shows the add-on again.
Cancel works whatever else is refused, as long as the add-on and its return
address are still there. When one of them is gone, both answers get `400
addon_link_invalid`: there is no place to send the member. A member who creates an
account on the way, and has to confirm their email address first, does not come
back to the request: they press Connect in the add-on again.

**The check.** A builder makes a page for the add-on and asks for the check
(`services/addOnPage.js`). An admin says yes or no in *Admin → Add-ons*
(`services/addOnCheck.js`). A yes gives the add-on the mark, lifts the limit of members,
and copies its page to where everybody sees it: `GET /api/add-ons/directory`, no sign-in
needed. The mark is about the add-on as it was read. A new name, operator, website,
privacy policy, right or return address takes it away by itself, until the next yes
(`services/addOnChecked.js`).

**The error page.** When the client id is an add-on's (`addon_…`) and `/authorize`
does not know it while add-ons are open to members, or its return address is not one of the registered ones, the
browser goes to `/add-ons/connect?error=invalid_client` or `?error=redirect_uri`:
Cellarion's own page, never the address in the request. So does a request that
would make the address of the page longer than 2500 characters
(`?error=request_too_long`): keep `state` short. Every other mistake goes back to
the add-on as a standard OAuth error. An unknown AI client gets the JSON answer.

**The limits** (`ADDON_LIMITS` in `config/addOnRights.js`):

| Limit | Number | At the limit |
|---|---|---|
| Members of an add-on that Cellarion has not checked | 25 | `/approve` answers `409 addon_full`, `/token` `invalid_grant` |
| Add-ons one member can have connected | 20 | `/approve` answers `409 addon_connections_full`, `/token` `invalid_grant` |
| Keys one member can hold for one add-on (phone, tablet, reinstall) | 5 | the oldest ends |
| Wine checks of one add-on for one member in a day (UTC); each wine of a list is one | 500 | `429 addon_daily_limit` |
| Bottles and wishes one add-on adds and wines it tells for one member in a day, together | 100 | `429 addon_daily_limit` |
| Bottles it marks as drunk for one member in a day | 20 | `429 addon_daily_limit` |
| Bottles it changes or moves for one member in a day | 300 | `429 addon_daily_limit` |
| Told wines of one member that wait for a curator | 30, of them 20 by one add-on | `429 told_wines_waiting` |
| Registry wines created by those | 20, or the member's own allowance when that is less | `429 new_wine_limit` |

A member counts among the 25 for 30 days after their keys were last issued or
refreshed, also when the connection has ended, whoever ended it. So an add-on
cannot make room by ending its keys, and a member who comes back within that time
still has their place. After it the place is free. They can still come back, until
somebody else has it: then the connect page says so, and a refresh answers
`invalid_grant`. Whoever uses the add-on is never refused, also when it lost
Cellarion's mark with more members than fit. The places are looked at before a key is
stored and once more after it; the next two limits only before it, so connections
made at the same moment can go a little past those. The daily ones are
counted by the add-on and not by its key (`services/addOnUsage.js`): connecting
again gives no new allowance.

**Taking a right back.** An optional right that is asked for and not ticked is taken off
every key the member has for the add-on, on all their devices. A right that is
not asked for this time stays as it is. To take back one that is not optional, the member
removes the add-on. Keys from before a builder made a right required keep what was allowed then.

**The receipt.** The code, and then the key, keeps what the member agreed to
(`consent`): when, the rights, the add-on's name, who runs it, its website and
privacy policy, what it said it costs, and whether Cellarion had checked it. The
server takes the facts from its own rows, never from the request; the rights are
the ones the member allowed, checked against the add-on's row. It does not change when
the builder edits the add-on or a right is taken away, it stays on an ended key,
and it is in the member's data export.

**The list.** `GET /api/add-ons/connected` lists the add-ons a member has
connected, one entry for each, whatever the number of keys. `DELETE
/api/add-ons/connected/:clientId` ends all its keys and the codes it has not used.

**Sign in with Cellarion.** An add-on whose library asks for the scope `openid` gets
an ID token beside its keys (`services/idToken.js`): signed with RS256, good for an
hour, with the member's id in that add-on as `sub`, the user name and the language.
It says nothing that `GET /api/add-ons/me` does not. The server makes the signing key
at the first sign-in and another one every 90 days (`models/OAuthSigningKey.js`); the
private half is encrypted with a key made from `JWT_SECRET`. The old public key stays
readable until its last token has ended. After a change of `JWT_SECRET` the server
makes a new key by itself. An AI connection never gets an ID token.

**For builders** everything is in one place, the chapter *Build an add-on* on
[/developers](https://cellarion.app/developers#section/Build-an-add-on): how to
connect a member, how to refresh, what each refusal means, how to use the
connection as a login, and an add-on to copy. It is written in
`backend/src/openapi/guide.js` and shown while the feature is open.

## Endpoints

| Path | What |
|---|---|
| `GET /.well-known/oauth-authorization-server` | RFC 8414 AS metadata (**at origin root**) |
| `GET /.well-known/oauth-protected-resource/api/mcp` | RFC 9728 PRM (**at origin root**) |
| `GET /.well-known/openid-configuration` | OpenID Connect Discovery, for add-ons (**at origin root**) |
| `GET /api/mcp/oauth/keys` | the public keys of the ID tokens |
| `POST /api/mcp/oauth/register` | Dynamic Client Registration |
| `GET  /api/mcp/oauth/authorize` | validates request → 302 to the consent page of that kind of client |
| `GET  /api/mcp/oauth/consent` | the name of the AI client that asks, for the consent page (JWT-only) |
| `POST /api/mcp/oauth/approve` | the logged-in user's consent → mints a code (JWT-only) |
| `POST /api/mcp/oauth/token` | code exchange + refresh rotation |
| `POST /api/mcp/oauth/revoke` | RFC 7009 revocation |
| `/connect-ai/authorize` (frontend) | the consent screen for an AI client |
| `/add-ons/connect` (frontend) | the consent screen for an add-on |
| `GET /api/add-ons/consent` | what that screen shows (JWT-only) |
| `GET /api/add-ons/connected`, `DELETE …/connected/:clientId` | the member's add-ons, and removing one (JWT-only) |

The flow of an AI client: it hits `/api/mcp` with no token → **401 + `WWW-Authenticate:
Bearer resource_metadata="…"`** → client fetches PRM → AS metadata → registers
(DCR) → opens `/authorize` in the user's browser → backend 302s to
`/connect-ai/authorize` → user logs in (inline) + approves → `/approve` mints a
single-use code → client exchanges it at `/token` with its PKCE verifier → gets
a `cel_` access token + refresh token → uses the access token on `/api/mcp`.

## ⚠️ PROD deployment steps (only Johan can do these)

Deploying the image with nothing configured is a **safe no-op** — the endpoints
exist but nobody reaches the two root `.well-known` paths until nginx is told to
proxy them. `frontend/nginx.conf` in the image does; this is for a proxy of your
own in front of it. Do the nginx change, then it's live. No new env vars, containers,
ports, or migrations.

### 1. nginx (the one required change) — `docker-compose.prod.yml` frontend

The frontend nginx serves the SPA at `/` and proxies `/api` to the backend. The
two OAuth discovery documents live at the **origin root** (spec-mandated), so
nginx must proxy them to the backend too — otherwise they fall through to the
SPA `index.html` and every connect attempt fails discovery. Add, alongside the
existing `/api` proxy block:

```nginx
# MCP OAuth discovery — must reach the backend, not the SPA.
location /.well-known/oauth-authorization-server {
    proxy_pass http://backend:5000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
# Only for "Sign in with Cellarion".
location = /.well-known/openid-configuration {
    proxy_pass http://backend:5000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
location /.well-known/oauth-protected-resource {
    proxy_pass http://backend:5000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

(The `/authorize`, `/token`, `/register`, `/revoke` endpoints are under
`/api/mcp/oauth/*` and are already covered by the existing `/api` proxy — no
extra rule needed. `/connect-ai/authorize` and `/add-ons/connect` are normal SPA
routes.)

Everything else is already in place: prod `FRONTEND_URL=https://cellarion.app`
(the issuer + all endpoint URLs derive from it), TLS via Traefik (all endpoints
+ redirect URIs are HTTPS), and the backend is fronted at the same origin.

### 2. Verify after deploy

```bash
curl -s https://cellarion.app/.well-known/oauth-authorization-server | jq .issuer
# → "https://cellarion.app"
curl -s https://cellarion.app/.well-known/oauth-protected-resource/api/mcp | jq .resource
# → "https://cellarion.app/api/mcp"
curl -si -X POST https://cellarion.app/api/mcp | grep -i www-authenticate
# → WWW-Authenticate: Bearer resource_metadata="https://cellarion.app/.well-known/oauth-protected-resource/api/mcp"
```

Then add the connector in Claude/ChatGPT with URL `https://cellarion.app/api/mcp`
and confirm the consent screen appears and a tool call works.

### 3. WAF / egress note

If a WAF (Cloudflare, etc.) fronts `cellarion.app`, Anthropic's connector calls
come from `160.79.104.0/21` and must reach both the discovery docs and the
token/authorize endpoints. Discovery is unauthenticated GET — don't let a bot
rule block it.

## Security model (six things worth knowing)

1. **PKCE S256 is mandatory** — `plain` is never advertised or accepted;
   verifier checked in constant time against the stored challenge.
2. **redirect_uri is exact-matched** against the addresses on the client's row
   (from `/register`, or from the add-on's registration), validated *before* any
   redirect (no open-redirect / code leak). https or loopback only.
3. **Codes are single-use** (atomic `consumedAt` claim) and 5-minute-lived, and
   bound to one client + redirect_uri + user + scopes + resource.
4. **Refresh tokens rotate** on every use (OAuth 2.1 §4.3.1) — the old access
   token dies immediately. The old refresh token works once more within a minute,
   for a client whose answer was lost; for an add-on until one of the new keys has
   been used. Replayed after that it is `invalid_grant`, and the connection ends. The
   token names its connection, signed, so this also holds for one that was replaced
   many rotations ago.
5. **Consent is a logged-in user's decision** — `/approve` is JWT-only,
   re-validates the whole request server-side, and demo accounts are blocked. A
   session from before a password change approves nothing.
6. **Everything is revocable + bounded** — instant revoke (per token, or the
   user deletes it in Settings), a per-account cap of 20 AI connections and, apart
   from them, 20 add-ons, and the tokens are covered by GDPR export +
   account-deletion erasure.

## Rollback

Remove the two nginx `location` blocks and reload nginx — discovery stops
resolving, so no new connections can be established. Existing connections keep
working until their tokens are revoked (or revoke them in bulk by deleting the
`OAuthClient` rows / the `origin:'oauth'` `ApiToken`s). When only the AI
connections are to end, leave out the rows with `audience: 'api'` in both
collections: those are add-ons.
