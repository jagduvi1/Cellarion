# Registry Bridge (protocol v1)

The Registry Bridge lets a self-hosted Cellarion use the shared wine registry on
cellarion.app without ever receiving the registry as a whole. Think of a bonded
warehouse: the goods stay inside, an install holds a permit, draws out the single
wines its owner actually adds, and can send goods back in (requests, corrections,
values read from labels). There is no bulk endpoint, no snapshot and no global
change feed, by design.

The code is open (this repository, AGPL-3.0); access is closed: keys are issued to
verified accounts under the [Registry Data Terms](https://cellarion.app/terms), are
revocable, and are subject to quotas and the same reading counters as every other
reader.

## Apps: the Registry API

Other apps use the same protocol with an **app key** (`BridgeKey.kind: 'app'`),
created in Settings → "Build an app on the registry" with the app's name and website.
They call it at `/api/registry/v1`, documented as its own OpenAPI document at
`/api/registry/openapi.json` and on [/developers/registry](https://cellarion.app/developers/registry).
The key decides what a reply holds, never the path (`services/registryAppView.js`):

- An app key gets the open layer of the Registry Data Terms, open data under the ODbL:
  each wine's identity, its page `url`, the description as the public page shows it,
  and its public values. Not the style sentence beside it: that is the structured
  profile in words.
- Every app reply carries a `licence` block with the attribution to show.
- With `?include=image`, a wine carries a member's own photo of its label: one a
  member uploaded of their bottle. A picture with a credit (someone else's, shown with
  permission), one attached straight to the wine by an admin or a curator, a link
  elsewhere or an inline picture is never handed on.
- Never drink windows, the structured profile or the community rating; no LWIN code.
- App keys always speak protocol v2. Each account has two app keys besides its two
  install keys, with the same quotas, terms acceptance and revocation.
- A photo that arrives inline through any key is re-encoded on arrival
  (`services/requestPhoto.js`), so no camera data is stored.

`openapi/registryContract.test.js` holds the real app to the document, as
`openapi/contract.test.js` does for the personal API.

## Getting a key

1. Sign in on cellarion.app, open **Settings → Connect a self-hosted Cellarion**.
2. Accept the Registry Data Terms, name your install, confirm your password.
3. Copy the two lines into your install's `.env` and restart the backend:

```
REGISTRY_BRIDGE_URL=https://cellarion.app
REGISTRY_BRIDGE_KEY=cbr_…
```

Two keys per account. The key is shown once; only its hash is stored.

## Requests

All routes live under `https://cellarion.app/api/bridge/v1`, need
`Authorization: Bearer cbr_…`, and accept an optional `X-Cellarion-Instance: <host>`
header that names your install in the readers report and on contributions.

| Route | Purpose | Quota (per key, per UTC day) |
|---|---|---|
| `GET /me` | Key, quotas and today's spend | — |
| `GET /search?q=` | Up to 10 identities matching `q` (2–120 chars) | 600 |
| `GET /wines/:id` | One wine in full: identity, profile, reviewed drink windows, published values | 300 |
| `POST /wines/changes` | `{ ids: [≤5000], since: ISO }` → which of those changed, which were removed | 1 |
| `POST /requests` | `{ wineName, sourceUrl, image? }` → a wine request into the hosted queue; `image` is a link or an inline label photo (≤ 500,000 characters) | 50 (shared) |
| `GET /requests?ids=` | Up to 50 ids from `POST /requests` → `{ id, status, notes, wine }` for each that this key's owner filed over the bridge; `wine` is the registry identity a resolved request was linked to | — |
| `POST /corrections` | `{ wineId, fields, reason, evidenceUrl }` → an admin-reviewed proposal | 50 (shared) |
| `POST /values` | `{ wineId, keyName \| keyId, value, reason, evidenceUrl, vintage? }` → a value suggestion | 50 (shared) |
| `POST /contributions` | `{ ref, name, producer, country?, region?, appellation?, type?, classification?, colour?, sweetness?, lwin?, grapes?, image?, windows? }` → a wine the install created, into the same hosted queue as `/requests`. `ref` is the install's own id for the wine: the same `ref` still pending answers `200` with that request. `image` is an inline picture only (`data:image/…`, ≤ 500,000 characters). `windows` use the shape `GET /wines/:id` serves (year vintages from 1900 to this year, at most 30). Answers with the request's `status`: `resolved` at once when the registry already has the wine, else `pending`. The outcome is read through `GET /requests`. Refused with `403 banned` for an account banned from contributing | 50 (shared) |

Burst limit: 60 requests per minute per key. Once per 30 days the owner can open an
**import window** from Settings that multiplies every daily quota by five for 24
hours, for importing a whole cellar.

### Responses

- Search items: `{ id, slug, producer, name, type, appellation, classification, region, country, grapes, image, imageCredit }`. Identities only; no profiles travel in search results.
- A wine: the identity above plus `lwin`, `communityRating`, `updatedAt`, `profile` (`body`, `tannin`, `acidity`, `sweetness`, the same four on five steps as `bodyLevel`, `tanninLevel`, `acidityLevel`, `sweetnessLevel` (1 to 5; null or absent where a wine is not assessed that closely, and then the word alone stands; a level fits the word beside it: light or low covers 1 to 2, medium 2 to 4, full or high 4 to 5, dry 1, off-dry 2 to 3, sweet 4 to 5, and a copy keeps a level only where it fits), `flavors`, `foodPairings`, `description`, `source`, `generatedAt`, `verifiedAt`), `windows` (per vintage: `early`, `peak`, `late` phases; `relative: true` rows hold year offsets from purchase for non-vintage wines) and `values` (published registry values: `key`, `value`, `wineValue`, `overrides`).
- Changes: `{ since, checkedAt, checked, changed: [{ id, updatedAt }], removed: [id] }`. A wine counts as changed when its record, one of its reviewed `windows` or one of its published `values` changed after `since`. `updatedAt` is the latest of those three, which can be later than the `updatedAt` a fetch returns for the record itself. Skip a fetch when your copy was synced at or after it, and use `checkedAt`, the registry's clock, as your next `since`. Windows and values count from 2026-10-14; a `since` before that reports every window and value change, so copies that missed one catch up. `removed` means the id no longer exists as a wine (merged away or quarantined); keep your local copy and stop refreshing it.
- Errors: `401 no_key | invalid_key`, `400 invalid`, `404 not_found`, `409 conflict`, `429 quota | burst | rate_limited` (with `resetAt` on quota), `403 banned`.

Images are referenced by URL, never sent as bytes.

## What never crosses

Bulk listings or paging of the registry, snapshots or exports, a feed of all changes,
embeddings and the similarity graph, sommelier notes behind a drink window, curator
identities.

Canary rows are excluded from `/search` and from change answers, so nothing leads an
install to one. A canary fetched **by id** is served like any other wine — that is
the path a copier walks, and the fetch raises an admin alert at once (at most one
notification per key per day; every hit is audited).

## How reading is watched

Every wine fetched through a key is counted as a distinct wine for that key and day,
alongside every other reader of the registry. The daily readers report names keys
that read far beyond a household's pace, and a fetch of a canary wine (a wine that
exists only to detect copying, never reachable through search or add-bottle) alerts
the admins immediately. A key that walks the registry is revoked and the account
flagged; the terms every key holder accepted cover the rest.

## Privacy

A key and its usage counters are personal data of the account holder: they are in
the account export, deleted with the account, and usage rows expire after 90 days.
Your users' own bottles never travel over the bridge; only registry records, the
corrections and requests your install forwards, and the wines its admins choose to
contribute (identity, picture and drink windows, no bottles and no notes).

## Client side (what a connected install does)

With the two `.env` lines set, the self-hosted backend switches its bridge client on
(`backend/src/services/registryBridgeClient.js` for transport,
`backend/src/services/registryBridge.js` for the logic). Nothing changes for its
users until they search.

- **Add-bottle search.** Local results come first, as before. Below them, under
  "From the shared registry", up to ten identities that this install does not hold
  yet (already-copied wines are filtered out). The same applies on the wishlist page.
  Searches are cached for a minute per query so quota is not spent on every keystroke.
- **Label scans.** A front or back label scan on Add bottle or Add to wishlist lists
  the registry's wines for the read producer and name under the scan card, when
  nothing on the install that is a registry copy matched the label. That is one
  search per scan at most, and none when a registry copy matched.
- **MCP.** `search_registry` lists the registry's wines the install does not hold
  yet (`not_on_this_install`, with a `registry_id`; signed-in callers only),
  `resolve_wine` offers them as `shared_registry` on the same rule as a scan, and
  `copy_registry_wine` copies one in through the same code as `POST /api/bridge/adopt`.
- **Adoption.** Picking a registry row calls `POST /api/bridge/adopt` on the install,
  which fetches that one wine and creates a local wine with `createdVia: 'bridge'`
  and `registryId` set: identity, tasting profile, reviewed drink windows (as
  reviewed rows) and published values (keys are matched by name locally, created as
  accepted when missing). The dedup key is computed the same way a typed wine gets
  it, so a later manual add finds the copy instead of creating a twin. A local wine
  typed earlier with the same key is linked, not duplicated, and a locally curated
  profile is kept. The label image is a URL into cellarion.app, never copied.
- **Local enrichment stays away.** The install's own AI enrichment skips wines with
  `registryId`; the registry's profile is the source of truth for them.
- **Weekly refresh.** Monday 06:30 UTC the install sends the ids it holds (one
  change check; chunks of 5,000) and re-fetches the changed ones, skipping any whose
  local copy is already at or past the registry's version. The "since" point is an
  install-level watermark kept in site config, and it only advances after a run that
  fetched everything it meant to — so a run cut short by quota resumes rather than
  losing the wines it skipped. Wines the registry
  reports removed are marked `registryRemovedAt` and left alone.
- **Local changes win.** The refresh only replaces what the bridge wrote and nobody
  on the install has touched since: identity fields follow the registry only while
  the copy is unedited locally; a drink window or a public value set by someone on
  the install (or changed after the last sync) stays; a profile curated on the
  install after the last sync stays. A seeded placeholder window (no dates, no note)
  is not an edit, so the registry still fills it. Rows the bridge wrote are
  recognisable by their note, "From the shared registry (cellarion.app)".
- **Refresh switch.** `REGISTRY_BRIDGE_REFRESH=off` in the install's `.env` stops the
  weekly refresh entirely: copies stay exactly as copied, and removed-from-registry
  marks stop too. Accepted values are `off` (also `false`, `0`, `no`, `never`,
  `none`) and `weekly` (also `on`, `true`, `1`); anything else is ignored with a
  warning rather than read as "on". Without the env value, an admin of the install
  can switch it on the Settings card (stored in the install's site config, read at
  each run). The env value always wins; the card says so when it does.
- **What the refresh will not touch.** Only rows the bridge itself wrote and nobody
  has changed since: a bridge row carries the note "From the shared registry
  (cellarion.app)" and the same stamp as the wine's `registrySyncedAt`. A drink
  window or public value set by someone on the install, a bridge row edited
  afterwards, a profile curated locally after the last sync, and identity fields on a
  locally edited copy all stay. A wine the registry has no picture for never blanks
  one the install already shows.
- **Contributions flow back.** A field correction or a value suggestion filed on the
  install for an adopted wine is also sent to the hosted queues, and a new-wine
  request is forwarded too, with its label photo. The photo is re-encoded before it
  leaves (WebP, at most 1200 px), so no camera metadata (EXIF, GPS) goes with it. All
  fire-and-forget: the local record stands alone if the hosted side is unreachable.
- **Requests come back answered.** The install keeps the id the registry gives a
  forwarded request and asks about its pending ones every hour (`GET /requests`). When
  a request is approved on cellarion.app, the install copies the wine and finishes its
  own request against it exactly as an admin resolve on the install would: the
  requester is notified, and any bottles an import left waiting on it move onto the
  wine. A decline comes back with its reason. A request an admin on the install
  decides first keeps that decision. Requests forwarded before this existed carry no
  registry id and are resolved by hand.
- **Wines made on the install can be contributed.** An admin of the install can offer a
  wine created there (never a registry copy, a pending or a draft row) from its page, or
  every such wine at once from Settings. The offer carries the identity the install
  holds, the wine's picture (re-encoded like a request photo) and the drink windows
  reviewed there (year vintages only, NV offsets stay), plus its classification, colour,
  label sweetness term and LWIN for the curator to see. On cellarion.app it lands in the
  wine-request queue; nothing is published as sent. Approval may adjust the wine to the
  registry's rules or link it to a wine the registry already has. A wine the registry
  has under the same producer, name and appellation is linked at once, without waiting
  for an admin (also when only one of the two states an appellation, and the registry
  has one wine of that name); if the two state a different country, type, colour,
  sweetness or tier, a person decides. The offers that wait are compared again every
  night. The windows then wait
  in the maturity queue as a SUGGESTION beside each vintage's window, never in it: a
  curator sees it, may use it as a starting point, and only the window the curator sets
  is published. The install asks about its offers every hour at :47 (`GET /requests`):
  an approved one LINKS the wine on the install to the registry wine (`registryId`), so
  its bottles stay where they are, the approved identity replaces the local one, and
  later corrections flow up like any copy's. A window set on the install stays, and so
  does a tasting profile curated there (at the link and at every later refresh); a
  classification, LWIN, colour, region or grapes the registry wine lacks are kept for as
  long as the registry wine has none of its own (a region only while the country stays).
  If the install already holds a copy of the approved wine, the offer is marked as
  a duplicate and merging the two is left to a person; once that copy is gone, the next
  sync links the wine. A decline comes back with its reason. An offer the registry no
  longer knows (a key from another account, say) ends as failed after 48 checks (two
  days while fewer than 50 offers wait), and one whose link keeps failing here after
  five tries. Sending stops ten short of the day's contribution allowance, which the
  install's own requests and corrections share, and the calls of one run are spaced
  under the burst limit; the rest stay queued for the next hourly run, and a wine that
  repeatedly gets no answer goes to the back of the queue and, after five tries, ends as
  failed. An admin can take an offer back before it is sent: it is then left out of
  "offer every wine" and can still be offered again from its page.
- **Public pages of copies point at the registry.** An install reachable from the
  internet serves its wines' public pages like any Cellarion. For a copy, the page
  served to search engines names the wine's page on cellarion.app as canonical (by
  the slug the registry last sent, kept in `registrySlug`, else by `registryId`), and
  the install's sitemap leaves copies out. Search engines then index the registry's
  page once, not a duplicate on every connected install. A copy the registry has
  removed is a local wine from then on, with its own page and a place in the sitemap.
- **No bulk download.** Nothing is copied when the key is set: registry wines appear in
  the add-bottle search straight away and a wine is copied when someone picks it. The
  Monday run only refreshes wines already copied.
- **Settings.** A "Shared wine registry" card shows the connection (key prefix, copies
  held, today's quota use, last refresh) or, when not connected, the three steps.

Failure mode is always local-only: a missing key, a bad key, a quota refusal or a
network problem never produces an error on add-bottle, only fewer results. Quota and
key refusals pause the client's requests for a few minutes so a closed door is not
hammered; the Settings card says so.

## When a reader looks like a copier

The operator's side — the signals, the admin page and the ladder of responses
— is in [registry-bridge-enforcement.md](registry-bridge-enforcement.md).
