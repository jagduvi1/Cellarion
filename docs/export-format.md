# Cellar Export Format — `cellarion-export@1`, field by field

What Cellarion writes when a member exports their cellars, for anyone building a tool that reads it (a converter to another app, a spreadsheet, a backup check) and for contributors changing the export. Your cellar is yours: this page exists so another program can take it with you.

The export is written by `buildCellarDataExport` in [`backend/src/services/cellarExport.js`](../backend/src/services/cellarExport.js). Cellarion's own importer for it is [`backend/src/services/cellarImport.js`](../backend/src/services/cellarImport.js).

## Stability

- **Within `cellarion-export@1` fields are only added.** No field is removed or renamed, and none changes its type, its unit or its meaning. A change that would break a reader gets a new `schema` value (`cellarion-export@2`).
- **Ignore what you don't know.** A reader should skip fields it does not recognise, because new ones will appear.
- **Optional means absent.** A field marked optional below is left out when there is nothing to say: it does not appear as `null` or `""`.

## Getting a file

| Download | Where | What you get |
|---|---|---|
| Cellar data (JSON) | Settings → Take your cellars with you; `GET /api/users/me/data-export?cellar=<id>\|all` | `cellarion-data-export.json`: the document below. Any time. |
| Full export (ZIP) | the same page; `GET /api/users/me/full-export?cellar=<id>\|all` | `data.json` (the same document), `images/` with the photos the member uploaded, and a `README.md`. Once a week. |
| From an AI assistant | MCP tool `export_cellar` | A short-lived download link for either of the two above. |

Only cellars the member **owns** are exported, not cellars someone shared with them. The account export under Settings → Your Data (`GET /api/users/me/export`) is a different file: all personal data for the right of access, not this format.

```
data.json
├── schema, exportedAt, scope, counts
├── cellars[]
│   ├── cellarName, description
│   ├── racks[]          geometry, so racks are rebuilt the same
│   ├── layout?          the 3D room
│   └── bottles[]        one entry per physical bottle
└── labelScans[]?        label photos that belong to no bottle
```

## Top level

| Field | Type | Meaning |
|---|---|---|
| `schema` | string | Always `"cellarion-export@1"` for this format. |
| `exportedAt` | ISO 8601 timestamp | When the file was written. |
| `scope` | string | `"all"`, or the id of the one cellar exported. |
| `cellarCount`, `bottleCount` | number | How many cellars and bottles the file holds. |
| `imageCount`, `reviewCount`, `maturityCount` | number | How many images, reviews and drink windows are referenced. |
| `cellars` | array | See [Cellar](#cellar). |
| `labelScans` | array, optional | Only in an `"all"` export: `{ file, scannedAt }` per kept label photo; `file` is a path inside the ZIP. |
| `_truncated` | number, optional | Present only when the export hit its cap of 50,000 bottles; the number is the cap. |

## Cellar

| Field | Type | Meaning |
|---|---|---|
| `cellarName` | string | The cellar's name. |
| `description` | string | May be `""`. |
| `racks` | array | `{ name, type, rows, cols, group?, typeConfig?, shelfOneAt?, disabledPositions?, zones? }` per rack. |
| `layout` | object, optional | The 3D room: `roomDimensions { width, depth, height }` in metres, and `rackPlacements[]` with `rackName`, `position { x, y, z }`, `rotation` (0, 90, 180 or 270), `wall` (`north`, `south`, `east`, `west`, `floor`, `none`) and optional `group`, `widthOverride`, `depthOverride`, `scaleOverride`. |
| `bottles` | array | See [Bottle](#bottle). |

A rack's `type` is one of `grid`, `x-rack`, `hex`, `triangle`, `stack`, `cube`, `shelf`, `cabinet`, `wall`. `typeConfig` holds the type's own geometry as stored; `shelfOneAt` (`shelf` and `cabinet` racks) says which shelf the app calls shelf 1, `top` or `bottom`, and a rack without it counts from the bottom; `disabledPositions` lists slots that hold no bottle; `zones` are `{ name, color, positions[] }`. Racks are referred to by **name** everywhere in the file, because ids do not carry over to another server.

## Bottle

One entry is one physical bottle. Six bottles of a wine are six entries; there is no quantity field.

### Is it still in the cellar?

| `onOrder` | `addToHistory` | The bottle is… |
|---|---|---|
| absent | absent | in the cellar. |
| `true` | absent | bought but not delivered yet. |
| absent | `true` | gone: drunk, given away, sold or otherwise removed (`consumedReason`). |

A reader that wants only what is in the cellar keeps the entries with neither flag.

### The wine

| Field | Type | Meaning |
|---|---|---|
| `wineName` | string | The wine's name, without producer or vintage. |
| `producer` | string | May be `""`. |
| `vintage` | string | A year such as `"2018"`, or `"NV"`. |
| `country`, `region`, `appellation` | string | Names; may be `""`. |
| `classification` | string, optional | The quality tier from the curated taxonomy, such as `"Grand Cru Classé en 1855"` or `"Riserva"`. See [wine-fields.md](./wine-fields.md). |
| `type` | string | `red`, `white`, `rosé`, `sparkling`, `dessert`, `fortified`, or `""` when not known. Cellarion has no orange type: it files orange wine as `white`. |
| `colour` | string, optional | `red`, `white` or `rosé`, only for `sparkling`, `dessert` and `fortified` wines (a sparkling rosé is `type: "sparkling", colour: "rosé"`). |
| `category` | string | `"wine"`, or `"other"` for a drink that is not wine (cider, spirits, beer). An `other` entry has `type: ""`. |
| `grapes` | string[] | Grape variety names; may be empty. |
| `bottleSize` | string | As stored, such as `"750ml"` or `"1.5L"`. |

### Purchase, notes and plans

| Field | Type | Meaning |
|---|---|---|
| `dateAdded` | `YYYY-MM-DD` | When the bottle was entered in Cellarion. |
| `addedToCellarAt` | ISO 8601, optional | When it entered its present cellar. |
| `cellarHistory` | array, optional | The cellars the bottle has been in: `{ cellarName, enteredAt }`, oldest first. |
| `price`, `currency` | number, string, optional | What the member paid, with an ISO 4217 code. Always together. |
| `purchaseDate` | `YYYY-MM-DD`, optional | |
| `purchaseLocation` | string, optional | The shop or place. |
| `purchaseUrl` | string, optional | A link to the shop's page. |
| `barcode` | string, optional | Digits only: an EAN-13 or EAN-8 (a 12-digit UPC is stored padded to 13). |
| `location` | string, optional | Free text: where the bottle is, outside a rack. |
| `notes` | string, optional | The member's own notes. |
| `occasion` | string, optional | What the bottle is kept for. |
| `drinkFrom`, `drinkTo` | number, optional | The member's own drinking window, as calendar years. |
| `reservedFor` | string, optional | Who the bottle is set aside for. |
| `reservedUntil` | number, optional | The calendar year the reservation runs to. |
| `rating`, `ratingScale` | number, string, optional | The member's rating, on the scale `"5"` (stars), `"20"` or `"100"`. Always together. |

### Where it is

| Field | Type | Meaning |
|---|---|---|
| `rackName` | string, optional | The rack in this cellar's `racks` it sits in. |
| `rackPosition` | number, optional | The rack's slot number, counted from 1. This is the field to rely on, for every rack type. |
| `rackRow`, `rackCol` | number, optional | Row and column from 1, only for `grid` racks, as a convenience. |

### Open, on order, gone

| Field | Type | Meaning |
|---|---|---|
| `openedAt` | ISO 8601, optional | When the bottle was opened (still part full). |
| `preservationMethod` | string, optional | `coravin`, `inert-gas`, `vacuum`, `sparkling-stopper` or `recorked`. |
| `pours` | array, optional | `{ at, ml }` per glass drawn since it was opened. |
| `arrivedAt` | `YYYY-MM-DD`, optional | When an ordered bottle was delivered. |
| `onOrder` | `true`, optional | See the table above. |
| `expectedArrival` | `YYYY-MM`, optional | The month an order is expected. |
| `addToHistory` | `true`, optional | See the table above. |
| `consumedReason` | string, optional | `drank`, `gifted`, `sold` or `other`. |
| `consumedAt` | `YYYY-MM-DD`, optional | |
| `consumedNote` | string, optional | |
| `consumedRating`, `consumedRatingScale` | number, string, optional | The rating given when it was drunk, scales as for `rating`. |

### Photos, reviews, drink window

| Field | Type | Meaning |
|---|---|---|
| `images` | array, optional | `{ processed }` (the kept, background-removed photo) or, when there is none, `{ original }`; each a path inside the ZIP such as `images/processed/<id>.webp`, plus `credit` when the member recorded one. Only photos the member uploaded. In the JSON-only download the paths name files that are not included. |
| `reviews` | array, optional | The member's reviews of this bottle: `{ rating, ratingScale, vintage?, tasting?, visibility, createdAt }`; `visibility` is `public` or `private`. |
| `maturity` | object, optional | The drink window Cellarion holds for this wine and vintage, repeated on every bottle of it. |

`maturity` has up to six numbers, `earlyFrom`, `earlyUntil`, `peakFrom`, `peakUntil`, `lateFrom` and `lateUntil`, plus optional notes in `sommNotes`. They are calendar years, unless `relative` is `true`: then they count years from the bottle's anchor year. The anchor is the year of `purchaseDate` or, without one, the year of `dateAdded`. A relative window is how a non-vintage wine is described: "at its best 1 to 3 years after you buy it".

## Importing it back

- **Import a cellar** (Settings → Take your cellars with you) restores the file on any Cellarion server: cellars, racks, layout, placements, reviews, and with the ZIP the photos. A cellar with the same name is replaced; a new name makes a new cellar. A drink window is restored only where the server has none for that wine and vintage.
- **Import bottles** (Cellars → Import) reads the same file as a list of bottles into one cellar you pick, like a CSV.

Wines are matched against the destination's wine registry and created when it has no match.

## Key Files

| Concept | File |
|---|---|
| Builds the document and the ZIP | [`backend/src/services/cellarExport.js`](../backend/src/services/cellarExport.js) |
| Keeps the export query in step with the mapper | [`backend/src/services/cellarExport.select.test.js`](../backend/src/services/cellarExport.select.test.js) |
| The two download routes | [`backend/src/routes/users.js`](../backend/src/routes/users.js) |
| The MCP twin (`export_cellar`) | [`backend/src/mcp/tools/export.js`](../backend/src/mcp/tools/export.js) |
| Import a cellar | [`backend/src/services/cellarImport.js`](../backend/src/services/cellarImport.js) |
| Import bottles reads the file | [`frontend/src/utils/importMappers.js`](../frontend/src/utils/importMappers.js) `parseJSON` |
| Relative drink windows | [`backend/src/utils/maturityUtils.js`](../backend/src/utils/maturityUtils.js) `bottleAnchorYear` |
