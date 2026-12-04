/**
 * The Registry API's contract: the OpenAPI 3.1 document for other apps that
 * build on the shared wine registry with an app key (routes/bridgeV1.js, as
 * an app key sees it at /api/registry/v1; services/registryAppView decides
 * what an app key receives). Served at /api/registry/openapi.json and shown at
 * /developers/registry.
 *
 * A separate document from openapi/document.js, which describes a person's own
 * cellar reached with a personal token: different credential, different data,
 * different licence. Documented = stable here too: fields are only added.
 * openapi/registryContract.test.js holds the real app to it.
 */

const json = (schema, example) => ({ 'application/json': { schema, ...(example !== undefined ? { example } : {}) } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const ok = (description, schema, example) => ({ description, content: json(schema, example) });
const errors = (...codes) => Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/${{
  400: 'BadRequest', 401: 'Unauthorized', 403: 'Forbidden', 404: 'NotFound', 409: 'Conflict', 429: 'TooManyRequests', 503: 'Closed',
}[c]}` }]));

const OBJECT_ID = { type: 'string', pattern: '^[a-f0-9]{24}$', examples: ['66f0c0ffee0123456789abcd'] };
const DATE_TIME = { type: 'string', format: 'date-time' };
const NULL_DATE_TIME = { type: ['string', 'null'], format: 'date-time' };
const NULL_STRING = { type: ['string', 'null'] };
const IMAGE_PARAM = {
  name: 'include', in: 'query', schema: { type: 'string', enum: ['image'] },
  description: '`image` adds each wine\'s `image`: the address of a member\'s photo of its label, or `null`. Without it the field is absent. See "Photos" in the guide.',
};

// ── Examples (fictional) ───────────────────────────────────────────────────
const WINE_ID = '66f0a1b2c3d4e5f6a7b8c905';
const IDENTITY_EXAMPLE = {
  id: WINE_ID, slug: 'chateau-exemple', url: 'https://cellarion.app/wines/chateau-exemple',
  producer: 'Château Exemple', name: 'Château Exemple',
  labelSweetness: null, sweetnessStyle: null,
  type: 'red', colour: null, appellation: 'Pauillac', classification: null, classifications: [],
  region: 'Bordeaux', country: 'France', grapes: ['Cabernet Sauvignon', 'Merlot'],
};
const LICENCE_EXAMPLE = {
  data: { name: 'ODbL-1.0', url: 'https://opendatacommons.org/licenses/odbl/1-0/', contents: 'DbCL-1.0', attribution: 'Wine data from the Cellarion registry (cellarion.app), ODbL' },
  photos: { credit: 'Photo: Cellarion registry', use: 'Show a photo next to its wine; do not collect the photos.' },
  terms: 'https://cellarion.app/terms',
};

// ── Schemas ────────────────────────────────────────────────────────────────
const SWEETNESS_TERM = {
  type: ['object', 'null'],
  description: 'A sweetness term the label prints (trocken, Brut Nature, amabile …), by its word and scale; `null` when the label prints none.',
  required: ['name', 'band', 'scale', 'regulated'],
  properties: { name: { type: 'string' }, band: { type: 'string' }, scale: { type: 'string', enum: ['still', 'sparkling'] }, regulated: { type: 'boolean' } },
};

const schemas = {
  Error: {
    type: 'object',
    description: 'Every error answers this shape. `error` is a message in English; `code` is a stable reason.',
    required: ['error'],
    properties: {
      error: { type: 'string' },
      code: { type: 'string', description: 'Among others: `no_key`, `invalid_key`, `invalid`, `not_found`, `quota`, `burst`, `rate_limited`, `banned`, `conflict`, `limit`, `closed`.' },
    },
  },
  Licence: {
    type: 'object',
    description: 'The licence the data in this reply is given under, in every reply. Show `data.attribution` where you use the data publicly.',
    required: ['data', 'photos', 'terms'],
    properties: {
      data: {
        type: 'object',
        required: ['name', 'url', 'contents', 'attribution'],
        properties: { name: { type: 'string', const: 'ODbL-1.0' }, url: { type: 'string', format: 'uri' }, contents: { type: 'string', const: 'DbCL-1.0' }, attribution: { type: 'string' } },
      },
      photos: {
        type: 'object',
        required: ['credit', 'use'],
        properties: { credit: { type: 'string' }, use: { type: 'string' } },
      },
      terms: { type: 'string', format: 'uri' },
    },
    example: LICENCE_EXAMPLE,
  },
  WineIdentity: {
    type: 'object',
    description: 'One wine of the registry: who made it, where, of what. Vintage-neutral: a vintage is yours to add.',
    required: ['id', 'slug', 'url', 'producer', 'name', 'labelSweetness', 'sweetnessStyle', 'type', 'colour', 'appellation', 'classification', 'classifications', 'region', 'country', 'grapes'],
    properties: {
      id: OBJECT_ID,
      slug: NULL_STRING,
      url: { type: 'string', format: 'uri', description: 'The wine\'s page on cellarion.app. Link a wine you show on its own to it.' },
      producer: NULL_STRING,
      name: { type: 'string', description: 'The name without its label sweetness term, which is `labelSweetness`.' },
      labelSweetness: SWEETNESS_TERM,
      sweetnessStyle: {
        type: ['object', 'null'],
        description: 'The sweetness a wine is known by when its label prints no term, with where that is stated.',
        required: ['name', 'band', 'scale', 'regulated', 'source', 'sourceUrl'],
        properties: {
          name: { type: 'string' }, band: { type: 'string' }, scale: { type: 'string', enum: ['still', 'sparkling'] }, regulated: { type: 'boolean' },
          source: { type: 'string', enum: ['producer', 'trade'] }, sourceUrl: { type: ['string', 'null'] },
        },
      },
      type: { type: ['string', 'null'], enum: ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified', null] },
      colour: { type: ['string', 'null'], description: 'The colour of a sparkling, dessert or fortified wine; `null` for the rest.' },
      appellation: NULL_STRING,
      classification: NULL_STRING,
      classifications: {
        type: 'array',
        items: { type: 'object', required: ['name', 'kind'], properties: { name: { type: 'string' }, kind: NULL_STRING } },
      },
      region: NULL_STRING,
      country: NULL_STRING,
      grapes: { type: 'array', items: { type: 'string' } },
      image: {
        type: ['string', 'null'], format: 'uri',
        description: 'Only with `include=image`: a member\'s photo of the label, or `null` when there is none to share. Show it next to this wine, credited; see "Photos" in the guide.',
      },
    },
    example: IDENTITY_EXAMPLE,
  },
  Wine: {
    description: 'One wine with what an app may show of it.',
    allOf: [
      ref('WineIdentity'),
      {
        type: 'object',
        required: ['updatedAt', 'profile', 'values'],
        properties: {
          updatedAt: NULL_DATE_TIME,
          profile: {
            type: ['object', 'null'],
            description: 'The wine\'s description as its public page shows it; `null` when it has none yet. `source` says who wrote it: `ai` or `curator`.',
            required: ['description', 'style', 'source'],
            properties: { description: { type: 'string' }, style: NULL_STRING, source: { type: 'string', enum: ['ai', 'curator'] } },
          },
          values: {
            type: 'array',
            description: 'Published public values, such as the alcohol level: a value for the wine and per-vintage overrides.',
            items: {
              type: 'object',
              required: ['key', 'value', 'wineValue', 'overrides'],
              properties: {
                key: { type: 'object', description: 'What the value is: its name, type and unit.' },
                value: {}, wineValue: {},
                overrides: { type: 'array', items: { type: 'object' } },
              },
            },
          },
        },
      },
    ],
  },
  KeyInfo: {
    type: 'object',
    required: ['key', 'licence', 'terms', 'quotas', 'burstPerMinute', 'usage', 'protocol'],
    properties: {
      key: {
        type: 'object',
        required: ['id', 'name', 'prefix', 'kind', 'appUrl', 'createdAt'],
        properties: {
          id: OBJECT_ID, name: { type: 'string' }, prefix: { type: 'string' },
          kind: { type: 'string', enum: ['app', 'install'] }, appUrl: NULL_STRING, instanceHost: NULL_STRING, createdAt: DATE_TIME,
        },
      },
      licence: ref('Licence'),
      terms: { type: 'object', required: ['version', 'current'], properties: { version: NULL_STRING, current: { type: 'string' } }, description: 'The Registry Data Terms version the key was issued under, and the current one.' },
      quotas: ref('Quotas'),
      burstPerMinute: { type: 'integer' },
      usage: {
        type: 'object',
        required: ['day', 'used', 'caps', 'resetAt'],
        properties: { day: { type: 'string' }, used: ref('Quotas'), caps: ref('Quotas'), resetAt: DATE_TIME },
        description: 'Today\'s use and caps (UTC day), for the account that owns the key.',
      },
      protocol: { type: 'string', const: 'v2' },
    },
  },
  Quotas: {
    type: 'object',
    required: ['searches', 'fetches', 'changeChecks', 'contributions'],
    properties: { searches: { type: 'integer' }, fetches: { type: 'integer' }, changeChecks: { type: 'integer' }, contributions: { type: 'integer' } },
  },
};

// ── Paths ──────────────────────────────────────────────────────────────────
const P = '/api/registry/v1';
const paths = {
  [`${P}/me`]: {
    get: {
      operationId: 'getRegistryKey',
      tags: ['Your key'],
      summary: 'The key, its limits and today\'s use',
      description: 'Free: costs no quota. Use it to check the key and how much of today is left.',
      responses: {
        200: ok('The key.', ref('KeyInfo')),
        ...errors(401, 429, 503),
      },
    },
  },
  [`${P}/search`]: {
    get: {
      operationId: 'searchRegistry',
      tags: ['Wines'],
      summary: 'Find wines by name',
      description: 'Up to 10 wines for what your user typed, best match first. Costs one `searches` unit. Search as they type a wine, not to list the registry.',
      parameters: [
        { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 120 }, description: 'Words of the wine\'s name, producer or appellation.' },
        IMAGE_PARAM,
      ],
      responses: {
        200: ok('The matches.', {
          type: 'object',
          required: ['query', 'count', 'wines', 'licence'],
          properties: { query: { type: 'string' }, count: { type: 'integer' }, wines: { type: 'array', items: ref('WineIdentity') }, licence: ref('Licence') },
        }, { query: 'exemple', count: 1, wines: [IDENTITY_EXAMPLE], licence: LICENCE_EXAMPLE }),
        ...errors(400, 401, 429, 503),
      },
    },
  },
  [`${P}/wines/{wineId}`]: {
    get: {
      operationId: 'getRegistryWine',
      tags: ['Wines'],
      summary: 'One wine',
      description: 'The wine your user picked, with its description and public values. Costs one `fetches` unit. Store it and refresh it with the change check; fetching wines you were not asked for is copying.',
      parameters: [{ name: 'wineId', in: 'path', required: true, schema: OBJECT_ID }, IMAGE_PARAM],
      responses: {
        200: ok('The wine.', { type: 'object', required: ['wine', 'licence'], properties: { wine: ref('Wine'), licence: ref('Licence') } }),
        ...errors(400, 401, 404, 429, 503),
      },
    },
  },
  [`${P}/wines/changes`]: {
    post: {
      operationId: 'checkRegistryChanges',
      tags: ['Wines'],
      summary: 'Which of your wines changed',
      description: 'Send the ids of the wines you store and the time of your last check; the answer lists those changed since and those removed from the registry. Never a feed of the whole registry. Costs one `changeChecks` unit (one a day by default), so check daily or weekly and fetch only what changed.',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          required: ['ids'],
          properties: { ids: { type: 'array', minItems: 1, maxItems: 5000, items: OBJECT_ID }, since: DATE_TIME },
        }, { ids: [WINE_ID], since: '2026-12-01T00:00:00.000Z' }),
      },
      responses: {
        200: ok('What changed.', {
          type: 'object',
          required: ['since', 'checkedAt', 'checked', 'changed', 'removed'],
          properties: {
            since: DATE_TIME, checkedAt: { ...DATE_TIME, description: 'Send this as `since` next time.' }, checked: { type: 'integer' },
            changed: { type: 'array', items: { type: 'object', required: ['id', 'updatedAt'], properties: { id: OBJECT_ID, updatedAt: DATE_TIME } } },
            removed: { type: 'array', items: OBJECT_ID, description: 'Wines no longer in the registry (merged or withdrawn). Keep your copy or drop it.' },
          },
        }),
        ...errors(400, 401, 429, 503),
      },
    },
  },
  [`${P}/requests`]: {
    post: {
      operationId: 'requestRegistryWine',
      tags: ['Giving back'],
      summary: 'Ask for a wine the registry lacks',
      description: 'A wine your user has and the registry does not. It goes to the same queue as members\' requests and is checked before it is published; follow it with `GET /requests`. Costs one `contributions` unit. A photo of the label helps most: send it inline, and it is re-encoded on arrival, so no camera data (location included) is kept.',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          required: ['wineName', 'sourceUrl'],
          properties: {
            wineName: { type: 'string', maxLength: 300, description: 'Producer, name and vintage as the label shows them.' },
            sourceUrl: { type: 'string', format: 'uri', description: 'A page about the wine: the producer\'s, a shop\'s.' },
            sourceUrls: { type: 'array', maxItems: 3, items: { type: 'string', format: 'uri' }, description: 'Up to three links, `sourceUrl` first.' },
            image: { type: 'string', description: 'The front label: an https link, or an inline `data:image/…;base64,…` up to 500,000 characters.' },
            backImage: { type: 'string', description: 'The back label, the same way.' },
          },
        }, { wineName: 'Château Exemple 2019', sourceUrl: 'https://www.example.com/chateau-exemple' }),
      },
      responses: {
        201: ok('Filed.', {
          type: 'object', required: ['request'],
          properties: { request: { type: 'object', required: ['id', 'status', 'wineName'], properties: { id: OBJECT_ID, status: { type: 'string' }, wineName: { type: 'string' } } } },
        }),
        ...errors(400, 401, 429, 503),
      },
    },
    get: {
      operationId: 'followRegistryRequests',
      tags: ['Giving back'],
      summary: 'What became of your requests',
      description: 'Your own requests only; any other id is simply absent. A resolved request carries the wine it became.',
      parameters: [{ name: 'ids', in: 'query', required: true, schema: { type: 'string' }, description: 'Up to 50 request ids, comma-separated.' }, IMAGE_PARAM],
      responses: {
        200: ok('Your requests.', {
          type: 'object',
          required: ['requests', 'licence'],
          properties: {
            requests: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'status', 'resolvedAt', 'notes', 'wine'],
                properties: {
                  id: OBJECT_ID, status: { type: 'string', enum: ['pending', 'resolved', 'rejected', 'withdrawn'] }, resolvedAt: NULL_DATE_TIME,
                  notes: { ...NULL_STRING, description: 'The reviewer\'s note: the reason, for a decline.' },
                  wine: { oneOf: [ref('WineIdentity'), { type: 'null' }] },
                },
              },
            },
            licence: ref('Licence'),
          },
        }),
        ...errors(400, 401, 429, 503),
      },
    },
  },
  [`${P}/corrections`]: {
    post: {
      operationId: 'correctRegistryWine',
      tags: ['Giving back'],
      summary: 'Report a wrong field',
      description: 'A correction to a wine\'s identity, type, colour or grapes, with the reason and a link that shows it. Reviewed before it applies. One pending correction per wine across everyone: filing again on your own pending one amends it (200). Costs one `contributions` unit.',
      requestBody: {
        required: true,
        content: json({
          type: 'object',
          required: ['wineId', 'fields', 'reason'],
          properties: {
            wineId: OBJECT_ID,
            fields: { type: 'object', description: 'The corrected values by field: `name`, `producer`, `appellation`, `type`, `colour`, `grapes` (the complete list) and others.' },
            reason: { type: 'string', minLength: 10, description: 'What is wrong and how you know.' },
            evidenceUrl: { type: 'string', format: 'uri' },
          },
        }, { wineId: WINE_ID, fields: { appellation: 'Pauillac' }, reason: 'The producer\'s page names Pauillac, not Médoc.', evidenceUrl: 'https://www.example.com/chateau-exemple' }),
      },
      responses: {
        201: ok('Filed.', { type: 'object', required: ['proposal'], properties: { proposal: ref('Proposal') } }),
        200: ok('Your own pending correction, amended.', { type: 'object', required: ['proposal'], properties: { proposal: ref('Proposal') } }),
        ...errors(400, 401, 403, 404, 409, 429, 503),
      },
    },
  },
  '/api/registry/openapi.json': {
    get: {
      operationId: 'getRegistryDocument',
      tags: ['Your key'],
      summary: 'This document',
      description: 'The OpenAPI 3.1 description of the Registry API. No key needed.',
      security: [],
      responses: {
        200: {
          description: 'The OpenAPI document.',
          content: {
            'application/json': {
              schema: { type: 'object', required: ['openapi', 'info', 'paths'], properties: { openapi: { type: 'string', const: '3.1.0' }, info: { type: 'object' }, paths: { type: 'object' } } },
            },
          },
        },
      },
    },
  },
};

schemas.Proposal = {
  type: 'object',
  required: ['id', 'status', 'applied', 'amended'],
  properties: { id: OBJECT_ID, status: { type: 'string' }, applied: { type: 'boolean' }, amended: { type: 'boolean' } },
};

const GUIDE = [
  'The shared wine registry behind [Cellarion](https://cellarion.app), for your app: who made a wine, where and from what, a short description and public values such as the alcohol level, with a link to each wine\'s page. Look up the wines your users add, store them, and show them.',
  '',
  '## The licence',
  '',
  'This data is open data under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/) (ODbL), its contents under the Database Contents License 1.0. Where you use it publicly, show **Wine data from the Cellarion registry (cellarion.app), ODbL**, and link a wine you show on its own to its `url`. If you publicly use an adapted version of the data, or a database built from it, share that database under the ODbL too. Every reply carries a `licence` block that says the same. The [Registry Data Terms](/terms) are the full text.',
  '',
  '## Photos',
  '',
  'Add `include=image` to a read and each wine carries `image`: the address of a member\'s photo of its label, or `null` when there is none to share. Photos are not open data, but you may show one next to its wine, loaded from that address or kept for that purpose, credited **Photo: Cellarion registry**. Do not collect the photos into a set of your own or show them apart from their wine. A photo shows the producer\'s label, whose design and marks belong to the producer.',
  '',
  '## What is not here',
  '',
  'Drink windows, the structured tasting profile and community ratings stay in Cellarion.',
  '',
  '## Your key',
  '',
  'Sign in on cellarion.app, open **Settings**, and create a key under **Build an app on the registry**: give your app\'s name and website and accept the Registry Data Terms. The key (`cbr_…`) is shown once. Send it as `Authorization: Bearer cbr_…`, from your server, never from a browser or an app a user can unpack. An account has up to two app keys.',
  '',
  '## Limits',
  '',
  'By default, per account and UTC day: 600 searches, 300 wine reads, 1 change check and 50 contributions; and 60 requests a minute per key. `GET /me` shows today\'s use. Past a limit the answer is 429 with `code` `quota`, `burst` or `rate_limited`.',
  '',
  '## Using it well',
  '',
  '- Search as your user types a wine and cache the answer briefly. Read the wine they pick, store it, and check your stored wines for changes once a day or once a week.',
  '- One call for one thing a user does. Do not walk through ids or page through the registry: a key used to copy is revoked.',
  '- Give back: ask for the wines the registry lacks, and report what is wrong. Both are checked before they are published.',
  '- Fields are only ever added. Ignore fields you do not know.',
].join('\n');

const TAGS = [
  { name: 'Wines', description: 'Find, read and refresh wines.' },
  { name: 'Giving back', description: 'Wines the registry lacks, and fixes.' },
  { name: 'Your key', description: 'The key, its limits, and this document.' },
];

/**
 * The Registry API document for one server: `version` is the server's own,
 * `serverUrl` its public address. Read by routes/openapi.js and
 * openapi/registryContract.test.js.
 */
function buildRegistryDocument({ version = '0.0.0', serverUrl = 'https://cellarion.app' } = {}) {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Cellarion Registry API',
      version,
      summary: 'Wine identities from the shared Cellarion registry, for your app.',
      description: GUIDE,
      license: { name: 'ODbL-1.0 (data)', url: 'https://opendatacommons.org/licenses/odbl/1-0/' },
    },
    servers: [{ url: serverUrl }],
    security: [{ appKey: [] }],
    tags: TAGS,
    paths,
    components: {
      securitySchemes: {
        appKey: {
          type: 'http', scheme: 'bearer', bearerFormat: 'cbr_…',
          description: 'An app key from Settings → Build an app on the registry. A missing, unknown or revoked key answers 401.',
        },
      },
      responses: {
        BadRequest: { description: 'The request is malformed, e.g. an invalid id, a query out of range, or a photo that cannot be read.', content: json(ref('Error'), { error: 'Invalid wine id', code: 'invalid' }) },
        Unauthorized: { description: 'No key, or the key is unknown or revoked.', content: json(ref('Error'), { error: 'A Registry Bridge key is required', code: 'no_key' }) },
        Forbidden: { description: 'The account may not contribute (`code: banned`).', content: json(ref('Error'), { error: 'Contributions are switched off for this account', code: 'banned' }) },
        NotFound: { description: 'No such wine.', content: json(ref('Error'), { error: 'Wine not found', code: 'not_found' }) },
        Conflict: { description: 'Someone else\'s correction to this wine is already waiting (`code: conflict`).', content: json(ref('Error'), { error: 'A correction to this wine is already waiting', code: 'conflict' }) },
        TooManyRequests: { description: 'A daily quota (`quota`), the per-minute burst (`burst`) or the per-address limit (`rate_limited`) is spent. A quota answer also names the `kind`, its `cap` and when it resets (`resetAt`).', content: json(ref('Error'), { error: 'Daily bridge quota for searches reached (600 per day). Resets at 2026-12-04T00:00:00.000Z.', code: 'quota' }) },
        Closed: { description: 'The Registry API is closed on this server right now (`code: closed`).', content: json(ref('Error'), { error: 'The Registry Bridge is closed on this instance right now.', code: 'closed' }) },
      },
      schemas,
    },
  };
}

module.exports = { buildRegistryDocument };
