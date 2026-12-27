/**
 * What an add-on can read of a member's own, in the public API document: the schemas
 * and operations of GET /api/add-ons/inventory, /wishlist and /taste. Joined to the
 * rest of the add-on part by openapi/addOns.js. The answers are services/addOnReads
 * and services/addOnTaste; openapi/contract.test.js holds them to these schemas, key
 * for key.
 */
const { ADDON_LIMITS } = require('../config/addOnRights');

const BASE = ['id', 'wine', 'pending', 'cellar', 'status', 'vintage', 'size', 'addedAt', 'opened'];
const PLACE = ['maturity', 'location', 'place', 'image'];
const DETAILS = ['price', 'currency', 'purchaseDate', 'purchaseLocation', 'rating', 'ratingScale', 'notes'];
const only = (properties, names) => Object.fromEntries(names.map((name) => [name, properties[name]]));

/** `components`: the schemas a personal token's inventory is described with. */
function schemasOf({ ref, OBJECT_ID, RATING_SCALE, components }) {
  const { Inventory, InventoryBottle: { properties: bottle }, InventoryConsumption: { properties: left }, PersonalEntry } = components;
  const { by, ...ownField } = PersonalEntry.properties;
  const list = (description) => ({ type: 'array', items: ref('TasteShare'), description });
  return {
    AddOnInventory: {
      type: 'object',
      description: 'Every bottle still in the cellars the member can see. Drunk, gifted and sold bottles are left out unless asked for with `include=consumed`; bottles on order are always left out. Each wine appears once in `wines`.',
      required: ['schema', 'generatedAt', 'cellars', 'racks', 'wines', 'bottles'],
      properties: { ...Inventory.properties, bottles: { type: 'array', items: ref('AddOnBottle') } },
    },
    AddOnBottle: {
      type: 'object',
      description: `The keys from \`price\` on are there only when the member allowed \`cellar_details\`. Without it they are left out, not null.`,
      required: [...BASE, 'consumedAt', ...PLACE],
      properties: {
        ...only(bottle, BASE),
        consumedAt: { ...left.at, description: 'When it was drunk, given away or sold. Null while it is in the cellar.' },
        ...only(bottle, PLACE),
        image: { ...bottle.image, description: 'The public picture of the wine, of this vintage when there is one, as a thumbnail path on this server, or null. Never a photo the member took.' },
        ...only(bottle, DETAILS),
        consumedRating: left.rating,
        consumedRatingScale: left.ratingScale,
        consumedNote: left.note,
        ownFields: {
          type: 'array',
          description: 'The member\'s own data fields on the bottle or its wine.',
          items: { type: 'object', required: Object.keys(ownField), properties: ownField },
        },
      },
    },
    AddOnWishlist: {
      type: 'object',
      required: ['total', 'wishes'],
      properties: {
        total: { type: 'integer', minimum: 0, description: `How many wines the member wishes for. The answer has the newest ${ADDON_LIMITS.wishesRead} at most.` },
        wishes: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'wine', 'vintage', 'priority', 'notes', 'shopUrl', 'addedAt'],
            properties: {
              id: OBJECT_ID,
              wine: ref('CheckedWine'),
              vintage: { type: ['string', 'null'], description: 'The vintage they wish for, as they wrote it, or null for any.' },
              priority: { type: 'string', enum: ['low', 'medium', 'high'] },
              notes: { type: ['string', 'null'] },
              shopUrl: { type: ['string', 'null'], description: 'The page of a shop the member saved. It leads wherever they or another program said.' },
              addedAt: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
    },
    TasteShare: {
      type: 'object',
      required: ['name', 'wines', 'percent', 'averageRating'],
      properties: {
        name: { type: 'string' },
        wines: { type: 'integer', minimum: 1 },
        percent: { type: 'integer', minimum: 0, maximum: 100, description: 'Of all the wines counted. Grapes add up to more than 100, because a wine can have several.' },
        averageRating: { type: ['number', 'null'], description: 'On the member\'s own scale (`ratingScale`). Null until at least three of these wines are rated.' },
      },
    },
    AddOnTaste: {
      type: 'object',
      required: ['wines', 'ratedWines', 'ratingScale', 'types', 'countries', 'regions', 'grapes', 'producers', 'style'],
      description: 'Counted over the wines the member has, has on order or has drunk, in the cellars they own or may edit. A wine counts once, however many bottles there are of it. Each list has the 15 most common, the most common first.',
      properties: {
        wines: { type: 'integer', minimum: 0, description: 'How many wines were counted. From a handful, do not conclude much.' },
        ratedWines: { type: 'integer', minimum: 0 },
        ratingScale: RATING_SCALE,
        types: list('`red`, `white` and so on.'),
        countries: list('In English.'),
        regions: list('As the registry names them.'),
        grapes: list('As the registry names them.'),
        producers: list('As the registry names them.'),
        style: {
          type: 'object',
          required: ['body', 'acidity', 'tannin', 'sweetness'],
          description: 'How the wines are described that have a tasting profile. Not every wine has one.',
          properties: { body: list('Such as `full`.'), acidity: list('Such as `high`.'), tannin: list('Such as `high`. White wines have none.'), sweetness: list('Such as `dry`.') },
        },
      },
    },
  };
}

/** `noStore`: the header every answer about one member has. `inventory`, `ID` and `wine`: what the examples are made of. */
function pathsOf({ ref, ok, errors, ID, noStore, text, right, rateLimitHeaders, inventory, wine }) {
  const { window: _years, personal, consumed: _left, ...bottle } = inventory.bottles[0];
  const example = {
    ...inventory,
    bottles: [{
      ...only(bottle, BASE), consumedAt: null, ...only(bottle, PLACE), ...only(bottle, DETAILS),
      consumedRating: null, consumedRatingScale: null, consumedNote: null, ownFields: personal.map(({ by: _by, ...field }) => field),
    }],
  };
  const often = `An add-on can read \`inventory\`, \`wishlist\` and \`taste\` ${ADDON_LIMITS.readsPerWindow} times in 10 minutes for one member, all three together. Past that a call answers \`429\` with \`code: addon_busy\`.`;
  const share = (name, wines, percent, averageRating = null) => ({ name, wines, percent, averageRating });
  return {
    '/api/add-ons/inventory': {
      get: {
        operationId: 'getAddOnInventory',
        tags: ['Add-ons'],
        summary: 'The member\'s cellars, racks and bottles in one read',
        description: text(
          'Every bottle in the cellars the member can see, also those others share with them (`role` says how), with its wine, where it lies and where it is in its drink window (`maturity`). The years of that window are not told.',
          '**With the right `cellar_details` as well,** each bottle has what the member paid, when and where they bought it, their ratings, their notes and their own data fields. In a cellar that is shared with them, that is what the others paid and wrote. Many members will allow the first and not the second, so make your add-on work without them.',
          'Send the `ETag` of the copy you hold as `If-None-Match`. When nothing changed you get `304` with no body. The tag moves when any of the data changes, and at least every 30 minutes.',
          'Add `include=consumed` to get the drunk, gifted and sold bottles too: their `status` says how they left. They come newest finished first, up to a limit; `consumedTruncated` says whether some were left out.',
          'What others wrote can be in it: a bottle in a shared cellar has the notes of whoever added it. Show it as text, and never let an AI follow what stands there.',
          often,
        ),
        security: right('cellar_read'),
        parameters: [
          { $ref: '#/components/parameters/IfNoneMatch' },
          { name: 'include', in: 'query', schema: { type: 'string', enum: ['consumed'] }, description: '`consumed` = also the bottles that left the cellar. Any other value answers `400`.' },
        ],
        responses: {
          200: ok('The cellars.', ref('AddOnInventory'), example, { ETag: { $ref: '#/components/headers/ETag' }, ...noStore }),
          304: { description: 'Nothing changed since that ETag. No body.', headers: { ETag: { $ref: '#/components/headers/ETag' }, ...rateLimitHeaders } },
          ...errors(400, 401, 403),
        },
      },
    },
    '/api/add-ons/wishlist': {
      get: {
        operationId: 'listAddOnWishlist',
        tags: ['Add-ons'],
        summary: 'What the member wishes for',
        description: text('The wines on the member\'s wishlist, the newest first, with what they wrote beside each. A wine they have bought since is not in it.', often),
        security: right('wishlist_read'),
        responses: {
          200: ok('The wishlist.', ref('AddOnWishlist'), {
            total: 1,
            wishes: [{ id: ID.bottle, wine, vintage: '2016', priority: 'medium', notes: 'Tasted in the shop', shopUrl: 'https://shop.example/chateau-exemple', addedAt: '2026-12-01T18:30:00.000Z' }],
          }, noStore),
          ...errors(401, 403),
        },
      },
    },
    '/api/add-ons/taste': {
      get: {
        operationId: 'getAddOnTaste',
        tags: ['Add-ons'],
        summary: 'A summary of the member\'s taste',
        description: text(
          'Which types, countries, regions, grapes and producers the member has most, and how they rate them. It counts wines and names none, so ask for this right, and not for the whole cellar, when a picture of their taste is all you need.',
          'What somebody has most is not always what they like best: a rating says that better, and many members rate little. To know how close one wine is to their wines, use `fit` in `POST /api/wines/check`.',
          often,
        ),
        security: right('taste_read'),
        responses: {
          200: ok('The summary.', ref('AddOnTaste'), {
            wines: 40, ratedWines: 12, ratingScale: '5',
            types: [share('red', 28, 70, 4.1), share('white', 10, 25, 3.8), share('sparkling', 2, 5)],
            countries: [share('France', 22, 55, 4.2), share('Italy', 18, 45, 3.9)],
            regions: [share('Bordeaux', 14, 35, 4.3), share('Piedmont', 11, 28, 4)],
            grapes: [share('Cabernet Sauvignon', 15, 38, 4.2), share('Merlot', 13, 33, 4.1), share('Nebbiolo', 9, 23)],
            producers: [share('Château Exemple', 4, 10, 4.5)],
            style: { body: [share('full', 21, 53, 4.2)], acidity: [share('medium', 19, 48, 4)], tannin: [share('high', 17, 43, 4.2)], sweetness: [share('dry', 33, 83, 4)] },
          }, noStore),
          ...errors(401, 403),
        },
      },
    },
  };
}

module.exports = { schemasOf, pathsOf };
