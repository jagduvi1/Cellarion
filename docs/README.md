# Cellarion — Architecture Docs

Deep-dive writeups of features that have non-obvious internals. Aimed at a developer who's reading the code and wants the *why* and the *shape* before drilling into specific files.

To install and run Cellarion, see the [README](../README.md); to change the code, [CONTRIBUTING.md](../CONTRIBUTING.md).

## Docs

- **[Cellar Chat Architecture](./cellar-chat-architecture.md)** — RAG pipeline (query expansion → embedding → vector search over your own wines → cellar filter → enrichment → streaming Claude). Covers wine-context round-tripping, SSE event shapes, rate limiting, and session persistence.
- **[Admin Global Stats](./admin-global-stats-architecture.md)** — How `/admin/stats` builds 14 sections from ~20 Mongo aggregations. Covers the `excludeAdmins` filter chain, 5-minute in-memory caching, the maturity `$switch` pipeline, the `$bucket` empty-row trap, and privacy guards (redaction on small platforms, inline NoSQL-injection sanitisation).
- **Public API** — what a personal API token may rely on: the OpenAPI 3.1 document in [`backend/src/openapi/document.js`](../backend/src/openapi/document.js), served at `/api/openapi.json` and rendered at https://cellarion.app/developers. `openapi/contract.test.js` validates real answers against it (needs a MongoDB, `CONTRACT_MONGO_URI`); `openapi/allowlist.test.js` holds it equal to the token allowlist. Design notes for the Home Assistant endpoints: [ha-push-events.md](./ha-push-events.md); MCP: [mcp-connect.md](./mcp-connect.md); sensors: [climate-monitoring.md](./climate-monitoring.md); light controllers: [cellar-lights.md](./cellar-lights.md).
- **[Cellar Export Format](./export-format.md)** — Every field of `cellarion-export@1`, the file a member downloads to take their cellars elsewhere: top level, cellars, racks, the 3D layout and each bottle, with types and units, how to tell a bottle in the cellar from one on order or gone, relative drink windows, and the stability rule (within `@1` fields are only added).
- **[Data Quality Guards](./data-quality-guards.md)** — The two boundary defences against bad data entry: `parseLocaleNumber` (locale-aware replacement for `parseFloat`, fixes EU/Swedish CSV imports) and the four price-sanity rules (absolute cap, user-median outlier, market-median outlier, possibly-cents heuristic).
- **[Typography](./typography.md)** — The six-step type scale and the nine text roles in `index.css`, which a stylesheet uses as `font: var(--text-meta)` instead of its own font-size. Covers the one phone override, the 16px form-field rule, the `font:` shorthand pitfalls and the per-file check that keeps raw values from coming back.
- **[Wine Identity Fields](./wine-fields.md)** — Which label text goes in `name`, `appellation`, `classification` and `labelSweetness`: regulatory marks follow from the appellation, Premier Cru and Grand Cru can be part of it, a production method is no appellation, classification names tiers from the curated taxonomy, tier words printed in the name go in both name and classification, and the sweetness word the label states has a field of its own. Worked examples, the classification write rule, and where each rule is enforced.

### Running your own server

- **[Self-hosting](./self-hosting.md)** — What some servers need on top of the README: checked images, Traefik, email, your own AI, staff that sign in with a provider.
- **[Backups](./backup.md)** — What must be saved, how, and how to restore it.
- **[Registry Bridge](./registry-bridge.md)** — How a server of your own copies wines from the shared registry, one at a time, and the limits.

### For people who bring data in

- **[Import Format](./import-format.md)** — Bottles as JSON, for *Import Bottles*.

## Conventions

Every doc here follows the same shape:

- H1 with em-dash subtitle
- ASCII flow diagram where the pipeline has more than ~3 stages
- Tables for mappings (rule → action, code → file role, etc.)
- "Key Files" footer mapping the doc's concepts back to source paths

If you're adding a new doc, that pattern keeps the directory legible.
