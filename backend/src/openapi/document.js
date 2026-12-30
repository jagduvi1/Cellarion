/**
 * The public API contract: an OpenAPI 3.1 document for everything a personal
 * API token, or the key of an add-on (openapi/addOns.js), may rely on. GET
 * /api/openapi.json serves it (routes/openapi.js) and cellarion.app/developers
 * renders it.
 *
 * Public means stable. A path, parameter or field in this document keeps its
 * name, type and meaning; new optional ones may appear, and clients ignore
 * what they don't know. Anything a token can reach that is NOT in here is
 * internal and may change without notice. A removal is announced in the
 * release notes and on /developers, carries Deprecation and Sunset headers,
 * and takes effect no sooner than six months later.
 *
 * The one exception is an operation whose description starts with
 * "**Experimental:**": it belongs to a feature in early access and may change
 * until the feature leaves it. The guide says so to clients under
 * "Experimental operations". The add-on operations carry it while add-ons are
 * in early access.
 *
 * Three tests keep this honest:
 *  - openapi/contract.test.js calls every operation on the real app against
 *    a real MongoDB and validates each answer against the schemas below;
 *  - openapi/allowlist.test.js holds the operations and their scopes equal to
 *    the token allowlist (middleware/apiTokenAuth.js);
 *  - openapi/document.test.js checks the document itself and its examples.
 *
 * Schemas list the documented fields only and stay open
 * (additionalProperties), so a response may carry more. `required` holds what
 * a client can count on being present.
 */

const { guideMarkdown, codeSamples } = require('./guide');
const { SIZE_NAMES } = require('../config/bottleSizes');
const { SUPPORTED_CURRENCIES } = require('../config/currencies');
const { lightsSection } = require('./lights');
const { bulkAddSection, BULK_ADD_MAX } = require('./bulkAdd');
const { withAddOns } = require('./addOns');

const OBJECT_ID = { type: 'string', pattern: '^[a-f0-9]{24}$', examples: ['66f0c0ffee0123456789abcd'] };
const nullable = (schema) => ({ ...schema, type: [schema.type, 'null'] });
const NULL_ID = { type: ['string', 'null'], pattern: '^[a-f0-9]{24}$' };
const DATE_TIME = { type: 'string', format: 'date-time' };
const YEAR = { type: ['integer', 'null'], minimum: 1900, maximum: 2200 };
const RATING_SCALE = { type: 'string', enum: ['5', '20', '100'], description: '"5" = stars, "20" = points out of 20, "100" = points out of 100.' };
const WINE_TYPE = { type: ['string', 'null'], enum: ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified', null] };
// The sweetness category and what it rests on (services/sweetnessCategory
// CATEGORIES and BASES; a test keeps the enums equal to them).
const SWEETNESS_CATEGORY = {
  type: ['string', 'null'],
  enum: ['dry', 'off-dry', 'medium-sweet', 'sweet', null],
  description: 'The sweetness the wine reads as, on one scale for still and sparkling wines. Null when the record states none (a Kabinett or Spätlese without a term is not guessed), and for a fortified wine or a drink that is not wine, which have no scale. Read from the record for every answer, never stored: the label\'s term (`labelSweetness`), else a sweetness word that ends the wine\'s name (anywhere in the name of a sparkling wine), else `sweetnessStyle`, else a tier that settles it (one that is sweet by law, such as Beerenauslese, Trockenbeerenauslese or Eiswein, is sweet; a Grosses Gewächs is dry), else the type `dessert`. The sparkling terms fold onto the four: brut nature, extra brut and brut are dry; extra dry and sec off-dry; demi-sec medium-sweet; doux sweet. Values may be added, never renamed or removed.',
};
const SWEETNESS_CATEGORY_BASIS = {
  type: ['string', 'null'],
  enum: ['label', 'name', 'style', 'tier', 'type', null],
  description: 'What `sweetnessCategory` rests on: `label` (the label\'s term), `name` (a sweetness word in the wine\'s name), `style` (`sweetnessStyle`), `tier` (a tier the name or the classification states) or `type` (the type `dessert`). Null when `sweetnessCategory` is null. Values may be added, never renamed or removed.',
};
const MATURITY = {
  type: ['string', 'null'],
  enum: ['not-ready', 'early', 'peak', 'late', 'declining', null],
  description: 'Where the bottle is in its drink window today, or null when it has no window.',
};
const RACK_TYPE = {
  type: 'string',
  enum: ['grid', 'x-rack', 'hex', 'triangle', 'stack', 'cube', 'shelf', 'cabinet', 'wall'],
  description: 'The kind of rack. Values may be added, never renamed or removed.',
};
const CELLAR_ROLE = { type: 'string', enum: ['owner', 'editor', 'viewer'] };
const BOTTLE_STATUS = {
  type: 'string',
  enum: ['active', 'ordered', 'drank', 'gifted', 'sold', 'other'],
  description: '`active` = in the cellar, `ordered` = bought but not delivered yet; the rest say how it left.',
};

const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema, example) => ({ 'application/json': { schema, ...(example !== undefined ? { example } : {}) } });

const rateLimitHeaders = {
  'RateLimit-Limit': { $ref: '#/components/headers/RateLimitLimit' },
  'RateLimit-Remaining': { $ref: '#/components/headers/RateLimitRemaining' },
  'RateLimit-Reset': { $ref: '#/components/headers/RateLimitReset' },
  'RateLimit-Policy': { $ref: '#/components/headers/RateLimitPolicy' },
};

const ok = (description, schema, example, headers = {}) => ({
  description,
  headers: { ...rateLimitHeaders, ...headers },
  content: json(schema, example),
});

const errors = (...codes) => Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/${{
  400: 'BadRequest', 401: 'Unauthorized', 403: 'Forbidden', 404: 'NotFound', 409: 'Conflict', 422: 'KeyReused', 429: 'TooManyRequests',
}[c]}` }]));

const scope = (s) => [{ apiToken: [s] }];

// Cellar lights: a light controller's operations, written in openapi/lights.js.
const lights = lightsSection({ ref, json, ok, errors, scope });

// ── Example ids (fictional) ────────────────────────────────────────────────
const ID = {
  user: '66f0a1b2c3d4e5f6a7b8c901',
  cellar: '66f0a1b2c3d4e5f6a7b8c902',
  shared: '66f0a1b2c3d4e5f6a7b8c903',
  cellar2: '66f0a1b2c3d4e5f6a7b8c90d',
  rack: '66f0a1b2c3d4e5f6a7b8c904',
  wine: '66f0a1b2c3d4e5f6a7b8c905',
  wine2: '66f0a1b2c3d4e5f6a7b8c90f',
  bottle: '66f0a1b2c3d4e5f6a7b8c906',
  bottle2: '66f0a1b2c3d4e5f6a7b8c907',
  country: '66f0a1b2c3d4e5f6a7b8c908',
  region: '66f0a1b2c3d4e5f6a7b8c909',
  grape: '66f0a1b2c3d4e5f6a7b8c90a',
  notification: '66f0a1b2c3d4e5f6a7b8c90b',
  token: '66f0a1b2c3d4e5f6a7b8c90c',
};
const THUMB = '/api/uploads/thumbs/processed/3f2b8c1e-4a5d-4e6f-9a7b-1c2d3e4f5a6b.webp.webp';
const PHOTO = '/api/uploads/processed/3f2b8c1e-4a5d-4e6f-9a7b-1c2d3e4f5a6b.webp';

const exampleWineSummary = {
  _id: ID.wine,
  name: 'Château Exemple',
  producer: 'Château Exemple',
  type: 'red',
  colour: null,
  country: { _id: ID.country, name: 'France' },
  region: { _id: ID.region, name: 'Pauillac' },
  appellation: 'Pauillac',
  classification: null,
  sweetnessCategory: null,
  sweetnessCategoryBasis: null,
  grapes: [{ _id: ID.grape, name: 'Cabernet Sauvignon', displayName: 'Cabernet Sauvignon' }],
  image: PHOTO,
};

const exampleBottle = {
  _id: ID.bottle,
  cellar: ID.cellar,
  wineDefinition: exampleWineSummary,
  pendingWineRequest: null,
  vintage: '2015',
  bottleSize: '750ml',
  price: 350,
  currency: 'SEK',
  rating: 92,
  ratingScale: '100',
  status: 'active',
  location: 'Basement, box 3',
  notes: 'For a birthday',
  purchaseDate: '2024-05-01T00:00:00.000Z',
  purchaseLocation: 'Wine shop',
  openedAt: null,
  addedToCellarAt: '2025-01-02T10:00:00.000Z',
  createdAt: '2025-01-02T10:00:00.000Z',
  updatedAt: '2025-01-02T10:00:00.000Z',
  defaultImageUrl: null,
  vintageImageUrl: null,
  pendingImageUrl: null,
  otherVintageImageUrl: null,
};

// The list and detail answers add the image fields; a write answer has none.
const withoutImageUrls = ({ defaultImageUrl, vintageImageUrl, pendingImageUrl, otherVintageImageUrl, ...bottle }) => bottle;
const omit = (object, ...keys) => Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));

// The single add's 201, which each added bottle of a bulk add repeats. A new
// bottle: the fields its request left out are absent.
const exampleAdded = {
  bottle: { ...omit(withoutImageUrls(exampleBottle), 'rating', 'location', 'notes'), wineDefinition: ID.wine, vintage: '2016', price: 395, ratingScale: '5', purchaseDate: '2026-11-20T00:00:00.000Z', addedToCellarAt: '2026-11-20T18:00:00.000Z', createdAt: '2026-11-20T18:00:00.000Z', updatedAt: '2026-11-20T18:00:00.000Z' },
  wine: { _id: ID.wine, name: 'Château Exemple', producer: 'Château Exemple', created: false, waitsForCheck: false, url: 'https://cellarion.app/wines/chateau-exemple' },
};

const exampleRack = {
  _id: ID.rack, cellar: ID.cellar, name: 'Wine fridge', group: null, type: 'cabinet', rows: 2, cols: 3,
  typeConfig: { shelfRows: [1, 1] }, shelfOneAt: 'top', isModular: false, slots: [{ position: 5, bottle: ID.bottle }],
  createdAt: '2025-01-02T10:00:00.000Z', updatedAt: '2025-01-02T10:00:00.000Z',
};

// ── Schemas ────────────────────────────────────────────────────────────────
const schemas = {
  Error: {
    type: 'object',
    description: 'Every error answers this shape. `error` is a human-readable message (English); `code`, where present, is a stable machine-readable reason.',
    required: ['error'],
    properties: {
      error: { type: 'string' },
      code: { type: 'string', description: 'Present on some errors, e.g. `state_changed` on a consume with `ifActive`, `slot_changed` when a rack slot holds something other than you expected, `cellar_not_found` or `wine_not_found` on an add, or `new_wine_limit` when today\'s allowance of new wines is used up.' },
      limit: { type: 'integer', minimum: 0, description: 'With `new_wine_limit`: the daily allowance of new wines, `0` when this server creates no wines through the API.' },
    },
  },
  Health: {
    type: 'object',
    required: ['status', 'mongo', 'version'],
    properties: {
      status: { type: 'string', enum: ['ok', 'degraded', 'draining'] },
      mongo: { type: 'string', enum: ['connected', 'disconnected'] },
      version: { type: 'string', description: 'The server\'s Cellarion version. A self-hosted server can be older than cellarion.app.', examples: ['1.275.0'] },
    },
  },
  WhoAmI: {
    type: 'object',
    required: ['id'],
    properties: { id: { ...OBJECT_ID, description: 'The id of the account the token belongs to. Stable; use it to tell two accounts apart.' } },
  },

  // Inventory
  Inventory: {
    type: 'object',
    description: 'Every bottle still in the caller\'s cellars and in the cellars shared with them. Drunk, gifted and sold bottles are left out unless asked for with `include=consumed`; on-order bottles are always left out. Each wine appears once in `wines`; bottles reference it by id.',
    required: ['schema', 'generatedAt', 'cellars', 'racks', 'wines', 'bottles'],
    properties: {
      schema: { type: 'integer', const: 1, description: 'The shape version of this document. It changes only with a breaking change, announced as described under Stability.' },
      generatedAt: DATE_TIME,
      cellars: { type: 'array', items: ref('InventoryCellar') },
      racks: { type: 'array', items: ref('InventoryRack') },
      wines: { type: 'object', additionalProperties: ref('InventoryWine'), description: 'Keyed by wine id.' },
      bottles: { type: 'array', items: ref('InventoryBottle') },
      consumedTotal: { type: 'integer', minimum: 0, description: 'Only with `include=consumed`: how many bottles have left the cellars in total.' },
      consumedTruncated: {
        type: 'boolean',
        description: 'Only with `include=consumed`: true when the answer holds fewer of those bottles than `consumedTotal`. They come newest finished first, up to a limit (10,000 today). The limit may change: read this flag rather than counting on the number.',
      },
    },
  },
  InventoryCellar: {
    type: 'object',
    required: ['id', 'name', 'role'],
    properties: { id: OBJECT_ID, name: { type: ['string', 'null'] }, role: CELLAR_ROLE },
  },
  InventoryRack: {
    type: 'object',
    required: ['id', 'cellar', 'name'],
    properties: { id: OBJECT_ID, cellar: OBJECT_ID, name: { type: ['string', 'null'] } },
  },
  InventoryWine: {
    type: 'object',
    required: ['name', 'displayName', 'producer', 'type', 'colour', 'country', 'region', 'appellation', 'classification', 'labelSweetness', 'sweetnessCategory', 'sweetnessCategoryBasis', 'grapes', 'image', 'profile'],
    properties: {
      name: { type: ['string', 'null'] },
      displayName: { type: ['string', 'null'], description: 'The name as the label reads it: `name` followed by the label sweetness term when the wine has one ("Riesling Kabinett Trocken"). What to print when one line must carry the whole identity.' },
      producer: { type: ['string', 'null'] },
      type: WINE_TYPE,
      category: { type: 'string', enum: ['wine', 'other'], description: '"other" for a drink that is not wine (cider, beer, spirits), kept in the cellar outside the shared wine registry; its type is then null.' },
      colour: { ...WINE_TYPE, description: 'The colour of a sparkling, dessert or fortified wine (e.g. a sparkling rosé), or null.' },
      country: { type: ['string', 'null'] },
      region: { type: ['string', 'null'] },
      appellation: { type: ['string', 'null'] },
      classification: { type: ['string', 'null'] },
      classifications: { type: 'array', items: { type: 'object', required: ['name', 'kind'], properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['vineyard_rank', 'ripeness', 'ageing', 'other'] } } }, description: 'The classification as curated taxonomy rows, each with its kind (vineyard rank, ripeness tier, ageing tier, other); `classification` is the same, joined into one string.' },
      labelSweetness: {
        oneOf: [{ type: 'null' }, {
          type: 'object', required: ['name', 'band', 'scale', 'regulated'],
          properties: {
            name: { type: 'string', description: 'The term as the label prints it (trocken, Brut Nature, amabile).' },
            band: { type: 'string', enum: ['dry', 'off-dry', 'medium-sweet', 'sweet', 'brut-nature', 'extra-brut', 'brut', 'extra-dry', 'sec', 'demi-sec', 'doux'], description: 'The term\'s place on one shared ladder: the four still-wine bands, or the seven sparkling (dosage) bands. Values may be added, never renamed or removed.' },
            scale: { type: 'string', enum: ['still', 'sparkling'], description: 'Values may be added, never renamed or removed.' },
            regulated: { type: 'boolean', description: 'True for a term with a legal definition (EU 2019/33); false for a customary word such as feinherb.' },
          },
        }],
        description: 'The sweetness the LABEL states, as a curated term with its band, or null when the label states none. On a bottle this is the term for the bottle\'s vintage where one is published, otherwise the wine\'s. A different thing from `profile.sweetness`, the tasting estimate.',
      },
      sweetnessStyle: { oneOf: [{ type: 'null' }, ref('SweetnessStyle')], description: 'The sweetness term the wine is known by when its label states none, named by the producer or the trade. Null when the wine has none, including a wine recorded before the field existed. Absent when this server cannot vouch for the style (its term row was removed, or a stored source or link fails the rules): never null for that. Descriptive, not part of the wine\'s identity.' },
      sweetnessCategory: SWEETNESS_CATEGORY,
      sweetnessCategoryBasis: SWEETNESS_CATEGORY_BASIS,
      grapes: { type: 'array', items: { type: 'string' }, description: 'Display names, as on the label.' },
      image: { type: ['string', 'null'], description: 'A thumbnail path on this server (see Images), or null.' },
      profile: {
        oneOf: [{ type: 'null' }, ref('TastingProfile')],
        description: 'The stored tasting descriptors, or null when the wine has none.',
      },
    },
  },
  SweetnessStyle: {
    type: 'object',
    description: 'The sweetness term the wine is known by when its label states none, named by the producer or the trade; descriptive, not part of the wine\'s identity. When the label states a term, `labelSweetness` carries it and wins.',
    required: ['name', 'band', 'scale', 'regulated', 'source', 'sourceUrl'],
    properties: {
      name: { type: 'string', description: 'The term as the source names it (feinherb, fruchtsüß).' },
      band: { type: 'string', enum: ['dry', 'off-dry', 'medium-sweet', 'sweet', 'brut-nature', 'extra-brut', 'brut', 'extra-dry', 'sec', 'demi-sec', 'doux'], description: 'The term\'s place on the shared ladder, as for `labelSweetness`. Values may be added, never renamed or removed.' },
      scale: { type: 'string', enum: ['still', 'sparkling'], description: 'Values may be added, never renamed or removed.' },
      regulated: { type: 'boolean', description: 'True for a term with a legal definition (EU 2019/33), which only the producer names as a style; false for a customary word such as feinherb.' },
      source: { type: 'string', enum: ['producer', 'trade'], description: 'Who names the term: the producer (its own wording) or the trade (a merchant, a critic, a wine database). Values may be added, never renamed or removed.' },
      sourceUrl: { type: 'string', format: 'uri', description: 'The page that names the term for this wine.' },
    },
  },
  TastingProfile: {
    type: 'object',
    required: ['body', 'acidity', 'sweetness', 'tannin', 'flavors', 'foodPairings'],
    properties: {
      body: { type: ['string', 'null'] },
      acidity: { type: ['string', 'null'] },
      sweetness: { type: ['string', 'null'] },
      tannin: { type: ['string', 'null'] },
      flavors: { type: 'array', items: { type: 'string' }, maxItems: 12 },
      foodPairings: { type: 'array', items: { type: 'string' }, maxItems: 12 },
    },
  },
  InventoryBottle: {
    type: 'object',
    required: ['id', 'wine', 'pending', 'cellar', 'status', 'vintage', 'size', 'price', 'currency', 'rating', 'ratingScale', 'notes',
      'purchaseDate', 'purchaseLocation', 'addedAt', 'opened', 'consumed', 'maturity', 'window', 'location', 'place', 'image', 'personal'],
    properties: {
      id: OBJECT_ID,
      wine: { ...NULL_ID, description: 'A key of `wines`, or null while the bottle waits on a wine request.' },
      pending: {
        type: ['object', 'null'],
        description: 'The wine request this bottle waits on, when `wine` is null.',
        properties: { name: { type: ['string', 'null'] }, producer: { type: ['string', 'null'] } },
      },
      cellar: OBJECT_ID,
      status: {
        type: 'string',
        enum: ['active', 'drank', 'gifted', 'sold', 'other'],
        description: '`active` while the bottle is in the cellar; otherwise how it left (only with `include=consumed`).',
      },
      vintage: { type: ['string', 'null'], examples: ['2015', 'NV'] },
      size: { type: ['string', 'null'], examples: ['750ml', '1500ml'] },
      price: { type: ['number', 'null'] },
      currency: { type: ['string', 'null'], examples: ['SEK', 'EUR'] },
      rating: { type: ['number', 'null'] },
      ratingScale: { ...nullable(RATING_SCALE), enum: ['5', '20', '100', null], description: 'Set only beside a rating.' },
      notes: { type: ['string', 'null'] },
      purchaseDate: { type: ['string', 'null'], format: 'date' },
      purchaseLocation: { type: ['string', 'null'] },
      addedAt: { type: ['string', 'null'], format: 'date-time' },
      opened: { type: 'boolean', description: 'True while the bottle is open (some glasses poured).' },
      consumed: {
        oneOf: [{ type: 'null' }, ref('InventoryConsumption')],
        description: 'When and how the bottle was finished, or null while it is in the cellar.',
      },
      maturity: { ...MATURITY, description: 'Where the bottle is in its drink window today, or null when it has no window or has left the cellar.' },
      window: ref('DrinkWindow'),
      location: { oneOf: [{ type: 'null' }, ref('RackLocation')], description: 'The rack slot holding the bottle, or null when it is in no rack.' },
      place: { type: ['string', 'null'], description: 'The bottle\'s free-text location ("Basement, box 3").' },
      image: { type: ['string', 'null'], description: 'The bottle card\'s picture as a thumbnail path on this server, or null.' },
      personal: { type: 'array', items: ref('PersonalEntry') },
    },
  },
  InventoryConsumption: {
    type: 'object',
    description: 'A bottle that left the cellar. How it left is the bottle\'s `status`.',
    required: ['at', 'rating', 'ratingScale', 'note'],
    properties: {
      at: { type: ['string', 'null'], format: 'date-time', description: 'When it was drunk, given away or sold (the user may set an earlier day).' },
      rating: { type: ['number', 'null'], description: 'The rating given when it was finished. The bottle\'s own `rating` is the one given before.' },
      ratingScale: { ...nullable(RATING_SCALE), enum: ['5', '20', '100', null], description: 'Set only beside a rating.' },
      note: { type: ['string', 'null'], description: 'The note written when it was finished.' },
    },
  },
  DrinkWindow: {
    type: 'object',
    description: 'The bottle\'s own window when it has one, else the reviewed window for its wine and vintage. Each is a year or null.',
    required: ['drinkFrom', 'peakFrom', 'peakUntil', 'drinkTo'],
    properties: { drinkFrom: YEAR, peakFrom: YEAR, peakUntil: YEAR, drinkTo: YEAR },
  },
  RackLocation: {
    type: 'object',
    required: ['rack', 'rackName', 'position', 'shelf', 'row', 'col'],
    properties: {
      rack: OBJECT_ID,
      rackName: { type: ['string', 'null'] },
      position: { type: ['integer', 'null'], minimum: 1, description: 'The 1-based slot number.' },
      shelf: { type: ['integer', 'null'], minimum: 1, description: 'Wine fridges (cabinet racks): 1 = the top shelf. Null on other rack types.' },
      row: { type: ['integer', 'null'], minimum: 1, description: 'Cabinets: the row within the shelf, 1 = resting on the shelf. Grids: the row from the top. Null on other types.' },
      col: { type: ['integer', 'null'], minimum: 1, description: 'The slot within the row, left to right. Null where the rack has no rows.' },
      wall: { description: 'Wall racks: the box the bottle lies in and the spot in that box. Null on every other rack type.', oneOf: [{ type: 'null' }, ref('WallPlace')] },
    },
  },
  WallPlace: {
    type: 'object',
    description: 'A spot in a wall rack (a rack built from boxes). A pile box (an X, a diagonal, an open bin) names the pile and counts the bottle from the bottom of it; a rack or shelves box names the row and the bottle in the row.',
    required: ['box', 'kind', 'section', 'slot', 'row', 'col'],
    properties: {
      box: { type: 'string', description: 'The box, by column letter and row number of its top-left cell: "B2".' },
      kind: { type: 'string', enum: ['x', 'slash', 'backslash', 'bin', 'rack', 'shelves'], description: 'What the box is: an X of four piles, a diagonal either way (two piles), an open bin, a rack of single slots, or shelves. Values may be added, never renamed or removed.' },
      section: { type: ['string', 'null'], enum: ['top', 'left', 'right', 'bottom', 'upper', 'lower', null], description: 'The pile inside an X (top, left, right, bottom) or a diagonal box (upper, lower). Null in an open bin, a rack and shelves. Values may be added, never renamed or removed.' },
      slot: { type: ['integer', 'null'], minimum: 1, description: 'In a pile: the bottle counted from the bottom of its pile. Null in a rack and shelves.' },
      row: { type: ['integer', 'null'], minimum: 1, description: 'In a rack: the row from the top. In shelves: the shelf from the top. Null in a pile.' },
      col: { type: ['integer', 'null'], minimum: 1, description: 'In a rack or shelves: the bottle in the row, left to right. Null in a pile.' },
    },
  },
  PersonalEntry: {
    type: 'object',
    description: 'A typed personal field on the bottle or its wine, as the bottle page shows it. Bottle-level entries come first.',
    required: ['key', 'type', 'unit', 'value', 'level', 'by'],
    properties: {
      key: { type: 'string', examples: ['Closure'] },
      type: { type: ['string', 'null'], enum: ['text', 'integer', 'decimal', 'boolean', 'date', 'enum', null] },
      unit: { type: ['string', 'null'] },
      value: { description: 'A string, number or boolean, matching `type`.' },
      level: { type: 'string', enum: ['bottle', 'wine'] },
      by: { type: ['string', 'null'], description: 'The username of the member who wrote it.' },
    },
  },

  // Cellars, bottles, racks
  CellarList: {
    type: 'object',
    required: ['count', 'cellars'],
    properties: { count: { type: 'integer', minimum: 0 }, cellars: { type: 'array', items: ref('Cellar') } },
  },
  Cellar: {
    type: 'object',
    required: ['_id', 'name', 'user', 'userRole'],
    properties: {
      _id: OBJECT_ID,
      name: { type: 'string' },
      description: { type: 'string' },
      user: { ...OBJECT_ID, description: 'The owner\'s account id.' },
      userRole: { ...CELLAR_ROLE, description: 'The caller\'s role in this cellar.' },
      userColor: { type: ['string', 'null'], description: 'The colour the caller picked for this cellar, or null.' },
      createdAt: DATE_TIME,
      updatedAt: DATE_TIME,
    },
  },
  WineSummary: {
    type: 'object',
    required: ['_id', 'name'],
    properties: {
      _id: OBJECT_ID,
      name: { type: 'string' },
      producer: { type: ['string', 'null'] },
      type: WINE_TYPE,
      colour: WINE_TYPE,
      country: { oneOf: [{ type: 'null' }, ref('NamedRef')] },
      region: { oneOf: [{ type: 'null' }, ref('NamedRef')] },
      appellation: { type: ['string', 'null'] },
      classification: { type: ['string', 'null'] },
      classifications: { type: 'array', items: { type: 'object', required: ['name', 'kind'], properties: { name: { type: 'string' }, kind: { type: 'string', enum: ['vineyard_rank', 'ripeness', 'ageing', 'other'] } } }, description: 'The classification as curated taxonomy rows, each with its kind (vineyard rank, ripeness tier, ageing tier, other); `classification` is the same, joined into one string.' },
      labelSweetness: {
        oneOf: [{ type: 'null' }, {
          type: 'object', required: ['name', 'band', 'scale', 'regulated'],
          properties: {
            name: { type: 'string', description: 'The term as the label prints it (trocken, Brut Nature, amabile).' },
            band: { type: 'string', enum: ['dry', 'off-dry', 'medium-sweet', 'sweet', 'brut-nature', 'extra-brut', 'brut', 'extra-dry', 'sec', 'demi-sec', 'doux'], description: 'The term\'s place on one shared ladder: the four still-wine bands, or the seven sparkling (dosage) bands. Values may be added, never renamed or removed.' },
            scale: { type: 'string', enum: ['still', 'sparkling'], description: 'Values may be added, never renamed or removed.' },
            regulated: { type: 'boolean', description: 'True for a term with a legal definition (EU 2019/33); false for a customary word such as feinherb.' },
          },
        }],
        description: 'The sweetness the LABEL states, as a curated term with its band, or null when the label states none. On a bottle this is the term for the bottle\'s vintage where one is published, otherwise the wine\'s. A different thing from the tasting profile\'s sweetness estimate.',
      },
      sweetnessStyle: { oneOf: [{ type: 'null' }, ref('SweetnessStyle')], description: 'The sweetness term the wine is known by when its label states none, named by the producer or the trade. Null when the wine has none, including a wine recorded before the field existed. Absent when this server cannot vouch for the style (its term row was removed, or a stored source or link fails the rules): never null for that. Descriptive, not part of the wine\'s identity.' },
      sweetnessCategory: { ...SWEETNESS_CATEGORY, description: `${SWEETNESS_CATEGORY.description} Sent on the bottle list and the bottle read; the answer to a write carries no such key.` },
      sweetnessCategoryBasis: SWEETNESS_CATEGORY_BASIS,
      grapes: { type: 'array', items: ref('Grape') },
      image: { type: ['string', 'null'], description: 'The registry image URL, or null.' },
      nonWine: { type: 'boolean', description: 'True for a drink that is not wine (cider, beer, spirits): the Other category, kept in the holder\'s cellar outside the shared wine registry; its type is then null.' },
    },
  },
  NamedRef: {
    type: 'object',
    required: ['_id', 'name'],
    properties: { _id: OBJECT_ID, name: { type: 'string' } },
  },
  Grape: {
    type: 'object',
    required: ['_id', 'name'],
    properties: {
      _id: OBJECT_ID,
      name: { type: 'string' },
      displayName: { type: 'string', description: 'The name as this wine\'s label region uses it.' },
    },
  },
  Bottle: {
    type: 'object',
    description: 'One bottle. Fields that are not set may be absent.',
    required: ['_id', 'cellar', 'status'],
    properties: {
      _id: OBJECT_ID,
      cellar: OBJECT_ID,
      wineDefinition: {
        oneOf: [{ type: 'null' }, OBJECT_ID, ref('WineSummary')],
        description: 'The wine: an object in lists and the bottle detail, its id alone in the add, consume and move answers; null while the bottle has no registry wine (see pendingWineRequest).',
      },
      pendingWineRequest: {
        description: 'The wine request the bottle waits on, when it has no wine yet. A declined request (status rejected) stays here: the bottle keeps the name from it until its owner chooses the right wine.',
        oneOf: [{ type: 'null' }, OBJECT_ID, {
          type: 'object',
          properties: {
            _id: OBJECT_ID, wineName: { type: 'string' }, producer: { type: ['string', 'null'] },
            status: { type: 'string', enum: ['pending', 'resolved', 'rejected', 'withdrawn'] },
            adminNotes: { type: ['string', 'null'], description: 'Why the request was declined. In the bottle detail only.' },
          },
        }],
      },
      vintage: { type: 'string', examples: ['2015', 'NV'] },
      bottleSize: { type: 'string', examples: ['750ml'] },
      price: { type: ['number', 'null'] },
      currency: { type: ['string', 'null'] },
      rating: { type: ['number', 'null'] },
      ratingScale: { ...RATING_SCALE, type: ['string', 'null'], enum: ['5', '20', '100', null] },
      status: BOTTLE_STATUS,
      location: { type: ['string', 'null'], description: 'Free-text location.' },
      notes: { type: ['string', 'null'] },
      purchaseDate: { type: ['string', 'null'], format: 'date-time' },
      purchaseLocation: { type: ['string', 'null'] },
      drinkFrom: YEAR,
      peakFrom: YEAR,
      peakUntil: YEAR,
      drinkTo: YEAR,
      openedAt: { type: ['string', 'null'], format: 'date-time' },
      consumedAt: { type: ['string', 'null'], format: 'date-time' },
      consumedReason: { type: ['string', 'null'], enum: ['drank', 'gifted', 'sold', 'other', null] },
      addedToCellarAt: DATE_TIME,
      createdAt: DATE_TIME,
      updatedAt: DATE_TIME,
      defaultImageUrl: { type: ['string', 'null'] },
      vintageImageUrl: { type: ['string', 'null'] },
      pendingImageUrl: { type: ['string', 'null'] },
      otherVintageImageUrl: { type: ['string', 'null'] },
    },
  },
  BottleList: {
    type: 'object',
    required: ['bottles'],
    properties: {
      bottles: {
        type: 'object',
        required: ['count', 'total', 'limit', 'skip', 'items'],
        properties: {
          count: { type: 'integer', minimum: 0, description: 'Items on this page.' },
          total: { type: 'integer', minimum: 0, description: 'Items across all pages.' },
          limit: { type: 'integer', minimum: 1, maximum: 200 },
          skip: { type: 'integer', minimum: 0, description: 'The offset of this page.' },
          items: { type: 'array', items: ref('Bottle') },
        },
      },
    },
  },
  BottleDetail: {
    type: 'object',
    required: ['bottle', 'userRole', 'rackInfo'],
    properties: {
      bottle: ref('Bottle'),
      userRole: { ...CELLAR_ROLE, description: 'The caller\'s role in the bottle\'s cellar.' },
      rackInfo: {
        description: 'Where the bottle sits, or null when it is in no rack.',
        oneOf: [{ type: 'null' }, {
          type: 'object',
          required: ['rackId', 'rackName', 'position'],
          properties: {
            rackId: OBJECT_ID, rackName: { type: 'string' }, position: { type: 'integer', minimum: 1 },
            wall: { ...ref('WallPlace'), description: 'Present when the rack is a wall: the box and the spot in it.' },
          },
        }],
      },
      defaultImageUrl: { type: ['string', 'null'] },
      vintageImageUrl: { type: ['string', 'null'] },
      pendingImageUrl: { type: ['string', 'null'] },
      otherVintageImageUrl: { type: ['string', 'null'] },
    },
  },
  RackList: {
    type: 'object',
    required: ['racks'],
    properties: { racks: { type: 'array', items: ref('RackSummary') } },
  },
  RackSummary: {
    type: 'object',
    required: ['_id', 'cellar', 'name', 'type', 'rows', 'cols', 'slots'],
    properties: {
      _id: OBJECT_ID,
      cellar: OBJECT_ID,
      name: { type: 'string' },
      group: { type: ['string', 'null'], description: 'A user-named group, such as a room or an appliance.' },
      type: RACK_TYPE,
      rows: { type: 'integer', minimum: 1, description: 'Cabinets: the number of shelves. Walls: how many cells high the wall is.' },
      cols: { type: 'integer', minimum: 1, description: 'Walls: how many cells wide the wall is.' },
      typeConfig: { type: 'object', description: 'Type-specific geometry (shelf rows, two-deep, a wall\'s `boxes`, …). Read `GET /api/inventory` for shelf/row/col instead of computing them.' },
      shelfOneAt: { type: 'string', enum: ['top', 'bottom'], description: 'Shelves and cabinets: which shelf the app shows as shelf 1, where absent means the bottom one; the `shelf` in `GET /api/inventory` counts from the top either way.' },
      isModular: { type: 'boolean' },
      slots: {
        type: 'array',
        items: {
          type: 'object',
          required: ['position', 'bottle'],
          properties: { position: { type: 'integer', minimum: 1 }, bottle: OBJECT_ID },
        },
      },
      createdAt: DATE_TIME,
      updatedAt: DATE_TIME,
    },
  },

  // Statistics
  StatsOverview: {
    type: 'object',
    required: ['stats'],
    properties: {
      stats: {
        type: 'object',
        description: 'Statistics over the cellars the caller OWNS. Only the parts listed here are part of the contract; the answer carries more, which may change.',
        required: ['overview', 'maturity', 'pace', 'byType', 'byCountry', 'cellarBreakdown', 'topProducers', 'urgencyLadder'],
        properties: {
          overview: {
            type: 'object',
            required: ['totalBottles', 'totalConsumed', 'uniqueWines', 'totalCellars', 'totalCountries', 'totalGrapes', 'totalValue',
              'currency', 'avgPrice', 'avgRating', 'targetRatingScale', 'oldestVintage', 'newestVintage', 'bottlesDrunk', 'bottlesGifted', 'bottlesSold'],
            properties: {
              totalBottles: { type: 'integer', minimum: 0 },
              totalConsumed: { type: 'integer', minimum: 0 },
              uniqueWines: { type: 'integer', minimum: 0 },
              totalCellars: { type: 'integer', minimum: 0 },
              totalCountries: { type: 'integer', minimum: 0 },
              totalGrapes: { type: 'integer', minimum: 0 },
              totalValue: { type: 'number', description: 'In `currency`, from the bottles\' purchase prices.' },
              currency: { type: 'string', description: 'The caller\'s preferred currency.' },
              avgPrice: { type: 'number' },
              avgRating: { type: ['number', 'null'], minimum: 0, maximum: 100, description: 'The average of the bottles\' own ratings on a 0–100 scale, whatever scale each was given in. For display in `targetRatingScale`: × 5 / 100 for stars, × 20 / 100 for points out of 20.' },
              targetRatingScale: RATING_SCALE,
              oldestVintage: { type: ['integer', 'null'] },
              newestVintage: { type: ['integer', 'null'] },
              bottlesDrunk: { type: 'integer', minimum: 0 },
              bottlesGifted: { type: 'integer', minimum: 0 },
              bottlesSold: { type: 'integer', minimum: 0 },
            },
          },
          maturity: {
            type: 'object',
            description: 'Bottles per drink-window stage.',
            required: ['declining', 'late', 'peak', 'early', 'notReady', 'noProfile'],
            properties: Object.fromEntries(['declining', 'late', 'peak', 'early', 'notReady', 'noProfile'].map((k) => [k, { type: 'integer', minimum: 0 }])),
          },
          pace: {
            type: 'object',
            required: ['avgIntakePerYear', 'avgOutputPerYear', 'netPerYear', 'runway'],
            properties: {
              avgIntakePerYear: { type: 'number' },
              avgOutputPerYear: { type: 'number' },
              netPerYear: { type: 'number' },
              runway: { type: ['integer', 'null'], description: 'Years until the cellar is empty at the current pace, or null.' },
            },
          },
          byType: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 }, description: 'Bottle count per wine type; `unknown` for bottles without one.' },
          byCountry: {
            type: 'array',
            items: { type: 'object', required: ['name', 'count'], properties: { name: { type: 'string' }, count: { type: 'integer', minimum: 0 } } },
          },
          cellarBreakdown: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'name', 'bottleCount', 'value'],
              properties: { id: OBJECT_ID, name: { type: 'string' }, bottleCount: { type: 'integer', minimum: 0 }, value: { type: 'number' } },
            },
          },
          topProducers: {
            type: 'array',
            maxItems: 10,
            items: { type: 'object', required: ['name', 'count'], properties: { name: { type: 'string' }, count: { type: 'integer', minimum: 0 } } },
          },
          urgencyLadder: {
            type: 'array',
            maxItems: 10,
            description: 'Bottles past their peak, most urgent first: those past their drink window, then those in its late stage, and in each the window that ends (or ended) first, then the higher price.',
            items: {
              type: 'object',
              required: ['id', 'cellarId', 'name', 'producer', 'vintage', 'type', 'price', 'status', 'drinkUntil', 'image'],
              properties: {
                id: OBJECT_ID,
                cellarId: OBJECT_ID,
                name: { type: 'string' },
                producer: { type: 'string' },
                vintage: { type: 'string' },
                type: { type: 'string' },
                price: { type: ['number', 'null'], description: 'In the overview\'s currency.' },
                status: { type: 'string', enum: ['late', 'declining'] },
                drinkUntil: { type: ['integer', 'null'], description: 'The last year of its drink window, or null when that is open.' },
                image: { type: ['string', 'null'], description: 'The wine\'s registry photo as a thumbnail path on this server (see Images), or null.' },
              },
            },
          },
        },
      },
    },
  },

  // Notifications
  NotificationList: {
    type: 'object',
    required: ['notifications', 'unreadCount'],
    properties: {
      notifications: { type: 'array', maxItems: 30, items: ref('Notification'), description: 'The 30 newest, newest first.' },
      unreadCount: { type: 'integer', minimum: 0, description: 'Unread across all notifications, not only these 30.' },
    },
  },
  Notification: {
    type: 'object',
    required: ['_id', 'type', 'title', 'message', 'read', 'createdAt'],
    properties: {
      _id: OBJECT_ID,
      type: { type: 'string', description: 'What it is about. New types appear over time; show the title and message of a type you don\'t know.' },
      title: { type: 'string' },
      message: { type: 'string' },
      link: { type: ['string', 'null'], description: 'A path in the web app, relative to the server.' },
      read: { type: 'boolean' },
      createdAt: DATE_TIME,
    },
  },
  UnreadCount: {
    type: 'object',
    required: ['unreadCount', 'newestId'],
    properties: {
      unreadCount: { type: 'integer', minimum: 0 },
      newestId: { ...NULL_ID, description: 'The newest notification\'s id: when it changes, fetch the list.' },
    },
  },

  // Adding
  AddBottleRequest: {
    type: 'object',
    required: ['cellar'],
    description: `Name the wine with \`wineDefinition\` or describe it with \`newWine\`, never both. One bottle per call; \`POST /api/bottles/bulk-add\` adds up to ${BULK_ADD_MAX} in one. A field not listed here is ignored.`,
    properties: {
      cellar: { ...OBJECT_ID, description: 'The cellar to add the bottle to. You must own it or be its editor.' },
      wineDefinition: { ...OBJECT_ID, description: 'A wine you already have the id of: the wine of one of your bottles (`GET /api/inventory`), or a candidate this operation offered.' },
      newWine: ref('NewWine'),
      vintage: { type: 'string', examples: ['2015', 'NV'], description: 'A year, `NV` for a non-vintage wine, or `Unknown`. `NV` when left out.' },
      bottleSize: { type: 'string', examples: ['750ml', '1.5L', 'magnum'], description: `A volume, such as \`750ml\`, \`1.5L\` or \`37.5cl\`, or a format name: ${Object.keys(SIZE_NAMES).join(', ')}. A standard 750 ml bottle when left out; a size that cannot be read answers \`400\`.` },
      price: { type: 'number', minimum: 0, description: 'What one bottle cost, in `currency`.' },
      currency: { type: 'string', pattern: '^[A-Za-z]{3}$', examples: ['SEK', 'EUR'], description: `One of ${SUPPORTED_CURRENCIES.join(', ')}; another code answers \`400\`. \`USD\` when left out.` },
      purchaseDate: { type: 'string', examples: ['2026-11-20'], description: 'The day it was bought, as `YYYY-MM-DD` (a date and time is accepted too). Today when left out; a day that does not exist answers `400`.' },
      purchaseLocation: { type: 'string', maxLength: 500, description: 'The shop, merchant or place it was bought.' },
      purchaseUrl: { type: 'string', maxLength: 2048, description: 'An `http` or `https` link to the purchase or the product page.' },
      location: { type: 'string', maxLength: 500, description: 'Free-text location. Rack slots are set with `PUT /api/racks/{rackId}/slots/{position}`.' },
      notes: { type: 'string', maxLength: 5000 },
      rating: { type: 'number', minimum: 0, description: 'Your rating of the wine, in `ratingScale`.' },
      ratingScale: RATING_SCALE,
      drinkFrom: { type: 'integer', description: 'Your own drink window: the first year.' },
      drinkTo: { type: 'integer', description: 'Your own drink window: the last year.' },
      onOrder: { type: 'boolean', description: 'Bought but not delivered yet: the bottle is `ordered` until it arrives.' },
      expectedArrival: { type: 'string', pattern: '^\\d{4}-\\d{2}$', examples: ['2027-03'], description: 'With `onOrder`: the month it is expected.' },
    },
  },
  NewWine: {
    type: 'object',
    required: ['name', 'country'],
    description: [
      'A wine described by what its label says, for when you have no wine id. It is matched against the registry first: a wine the registry has is used as it is, and when a few come close the answer is `200` with `candidates` and nothing is added.',
      '',
      'Only a wine the registry does not have is created. On a server that reviews contributions, such as cellarion.app, it waits for a curator\'s check: your bottle shows it at once, nobody else sees it, and the curator may complete it, correct it or merge it into a wine the registry already has. Your bottle then follows, so read the wine id from the bottle rather than keeping the one this answer gave. Wines created this way count against a daily allowance per account.',
    ].join('\n'),
    properties: {
      name: { type: 'string', maxLength: 200, description: 'The wine\'s name as the label prints it, without the vintage.' },
      producer: { type: 'string', maxLength: 200, description: 'Who made it. Send it whenever you know it: without one the wine waits for a curator to find it.' },
      country: { type: 'string', examples: ['France'], description: 'The country\'s English name. A country this server does not recognise answers 400.' },
      region: { type: 'string', maxLength: 200 },
      appellation: { type: 'string', maxLength: 200 },
      classification: { type: 'string', maxLength: 200, description: 'A quality tier the label states, such as `Grand Cru Classé`.' },
      type: { type: 'string', enum: ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'], description: 'Left out, or a value not listed here, and the wine has no type until a curator sets one.' },
      colour: { type: 'string', enum: ['red', 'white', 'rosé'], description: 'The colour of a sparkling, dessert or fortified wine.' },
      grapes: { type: 'array', maxItems: 20, items: { type: 'string', maxLength: 200 }, description: 'Grape varieties, by name.' },
      confirmCreate: { type: 'boolean', description: 'Send `true` after an answer with `candidates` when none of them is your wine: the wine is then created. One exception: when the registry has a wine of this name from this producer under another appellation, that wine is used (`created: false`).' },
    },
  },
  AddedWine: {
    type: 'object',
    required: ['_id', 'name', 'producer', 'created', 'waitsForCheck', 'url'],
    properties: {
      _id: OBJECT_ID,
      name: { type: 'string' },
      producer: { type: ['string', 'null'] },
      created: { type: 'boolean', description: 'True when this call created the wine; false when the registry had it.' },
      waitsForCheck: { type: 'boolean', description: 'True while the wine waits for a curator: only you see it until then.' },
      url: { type: ['string', 'null'], format: 'uri', description: 'The wine\'s public page. Null when it has none, such as while the wine waits for a curator.' },
    },
  },
  AddBottleResponse: {
    type: 'object',
    required: ['bottle', 'wine'],
    properties: {
      bottle: ref('Bottle'),
      wine: ref('AddedWine'),
    },
  },
  WineCandidates: {
    type: 'object',
    required: ['candidates'],
    description: 'Nothing was added: the registry has wines close to the one you described. Send the request again with the right one\'s id as `wineDefinition`, or with `newWine.confirmCreate: true` when none of them is yours.',
    properties: {
      candidates: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          required: ['wine', 'score'],
          properties: {
            wine: {
              type: 'object',
              required: ['_id', 'name'],
              properties: {
                _id: OBJECT_ID,
                name: { type: 'string' },
                producer: { type: ['string', 'null'] },
                otherProducers: {
                  type: 'array',
                  description: 'Other names of the same producer, when it was renamed or is known by two. A label can have one of them, and Cellarion finds the wine by each. Mostly empty.',
                  items: {
                    type: 'object',
                    required: ['name', 'kind', 'lastVintage'],
                    properties: {
                      name: { type: 'string' },
                      kind: { type: 'string', enum: ['former', 'also', 'current'], description: '`former`: it was called this before. `also`: both names are in use. `current`: the name in use today, for a wine that Cellarion still has under an older one. Values may be added.' },
                      lastVintage: { type: ['integer', 'null'], description: 'The last vintage with a former name on the label, or null when it is not known.' },
                    },
                  },
                },
                appellation: { type: ['string', 'null'] },
                type: WINE_TYPE,
                country: { oneOf: [{ type: 'null' }, ref('NamedRef')] },
                region: { oneOf: [{ type: 'null' }, ref('NamedRef')] },
                image: { type: ['string', 'null'], description: 'The wine\'s registry photo as a thumbnail path on this server (see Images), or null.' },
              },
            },
            score: { type: 'number', minimum: 0, maximum: 1, description: 'How close it is to what you sent, up to 1. Let the member choose also when it is 1.' },
          },
        },
      },
    },
  },

  // Consume
  ConsumeRequest: {
    type: 'object',
    properties: {
      reason: { type: 'string', enum: ['drank', 'gifted', 'sold', 'other'], default: 'drank' },
      rating: { type: 'number', description: 'Your rating of the bottle, in `consumedRatingScale`.' },
      consumedRatingScale: { ...RATING_SCALE, description: 'The scale of `rating`. Defaults to `"5"` (stars) when left out.' },
      note: { type: 'string', maxLength: 1000 },
      consumedAt: { type: 'string', description: 'When it was drunk, if not now: a date or date-time, not in the future.' },
      ifActive: {
        type: 'boolean',
        description: 'Send `true`. The bottle is then consumed only if it is still in the cellar; one that already left (consumed elsewhere) answers 409 `state_changed` instead of being overwritten.',
      },
    },
  },
  ConsumeResponse: {
    type: 'object',
    required: ['bottle'],
    properties: { bottle: ref('Bottle') },
  },

  // Moving
  MoveRequest: {
    type: 'object',
    required: ['toCellarId'],
    properties: { toCellarId: { ...OBJECT_ID, description: 'The cellar to move the bottle to. You must own it or be its editor.' } },
  },
  MoveResponse: {
    type: 'object',
    required: ['bottle'],
    properties: { bottle: ref('Bottle') },
  },
  PlaceRequest: {
    type: 'object',
    required: ['bottleId'],
    properties: {
      bottleId: { ...OBJECT_ID, description: 'The bottle to put in the slot.' },
      expectOccupant: {
        ...NULL_ID,
        description: 'What you believe is in the slot now: `null` for an empty slot, or the id of the bottle there. A slot that holds something else answers 409 `slot_changed` and nothing changes. Leave it out to place the bottle whatever is there.',
      },
    },
  },
  PlaceResponse: {
    type: 'object',
    required: ['rack', 'displaced'],
    properties: {
      rack: ref('RackSummary'),
      displaced: { ...NULL_ID, description: 'The bottle that was in the slot and is now in no rack, or null when the slot was free.' },
    },
  },
  UnplaceResponse: {
    type: 'object',
    required: ['rack', 'removed'],
    properties: {
      rack: ref('RackSummary'),
      removed: { ...NULL_ID, description: 'The bottle that was taken out of the slot, or null when the slot was already empty.' },
    },
  },

  // Climate
  ClimateIngestRequest: {
    type: 'object',
    required: ['readings'],
    properties: {
      readings: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          required: ['channel', 'type', 'value'],
          properties: {
            channel: { type: 'string', pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$', description: 'Your name for the sensor, e.g. `fridge`.' },
            type: { type: 'string', enum: ['temperature', 'humidity'] },
            value: { type: 'number', description: '°C (or °F when `unit` is F), or % relative humidity.' },
            unit: { type: 'string', enum: ['C', 'F'], description: 'Unit of a temperature value. Omitted means °C; a °F value is converted on arrival and stored in °C. Any other value rejects the reading with `invalid_unit`.' },
            ts: { type: 'string', format: 'date-time', description: 'When it was measured, if not now.' },
          },
        },
      },
      firmware: { type: 'string', maxLength: 100 },
      rssi: { type: 'number' },
    },
  },
  ClimateIngestResponse: {
    type: 'object',
    required: ['accepted', 'rejected', 'intervalS'],
    properties: {
      accepted: { type: 'integer', minimum: 0 },
      rejected: { type: 'integer', minimum: 0 },
      errors: {
        type: 'array',
        maxItems: 10,
        items: { type: 'object', required: ['index', 'reason'], properties: { index: { type: 'integer', minimum: 0 }, reason: { type: 'string' } } },
      },
      intervalS: { type: 'integer', minimum: 1, description: 'Seconds to wait before the next post.' },
    },
  },

  ...lights.schemas,

  TokenRevoked: {
    type: 'object',
    required: ['message', 'id', 'name'],
    properties: { message: { type: 'string' }, id: OBJECT_ID, name: { type: 'string' } },
  },
};

// The bulk add, written in openapi/bulkAdd.js, with the single add's fields.
const bulkAdd = bulkAddSection({ ref, json, ok, errors, scope, OBJECT_ID, bottleFields: omit(schemas.AddBottleRequest.properties, 'cellar'), ID, addedBottle: exampleAdded });
Object.assign(schemas, bulkAdd.schemas);

// ── Examples ───────────────────────────────────────────────────────────────
const examples = {
  inventory: {
    schema: 1,
    generatedAt: '2026-10-22T08:00:00.000Z',
    cellars: [{ id: ID.cellar, name: 'Home', role: 'owner' }, { id: ID.shared, name: 'Summer house', role: 'editor' }],
    racks: [{ id: ID.rack, cellar: ID.cellar, name: 'Wine fridge' }],
    wines: {
      [ID.wine]: {
        name: 'Château Exemple', displayName: 'Château Exemple', producer: 'Château Exemple', type: 'red', colour: null,
        country: 'France', region: 'Pauillac', appellation: 'Pauillac', classification: null, labelSweetness: null, sweetnessStyle: null,
        sweetnessCategory: null, sweetnessCategoryBasis: null,
        grapes: ['Cabernet Sauvignon', 'Merlot'], image: THUMB,
        profile: { body: 'full', acidity: 'medium', sweetness: 'dry', tannin: 'high', flavors: ['blackcurrant', 'cedar'], foodPairings: ['lamb'] },
      },
    },
    bottles: [{
      id: ID.bottle, wine: ID.wine, pending: null, cellar: ID.cellar, status: 'active',
      vintage: '2015', size: '750ml', price: 350, currency: 'SEK', rating: 92, ratingScale: '100',
      notes: 'For a birthday', purchaseDate: '2024-05-01', purchaseLocation: 'Wine shop',
      addedAt: '2025-01-02T10:00:00.000Z', opened: false, consumed: null, maturity: 'peak',
      window: { drinkFrom: 2022, peakFrom: 2025, peakUntil: 2032, drinkTo: 2038 },
      location: { rack: ID.rack, rackName: 'Wine fridge', position: 5, shelf: 2, row: 1, col: 2, wall: null },
      place: null, image: THUMB,
      personal: [{ key: 'Closure', type: 'text', unit: null, value: 'cork', level: 'bottle', by: 'alice' }],
    }],
  },
};

// ── Operations ─────────────────────────────────────────────────────────────
const paths = {
  '/api/inventory': {
    get: {
      operationId: 'getInventory',
      tags: ['Inventory'],
      summary: 'The whole inventory in one read',
      description: [
        'Every bottle still in your cellars and in the cellars shared with you, each with its wine, its drink window, where it is (rack, shelf, row, slot) and its personal fields. **Start here**: one call replaces paging the bottle list, and an unchanged poll costs almost nothing.',
        '',
        'Send the `ETag` of the copy you hold as `If-None-Match`. When nothing changed you get `304` with no body. The tag moves when any of the data changes, and at least every 30 minutes.',
        '',
        'Limited to 60 requests per user per 10 minutes, 304s included. Poll every few minutes, or refetch when the event stream says something changed.',
        '',
        'Add `include=consumed` to get the drunk, gifted and sold bottles too, in the same shape: their `status` says how they left and `consumed` holds when, the rating and the note. They come newest finished first, up to a limit (10,000 today); `consumedTotal` says how many there are and `consumedTruncated` whether some were left out. Without it the answer is unchanged. Each `include` has its own `ETag`.',
      ].join('\n'),
      security: scope('read'),
      parameters: [
        { $ref: '#/components/parameters/IfNoneMatch' },
        {
          name: 'include',
          in: 'query',
          schema: { type: 'string', enum: ['consumed'] },
          description: '`consumed` = also the bottles that left the cellar (drunk, gifted, sold, other), newest finished first, up to a limit; see `consumedTruncated`. Any other value answers `400`.',
        },
      ],
      responses: {
        200: ok('The inventory.', ref('Inventory'), examples.inventory, {
          ETag: { $ref: '#/components/headers/ETag' },
          'Cache-Control': { description: 'Always `no-store`: the answer holds personal data.', schema: { type: 'string', const: 'no-store' } },
        }),
        304: {
          description: 'Nothing changed since that ETag. No body.',
          headers: { ETag: { $ref: '#/components/headers/ETag' }, ...rateLimitHeaders },
        },
        ...errors(400, 401, 403, 429),
      },
    },
  },
  '/api/events/stream': {
    get: {
      operationId: 'streamEvents',
      tags: ['Live updates'],
      summary: 'Server-sent events when your data changes',
      description: [
        'A long-lived `text/event-stream` (Server-Sent Events). It says *that* something changed, not what: refetch what you show (for example `GET /api/inventory` with its ETag).',
        '',
        'On connect: `retry: 5000`, then `event: ready`. Events: `stats_changed` (`data: {"reason": "…"}`) when bottles or cellars change, `racks_changed` (`data: {"reason": "…"}`) when a bottle is put in a rack slot, moved between slots or taken out of one, or a rack itself changes (a bottle that leaves its slot because it was drunk, deleted or moved to another cellar sends `stats_changed`), `notification` (`data: {"id": "…", "type": "…"}`) and `climate` (`data: {"device": "…"}`). Events are coalesced over about 2 seconds; while racks keep changing, `racks_changed` comes at most about twice a minute. A `: hb` comment arrives every 25 seconds; treat 90 seconds of silence as a lost connection and reconnect with backoff.',
        '',
        'A stream lasts at most 24 hours and closes when the token is revoked. At most 5 streams per user (429 beyond). New event names may appear; ignore the ones you don\'t know.',
      ].join('\n'),
      security: scope('read'),
      responses: {
        200: {
          description: 'The event stream.',
          content: { 'text/event-stream': { schema: { type: 'string' }, example: 'retry: 5000\n\nevent: ready\ndata: {}\n\nevent: stats_changed\ndata: {"reason":"bottle.consume"}\n\n: hb\n\n' } },
        },
        ...errors(401, 403, 429),
      },
    },
  },
  '/api/auth/whoami': {
    get: {
      operationId: 'whoAmI',
      tags: ['Tokens'],
      summary: 'Which account this token belongs to',
      description: 'The account id only, no personal details. Useful to check that a new token belongs to the same account as the old one.',
      security: scope('read'),
      responses: {
        200: ok('The account id.', ref('WhoAmI'), { id: ID.user }),
        ...errors(401, 403),
      },
    },
  },
  '/api/cellars': {
    get: {
      operationId: 'listCellars',
      tags: ['Cellars and bottles'],
      summary: 'Your cellars and the ones shared with you',
      security: scope('read'),
      responses: {
        200: ok('The cellars, newest first.', ref('CellarList'), {
          count: 1,
          cellars: [{
            _id: ID.cellar, name: 'Home', description: 'The basement', user: ID.user, userRole: 'owner', userColor: null,
            createdAt: '2025-01-02T10:00:00.000Z', updatedAt: '2025-01-02T10:00:00.000Z',
          }],
        }),
        ...errors(401, 403),
      },
    },
  },
  '/api/bottles': {
    get: {
      operationId: 'listBottles',
      tags: ['Cellars and bottles'],
      summary: 'Bottles in the cellars you own, filtered and paged',
      description: 'Bottles in cellars you **own** (shared cellars are not included; `GET /api/inventory` covers both). By default only bottles still in the cellar. For everything at once, prefer `GET /api/inventory`.',
      security: scope('read'),
      parameters: [
        { $ref: '#/components/parameters/Limit' },
        { $ref: '#/components/parameters/Offset' },
        { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'all', 'ordered', 'drank', 'gifted', 'sold', 'other', 'consumed'], default: 'active' }, description: '`consumed` = drank, gifted, sold or other.' },
        { name: 'maturity', in: 'query', schema: { type: 'string', examples: ['peak', 'late,declining'] }, description: 'One or more of `not-ready`, `early`, `peak`, `late`, `declining`, `none`, comma-separated.' },
        { name: 'search', in: 'query', schema: { type: 'string' }, description: 'Words that must all appear (accents ignored) in the wine name, producer, grapes, country, region, appellation, type, notes or location.' },
        { name: 'type', in: 'query', schema: { type: 'string' }, description: 'Wine type, e.g. `red`. Comma-separated for several.' },
        { name: 'vintage', in: 'query', schema: { type: 'string' }, description: 'One or more vintages, comma-separated.' },
        { name: 'sweetnessCategory', in: 'query', schema: { type: 'string', examples: ['dry', 'off-dry,medium-sweet'] }, description: 'One or more of `dry`, `off-dry`, `medium-sweet`, `sweet`, comma-separated: the bottles whose wine reads as one of them (the wine\'s `sweetnessCategory`). `not-stated` finds the wines that could state one and do not. A fortified wine, a drink that is not wine and a bottle without a wine are found by none of them, and a value that names none of the five finds nothing.' },
        { name: 'sort', in: 'query', schema: { type: 'string', enum: ['createdAt', '-createdAt', 'vintage', '-vintage', 'price', '-price', 'rating', '-rating', 'name', '-name', 'maturity', '-maturity'], default: '-createdAt' }, description: 'A leading `-` sorts descending.' },
      ],
      responses: {
        200: ok('One page of bottles.', ref('BottleList'), { bottles: { count: 1, total: 1, limit: 30, skip: 0, items: [exampleBottle] } }),
        ...errors(401, 403),
      },
    },
    post: {
      operationId: 'addBottle',
      tags: ['Adding bottles'],
      summary: 'Add a bottle to a cellar',
      description: [
        'Adds one bottle to a cellar you own or edit. Needs the `write` scope. A bottle belongs to the owner of the cellar it is in.',
        '',
        'Name the wine by its id (`wineDefinition`) when you have one, or describe it (`newWine`). A description is matched against the registry: a wine the registry has is used as it is; when several come close the answer is `200` with `candidates` and nothing is added; only a wine it does not have is created, and on a server that reviews contributions it waits for a curator\'s check (see `NewWine`).',
        '',
        'New wines count against a daily allowance per account (UTC days). When it is used up, a description of a wine the registry has still adds the bottle, and one that would create a wine answers `429` with `code: new_wine_limit` and the allowance as `limit` (`0` when this server creates no wines through the API).',
        '',
        'Send an `Idempotency-Key` so a retry after a lost answer never adds the bottle twice. Place the bottle in a rack afterwards with `PUT /api/racks/{rackId}/slots/{position}`.',
      ].join('\n'),
      security: scope('write'),
      parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
      requestBody: {
        required: true,
        content: json(ref('AddBottleRequest'), {
          cellar: ID.cellar,
          newWine: { name: 'Château Exemple', producer: 'Château Exemple', country: 'France', appellation: 'Pauillac', type: 'red' },
          vintage: '2016', price: 395, currency: 'SEK', purchaseDate: '2026-11-20', purchaseLocation: 'Wine shop',
        }),
      },
      responses: {
        201: ok('The bottle, with its wine as an id, and what became of the wine.', ref('AddBottleResponse'), exampleAdded),
        200: ok('Nothing was added: the registry has wines close to the one described.', ref('WineCandidates'), {
          candidates: [{ wine: { _id: ID.wine, name: 'Château Exemple', producer: 'Château Exemple', otherProducers: [], appellation: 'Pauillac', type: 'red', country: { _id: ID.country, name: 'France' }, region: { _id: ID.region, name: 'Pauillac' }, image: THUMB }, score: 0.82 }],
        }),
        ...errors(400, 401, 403, 404, 409, 422, 429),
      },
    },
  },
  ...bulkAdd.paths,
  '/api/bottles/{bottleId}': {
    get: {
      operationId: 'getBottle',
      tags: ['Cellars and bottles'],
      summary: 'One bottle',
      security: scope('read'),
      parameters: [{ $ref: '#/components/parameters/BottleId' }],
      responses: {
        200: ok('The bottle.', ref('BottleDetail'), {
          bottle: exampleBottle, userRole: 'owner', rackInfo: { rackId: ID.rack, rackName: 'Wine fridge', position: 5 },
          defaultImageUrl: null, vintageImageUrl: null, pendingImageUrl: null, otherVintageImageUrl: null,
        }),
        ...errors(401, 403, 404),
      },
    },
  },
  '/api/bottles/{bottleId}/consume': {
    post: {
      operationId: 'consumeBottle',
      tags: ['Drinking'],
      summary: 'Take a bottle out of the cellar',
      description: 'Marks the bottle drunk (or gifted, sold, other). Needs the `consume` scope and editor access to the cellar. Send `ifActive: true` so a bottle that already left the cellar is never overwritten.',
      security: scope('consume'),
      parameters: [{ $ref: '#/components/parameters/BottleId' }],
      requestBody: {
        required: false,
        content: json(ref('ConsumeRequest'), { reason: 'drank', rating: 4, consumedRatingScale: '5', note: 'With friends', ifActive: true }),
      },
      responses: {
        200: ok('The bottle, now out of the cellar.', ref('ConsumeResponse'), { bottle: { ...withoutImageUrls(exampleBottle), wineDefinition: ID.wine, status: 'drank', consumedAt: '2026-10-22T19:30:00.000Z', consumedReason: 'drank' } }),
        ...errors(400, 401, 403, 404, 409, 429),
      },
    },
  },
  '/api/bottles/{bottleId}/move': {
    post: {
      operationId: 'moveBottle',
      tags: ['Moving bottles'],
      summary: 'Move a bottle to another cellar',
      description: 'Moves a bottle that is in a cellar, or on order, to another cellar. Needs the `write` scope, and you must own or be an editor of both cellars. A bottle belongs to the owner of the cellar it is in, so a bottle moved into a cellar someone else owns becomes theirs. Everything recorded on the bottle is kept. It leaves its rack slot and arrives in no rack: place it with `PUT /api/racks/{rackId}/slots/{position}`.',
      security: scope('write'),
      parameters: [{ $ref: '#/components/parameters/BottleId' }],
      requestBody: {
        required: true,
        content: json(ref('MoveRequest'), { toCellarId: ID.cellar2 }),
      },
      responses: {
        200: ok('The bottle, now in the other cellar.', ref('MoveResponse'), { bottle: { ...withoutImageUrls(exampleBottle), wineDefinition: ID.wine, cellar: ID.cellar2 } }),
        ...errors(400, 401, 403, 404, 409, 429),
      },
    },
  },
  '/api/racks': {
    get: {
      operationId: 'listRacks',
      tags: ['Cellars and bottles'],
      summary: 'The racks in one cellar',
      description: 'With a token, racks are read in summary form: send `summary=1`. Slots carry bottle ids only.',
      security: scope('read'),
      parameters: [
        { name: 'cellar', in: 'query', required: true, schema: OBJECT_ID },
        { name: 'summary', in: 'query', required: true, schema: { type: 'string', const: '1' } },
      ],
      responses: {
        200: ok('The racks.', ref('RackList'), {
          racks: [exampleRack],
        }),
        ...errors(400, 401, 403, 404),
      },
    },
  },
  '/api/racks/{rackId}/slots/{position}': {
    put: {
      operationId: 'placeBottle',
      tags: ['Moving bottles'],
      summary: 'Put a bottle in a rack slot',
      description: [
        'Places a bottle in a slot, or moves it there. A bottle sits in one slot at a time, so it leaves the slot it was in, in this rack or in another rack of the cellar. Needs the `write` scope and editor access to the cellar.',
        '',
        'The bottle must be in the rack\'s cellar and still in the cellar: one on order or already drunk answers 400. A bottle that is in the slot already is taken out of the rack, stays in the cellar and is named in `displaced`. Send `expectOccupant` to refuse that instead.',
        '',
        'Slot numbers are the `position` in `GET /api/racks` and in a bottle\'s `location` in `GET /api/inventory`.',
      ].join('\n'),
      security: scope('write'),
      parameters: [{ $ref: '#/components/parameters/RackId' }, { $ref: '#/components/parameters/Position' }],
      requestBody: {
        required: true,
        content: json(ref('PlaceRequest'), { bottleId: ID.bottle2, expectOccupant: null }),
      },
      responses: {
        200: ok('The rack in summary form, and the bottle that had to leave the slot.', ref('PlaceResponse'), {
          rack: { ...exampleRack, slots: [{ position: 2, bottle: ID.bottle2 }, { position: 5, bottle: ID.bottle }] },
          displaced: null,
        }),
        ...errors(400, 401, 403, 404, 409, 429),
      },
    },
    delete: {
      operationId: 'unplaceBottle',
      tags: ['Moving bottles'],
      summary: 'Take a bottle out of a rack slot',
      description: 'Empties the slot. The bottle stays in the cellar, in no rack. A slot that is already empty answers 200 with `removed: null`; a position the rack does not have answers 400. Needs the `write` scope and editor access to the cellar.',
      security: scope('write'),
      parameters: [
        { $ref: '#/components/parameters/RackId' },
        { $ref: '#/components/parameters/Position' },
        { name: 'expect', in: 'query', schema: OBJECT_ID, description: 'The id of the bottle you believe is in the slot. A slot that holds another bottle, or none, answers 409 `slot_changed` and nothing changes.' },
      ],
      responses: {
        200: ok('The rack in summary form, and the bottle that was taken out.', ref('UnplaceResponse'), { rack: { ...exampleRack, slots: [] }, removed: ID.bottle }),
        ...errors(400, 401, 403, 404, 409, 429),
      },
    },
  },
  '/api/stats/overview': {
    get: {
      operationId: 'getStatsOverview',
      tags: ['Statistics'],
      summary: 'Statistics over the cellars you own',
      description: 'Values in your preferred currency and rating scale. Cached for up to 30 minutes.',
      security: scope('read'),
      responses: {
        200: ok('The statistics.', ref('StatsOverview'), {
          stats: {
            overview: {
              totalBottles: 42, totalConsumed: 17, uniqueWines: 30, totalCellars: 1, totalCountries: 6, totalGrapes: 12,
              totalValue: 15420, currency: 'SEK', avgPrice: 367.14, avgRating: 78, targetRatingScale: '5',
              oldestVintage: 2005, newestVintage: 2023, bottlesDrunk: 15, bottlesGifted: 2, bottlesSold: 0,
            },
            maturity: { declining: 1, late: 3, peak: 12, early: 9, notReady: 10, noProfile: 7 },
            pace: { avgIntakePerYear: 24, avgOutputPerYear: 18, netPerYear: 6, runway: 2 },
            byType: { red: 25, white: 12, sparkling: 5 },
            byCountry: [{ name: 'France', count: 20 }, { name: 'Italy', count: 9 }],
            cellarBreakdown: [{ id: ID.cellar, name: 'Home', bottleCount: 42, value: 15420 }],
            topProducers: [{ name: 'Château Exemple', count: 4 }],
            urgencyLadder: [{ id: ID.bottle2, cellarId: ID.cellar, name: 'Exemple Blanc', producer: 'Domaine Exemple', vintage: '2016', type: 'white', price: 210, status: 'late', drinkUntil: 2027, image: THUMB }],
          },
        }),
        ...errors(401, 403),
      },
    },
  },
  '/api/notifications': {
    get: {
      operationId: 'listNotifications',
      tags: ['Notifications'],
      summary: 'Your 30 newest notifications',
      security: scope('read'),
      responses: {
        200: ok('The notifications.', ref('NotificationList'), {
          notifications: [{
            _id: ID.notification, type: 'restock_alert', title: 'Restock Suggestion',
            message: 'You just finished your last bottle similar to Château Exemple. Time to restock?',
            link: '/restock', read: false, createdAt: '2026-10-21T18:00:00.000Z',
          }],
          unreadCount: 1,
        }),
        ...errors(401, 403),
      },
    },
  },
  '/api/notifications/unread-count': {
    get: {
      operationId: 'getUnreadCount',
      tags: ['Notifications'],
      summary: 'The unread count, cheaply',
      description: 'Poll this instead of the list; fetch the list when `newestId` or `unreadCount` changes.',
      security: scope('read'),
      responses: {
        200: ok('The count and the newest id.', ref('UnreadCount'), { unreadCount: 1, newestId: ID.notification }),
        ...errors(401, 403),
      },
    },
  },
  '/api/climate/ingest': {
    post: {
      operationId: 'ingestClimate',
      tags: ['Climate sensors'],
      summary: 'Post sensor readings',
      description: 'For a temperature or humidity sensor in a cellar. Authenticate with the device token shown when you add a climate device in the app (it carries only the `climate` scope). Readings are validated one by one: the valid ones are kept, the others reported in `errors`. Wait `intervalS` seconds between posts.',
      security: scope('climate'),
      requestBody: {
        required: true,
        content: json(ref('ClimateIngestRequest'), { readings: [{ channel: 'fridge', type: 'temperature', value: 12.4 }, { channel: 'fridge', type: 'humidity', value: 68 }], firmware: 'esp32-1.0' }),
      },
      responses: {
        202: ok('Readings received.', ref('ClimateIngestResponse'), { accepted: 2, rejected: 0, intervalS: 300 }),
        ...errors(400, 401, 403, 404, 429),
      },
    },
  },
  ...lights.paths,
  '/api/tokens/self': {
    delete: {
      operationId: 'revokeOwnToken',
      tags: ['Tokens'],
      summary: 'Revoke the token making this request',
      description: 'Any personal token may revoke itself, whatever its scopes, for example when an integration is removed. Its event streams close too. The token of a climate device or a light controller is retired by removing its device in the app instead (403).',
      security: [{ apiToken: [] }],
      responses: {
        200: ok('Revoked.', ref('TokenRevoked'), { message: 'Token revoked', id: ID.token, name: 'Home Assistant' }),
        ...errors(401, 403),
      },
    },
  },
  '/api/health': {
    get: {
      operationId: 'getHealth',
      tags: ['Server'],
      summary: 'Is the server up, and which version is it',
      description: 'No token needed. A self-hosted server may run an older version than cellarion.app: read `version`, or treat a 404 or 403 on a documented path as "not supported here" and carry on without it.',
      security: [],
      responses: {
        200: ok('Up.', ref('Health'), { status: 'ok', mongo: 'connected', version: '1.275.0' }),
        503: { description: 'Starting, stopping or without its database.', content: json(ref('Health'), { status: 'draining', mongo: 'connected', version: '1.275.0' }) },
      },
    },
  },
  '/api/uploads/thumbs/{folder}/{file}': {
    get: {
      operationId: 'getThumbnail',
      tags: ['Images'],
      summary: 'A bottle or wine thumbnail',
      description: 'The `image` paths in `GET /api/inventory`, and those of the wines among `candidates`, point here. No token needed: the file names are random. Fetch only paths of exactly this shape.',
      security: [],
      parameters: [
        { name: 'folder', in: 'path', required: true, schema: { type: 'string', enum: ['processed', 'originals'] } },
        { name: 'file', in: 'path', required: true, schema: { type: 'string', pattern: '^[A-Za-z0-9_-]+\\.(png|jpe?g|webp)\\.webp$' } },
      ],
      responses: {
        200: { description: 'A WebP image.', content: { 'image/webp': { schema: { type: 'string', contentMediaType: 'image/webp' } } } },
        404: { description: 'No such image.', content: json(ref('Error'), { error: 'Not found' }) },
        503: { description: 'The thumbnail is being rendered; try again after `Retry-After` seconds.' },
      },
    },
  },
  '/api/openapi.json': {
    get: {
      operationId: 'getOpenApiDocument',
      tags: ['Server'],
      summary: 'This document',
      description: 'The OpenAPI 3.1 description of this server\'s public API, for its own version. No token needed.',
      security: [],
      responses: {
        200: {
          description: 'The OpenAPI document.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['openapi', 'info', 'paths'],
                properties: { openapi: { type: 'string', const: '3.1.0' }, info: { type: 'object' }, paths: { type: 'object' } },
              },
            },
          },
        },
      },
    },
  },
};

const components = {
  securitySchemes: {
    apiToken: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'cel_…',
      description: [
        'A personal API token, created under Settings → API tokens. Send it as `Authorization: Bearer cel_…`; never in a URL.',
        '',
        'Each token has scopes; an operation lists the scope it needs:',
        '- `read`: read your cellars, bottles, racks, personal fields, statistics and notifications, and the event stream.',
        '- `consume`: take bottles out of the cellar.',
        '- `climate`: post sensor readings (device tokens, made when you add a climate device).',
        '- `lights`: a light controller\'s stream, frame and status report, nothing else (device tokens, made when you add a light controller).',
        '- `write`: add bottles, and move one to another cellar, into a rack slot or out of one. It is the broadest scope: the same token also works over MCP, where it can add, edit and delete bottles, racks and cellars, change your profile and make a download link for your account export. Give it only to something you trust.',
        '',
        'A request the token\'s scopes don\'t cover answers 403. A revoked or unknown token answers 401.',
      ].join('\n'),
    },
  },
  parameters: {
    BottleId: { name: 'bottleId', in: 'path', required: true, schema: OBJECT_ID },
    RackId: { name: 'rackId', in: 'path', required: true, schema: OBJECT_ID },
    Position: { name: 'position', in: 'path', required: true, schema: { type: 'integer', minimum: 1 }, description: 'The 1-based slot number.' },
    Limit: { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 30 } },
    Offset: { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 }, description: 'Items to skip. `skip` is accepted as a synonym.' },
    IfNoneMatch: { name: 'If-None-Match', in: 'header', schema: { type: 'string' }, description: 'The `ETag` of the copy you hold, exactly as you received it.' },
    IdempotencyKey: {
      name: 'Idempotency-Key',
      in: 'header',
      schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,100}$' },
      description: 'A key of your own, new for each request: each bottle added alone, each call of a bulk add (a UUID will do). The same request sent again with the same key adds nothing and gets the first answer back, with `Idempotent-Replayed: true`; sent while the first is still running, it answers `409`. The same key with a different request, such as another bottle, answers `422`. A key is remembered for 8 days. Not remembered: an answer of `429` or `5xx`, a `200` with `candidates`, the `409` of an add that met another request creating the same wine, and a bulk add that added no bottle, so the request completed with your choice may carry the same key.',
    },
  },
  headers: {
    ETag: { description: 'A weak validator for this answer. Send it back as `If-None-Match`.', schema: { type: 'string', pattern: '^W/".+"$' } },
    RateLimitLimit: { description: 'Requests allowed in the current window.', schema: { type: 'integer' } },
    RateLimitRemaining: { description: 'Requests left in the current window.', schema: { type: 'integer' } },
    RateLimitReset: { description: 'Seconds until the window resets.', schema: { type: 'integer' } },
    RateLimitPolicy: { description: 'The limit and the window in seconds, e.g. `60;w=600`.', schema: { type: 'string' } },
    RetryAfter: { description: 'Seconds to wait before retrying.', schema: { type: 'integer' } },
  },
  responses: {
    BadRequest: { description: 'The request is malformed, e.g. an invalid id or value.', content: json(ref('Error'), { error: 'Invalid ID' }) },
    Unauthorized: { description: 'No token, or the token is invalid or revoked. Ask the user for a new one; retrying will not help.', content: json(ref('Error'), { error: 'Invalid token' }) },
    Forbidden: {
      description: 'The token lacks the scope this operation needs, or the caller lacks the role in that cellar. A path that is not exactly a documented one, such as a malformed id, answers 403 too. On a self-hosted server it can also mean the server is older than this operation.',
      content: json(ref('Error'), { error: 'API token scope insufficient for this request' }),
    },
    NotFound: { description: 'No such resource visible to the caller, or a server older than this operation. On an add, `code` says what was not found: `cellar_not_found` or `wine_not_found`. A bulk add answers the second for one bottle in its `results`.', content: json(ref('Error'), { error: 'Bottle not found' }) },
    Conflict: { description: 'The state moved on, e.g. the bottle already left the cellar (`code: state_changed`), is still on order, or a rack slot holds something other than you expected (`code: slot_changed`). Also a request whose `Idempotency-Key` is still being answered: wait `Retry-After` seconds. And an add that met another request creating the same wine: send it again, with the same key.', content: json(ref('Error'), { error: 'This bottle has already left the cellar', code: 'state_changed' }) },
    KeyReused: { description: 'The `Idempotency-Key` was already used for a different request: another operation, or this one with a different body. Use a new key for each request, and for a request you changed.', content: json(ref('Error'), { error: 'Idempotency-Key was already used for a different request' }) },
    TooManyRequests: {
      description: 'Rate limited. Wait `Retry-After` seconds. On `POST /api/bottles`, `code: new_wine_limit` means today\'s allowance of new wines is used up: `Retry-After` is the time to the next UTC day (absent when `limit` is `0`: waiting will not help), and bottles of wines the registry has can still be added. A bulk add answers it for each bottle in its `results`, with `retryAfter`.',
      headers: { 'Retry-After': { $ref: '#/components/headers/RetryAfter' }, ...rateLimitHeaders },
      content: json(ref('Error'), { error: 'Too many requests, please try again later' }),
    },
  },
  schemas,
};

const TAGS = [
  { name: 'Inventory', description: 'Everything in your cellars in one cheap, cacheable read. Most integrations need only this.' },
  { name: 'Live updates', description: 'Know when to refetch, without polling.' },
  { name: 'Cellars and bottles', description: 'Cellars, filtered bottle lists, one bottle, racks.' },
  { name: 'Adding bottles', description: `Add a bottle, or up to ${BULK_ADD_MAX} at once, of a wine the registry has or one you describe.` },
  { name: 'Drinking', description: 'Take a bottle out of the cellar.' },
  { name: 'Moving bottles', description: 'Move a bottle to another cellar, into a rack slot or out of one.' },
  { name: 'Statistics', description: 'Totals and drink-window counts for dashboards.' },
  { name: 'Notifications', description: 'Restock suggestions, drink-window reminders and other notices.' },
  { name: 'Climate sensors', description: 'Temperature and humidity from a sensor in your cellar.' },
  lights.tag,
  { name: 'Images', description: 'Thumbnails referenced by other answers.' },
  { name: 'Tokens', description: 'The token itself: who it belongs to, and revoking it.' },
  { name: 'Server', description: 'Health, version and this document.' },
];

/**
 * The document for one server. `version` is the server's own version;
 * `serverUrl` its public address (FRONTEND_URL), so a self-hosted server's
 * document points at itself. `addOns` is the state of that feature's flag:
 * while it is 'off' the document does not mention add-ons.
 */
function buildOpenApiDocument({ version, serverUrl = 'https://cellarion.app', addOns = 'off' } = {}) {
  const doc = {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: 'Cellarion API',
      version: version || '0.0.0',
      summary: 'Read your cellar, add bottles, take them out, move them, post sensor readings.',
      description: guideMarkdown(serverUrl, { addOns }),
      termsOfService: `${serverUrl}/developers#section/Terms-of-use`,
      license: { name: 'AGPL-3.0', identifier: 'AGPL-3.0-only' },
      contact: { name: 'Cellarion', url: 'https://github.com/jagduvi1/Cellarion' },
    },
    servers: [{ url: serverUrl }],
    security: [{ apiToken: [] }],
    tags: TAGS,
    paths: withSamples(serverUrl),
    components,
  };
  if (addOns === 'off') return doc;
  return withAddOns(doc, { ref, json, ok, errors, OBJECT_ID, RATING_SCALE, ID, serverUrl, withSamples, early: addOns === 'beta', rateLimitHeaders });
}

/**
 * The operations with their curl and Python samples for this base URL, and a
 * 429 on every one: every route passes the global per-address limiter
 * (app.js apiLimiter), whatever its own limits.
 */
function withSamples(base, operations = paths) {
  const samples = codeSamples(base);
  const out = {};
  for (const [path, item] of Object.entries(operations)) {
    out[path] = {};
    for (const [method, op] of Object.entries(item)) {
      out[path][method] = {
        ...op,
        responses: { ...op.responses, ...(op.responses['429'] ? {} : errors(429)) },
        'x-codeSamples': samples[op.operationId] || [],
      };
    }
  }
  return out;
}

module.exports = { buildOpenApiDocument };
