/**
 * Add-ons in the public API document (openapi/document.js): the operations an
 * add-on calls with its own key (routes/addOns.js, POST /api/wishlist, POST
 * /api/wines/check and /check-list, and POST /api/wines/tell), its security scheme, and what an
 * add-on has to know about the operations it shares with a personal token.
 *
 * The document is built without any of it, and passed through withAddOns while
 * the feature is open. So a server whose add-ons are off describes none, by
 * construction. What a personal token is told is only ever added to here, never
 * reworded (openapi/document.test.js holds both).
 *
 * The answers themselves are services/addOnMember, services/apiBottleAdd,
 * services/apiWishlistAdd, services/wineCheck and services/apiWineTell;
 * openapi/contract.test.js holds them to these schemas, key for key.
 */
const { ADDON_BASE_SCOPE, REGISTRABLE_SCOPES, ADDON_LIMITS } = require('../config/addOnRights');
const { LIMITS } = require('../utils/labelRanking');
const { SHOP_URL_MAX_LENGTH } = require('../utils/shopUrl');
const reads = require('./addOnReads');

// What each right is for. The rights are the scopes of the sign-in flow.
const RIGHTS = Object.freeze({
  identity: 'Who the add-on acts for: user name, language, currency and rating scale. Every add-on has it.',
  wishlist_add: 'Put a wine on the member\'s wishlist.',
  bottles_add: 'Add a bottle to a cellar the member owns or may edit, and read the names of those cellars.',
  wine_match: 'Ask about wines you name, one or a list of them: how many bottles of each the member has, how it is rated, how well it fits their taste, and whether it is on their wishlist.',
  wine_similar: 'With `wine_match`: also up to three wines in the member\'s cellars that are most like the asked one.',
  wine_tell: 'Tell Cellarion about a wine it does not know, with a photo of the label if the member adds one.',
  taste_read: 'Read a summary of the member\'s taste. It counts wines and names none.',
  wishlist_read: 'Read the member\'s wishlist, with their notes and shop links.',
  cellar_read: 'Read the member\'s cellars, racks and bottles, also the drunk ones, without prices, ratings, notes or photos of their own.',
  cellar_details: 'With `cellar_read`: also the prices, when and where a bottle was bought, the ratings, the notes and the member\'s own data fields.',
  bottles_drink: 'Mark a bottle that is in the cellar as drunk, with the rating and the note the member gives it.',
  bottles_change: 'Change what stands on a bottle, and move it to another place, rack or cellar. Not delete it.',
});

const EXPERIMENTAL = '**Experimental:** add-ons are in early access, so this operation may change without the six months\' notice (see *Experimental operations*).';

/** The same object with more said about it. */
const saying = (object, text) => ({ ...object, description: `${object.description}${text}` });

/** The schemas of the add-on operations. `candidate` is one item of WineCandidates. */
function schemasOf({ ref, OBJECT_ID, RATING_SCALE, candidate }) {
  const VINTAGE = { type: 'string', examples: ['2015', 'NV', 'Unknown'], description: 'A year, `NV` for a wine without one, or `Unknown`.' };
  const COUNT = { type: 'integer', minimum: 0 };
  const orNull = (name) => [{ type: 'null' }, ref(name)];
  const identity = candidate.properties.wine;

  return {
    AddOnMember: {
      type: 'object',
      required: ['id', 'sub', 'clientId', 'username', 'language', 'currency', 'ratingScale', 'rights'],
      properties: {
        id: {
          type: 'string',
          maxLength: 64,
          description: 'The member, as your add-on knows them. It stays the same for this member, also when they connect again or on another device. It is not their account id, and another add-on gets another one. Store it as text and do not count on its length.',
        },
        sub: { type: 'string', maxLength: 64, description: 'The same as `id`, under the name a sign-in library looks for (OpenID Connect).' },
        clientId: { type: 'string', description: 'The add-on this key was given to. When your app sends its key to a server of yours, look there whether this is your own client id.' },
        username: { type: 'string' },
        language: { type: 'string', examples: ['sv'], description: 'The language they use Cellarion in.' },
        currency: { type: 'string', examples: ['SEK'], description: 'The currency they use for prices.' },
        ratingScale: RATING_SCALE,
        rights: {
          type: 'array',
          items: { type: 'string', enum: [ADDON_BASE_SCOPE, ...REGISTRABLE_SCOPES] },
          description: 'What you may do for this member now. Values may be added: ignore one you do not know.',
        },
      },
    },
    AddOnCellars: {
      type: 'object',
      required: ['cellars'],
      properties: {
        cellars: {
          type: 'array',
          items: {
            type: 'object',
            required: ['_id', 'name', 'userRole'],
            properties: {
              _id: OBJECT_ID,
              name: { type: 'string' },
              userRole: { type: 'string', enum: ['owner', 'editor'], description: '`owner`: it is the member\'s own. `editor`: somebody shared it with them, and they may change what is in it.' },
            },
          },
        },
      },
    },

    AddWishRequest: {
      type: 'object',
      description: 'Name the wine with `wineDefinition` or describe it with `newWine`, never both. A field not listed here is ignored.',
      properties: {
        wineDefinition: { ...OBJECT_ID, description: 'A wine you have the id of from an earlier answer, such as a wine check or a candidate.' },
        newWine: ref('NewWine'),
        vintage: { type: 'string', examples: ['2016', 'NV'], description: 'A year, `NV` for a wine without one, or `Unknown`. Any vintage when left out.' },
        notes: { type: 'string', maxLength: 2000 },
        priority: { type: 'string', enum: ['low', 'medium', 'high'], default: 'medium' },
        shopUrl: {
          type: 'string',
          maxLength: SHOP_URL_MAX_LENGTH,
          description: 'A link to the wine in a shop, `http` or `https`. One that Cellarion cannot use answers `400` with `code: wishlist_shop_url_invalid`.',
        },
      },
    },
    AddWishResponse: {
      type: 'object',
      required: ['onWishlist', 'vintage', 'wine'],
      properties: {
        onWishlist: { type: 'boolean', const: true, description: 'The wine is on the wishlist now. Whether it was there before is not said here. A wine check tells it (`wished`), for an add-on with the right `wine_match`.' },
        vintage: { type: ['string', 'null'], description: 'The vintage of the wish, or null for any vintage.' },
        wine: ref('AddedWine'),
      },
    },

    WineCheckRequest: {
      type: 'object',
      description: 'Say which wine you mean in one of three ways: its id (`wineDefinition`), a description (`newWine`), or what your app read off its label (`label`). Send exactly one of them. A field not listed here is ignored.',
      properties: {
        wineDefinition: { ...OBJECT_ID, description: 'A wine you have the id of from an earlier answer, such as a candidate the member chose.' },
        newWine: ref('NewWine'),
        label: {
          type: 'object',
          description: 'What your app read off a label, when it cannot tell which line is the name and which the producer. Send `lines`, `barcode` or both. The text is used for this search and is not kept.',
          properties: {
            lines: {
              type: 'array',
              items: { type: 'string' },
              description: `The lines of text as they were read, capitals included, in any order. Send the front alone first. Only when that answer names no \`wine\`, send the front and the back together: with all that a back label tells, the answer is hardly ever sure. Lines of several photos of the same side can always go together, which helps when letters are hard to read. Cellarion reads up to ${LIMITS.lines} lines, ${LIMITS.lineChars} characters of each and ${LIMITS.words} words in all, the lines with the fewest words first, and ignores the rest.`,
            },
            barcode: {
              type: 'string',
              examples: ['3012345678902'],
              description: 'The digits of the barcode: EAN-13, EAN-8 or UPC-A. One with a digit wrong, or that belongs to no wine in the registry, is ignored.',
            },
          },
        },
      },
    },
    WineCheck: {
      type: 'object',
      required: ['wine', 'candidates', 'owned', 'rated', 'wished', 'fit'],
      description: 'Every answer has these keys, and new ones may be added. Read each key by itself, and do not conclude from one what another holds: use `wine` when it is there, show `candidates` when there are any, and take a null as "not known".',
      properties: {
        wine: { oneOf: orNull('CheckedWine'), description: 'The wine in the registry. Null when it is not clear which one you mean, or when the registry does not have it.' },
        candidates: { type: 'array', items: candidate, description: 'Wines of the registry that come close, the best first. Empty when there are none. After a `label` there are up to five, and they can stand beside a `wine`: they are then the others it could have been. When little but the producer could be read, they can be other wines of that producer, or of one with a similar name. There `score` says how much of the wine\'s name, producer and appellation was on the label. A better match can have a lower one, and a wrong wine can have 1, such as the plain wine when the label is that of its Riserva. So keep the order.' },
        owned: { oneOf: orNull('OwnedBottles'), description: 'The member\'s bottles of the wine. Null when the answer names no `wine`: they were not looked for, because they may be there under another spelling.' },
        rated: { oneOf: orNull('BottleRatings'), description: 'How the member\'s bottles of the wine are rated. Null when the answer names no `wine`.' },
        wished: { oneOf: orNull('WishedWine'), description: 'Whether the wine is on the member\'s wishlist. Null when the answer names no `wine`: it was not looked for.' },
        fit: { oneOf: orNull('WineFit'), description: 'How close the wine is to the wines the member chooses. Null when nothing was compared, such as while the member has to choose between `candidates`, or when the registry does not have the wine of a `label`.' },
        similar: {
          type: ['array', 'null'],
          maxItems: 3,
          items: ref('SimilarWine'),
          description: 'Only with the right `wine_similar`; without it this key is left out. Wines in the member\'s cellars now that are much like the asked one, the nearest first. Empty when none of them is. Null when it cannot be told: the member has to choose between `candidates`, a described wine has no `type`, or the registry does not have the wine of a `label`.',
        },
        read: {
          type: 'object',
          required: ['by', 'vintage'],
          description: 'Only after a `label`: what was read from it.',
          properties: {
            by: { type: 'string', enum: ['barcode', 'text'], description: '`barcode` when the barcode gave the `wine`, and `text` in every other case. Values may be added.' },
            vintage: { type: ['string', 'null'], examples: ['2016'], description: 'A guess at the vintage: the year in the text, unless its line speaks of something else, such as "since 1952" or "bottled in 2019". Null when there is none, or more than one. Let the member confirm it. `owned` and `rated` have every vintage, whatever is read here.' },
          },
        },
      },
    },
    WineListCheckRequest: {
      type: 'object',
      required: ['wines'],
      properties: {
        wines: {
          type: 'array',
          minItems: 1,
          maxItems: ADDON_LIMITS.winesPerList,
          items: {
            type: 'object',
            properties: {
              wineDefinition: { ...OBJECT_ID, description: 'A wine you have the id of from an earlier answer.' },
              newWine: ref('NewWine'),
            },
          },
          description: 'The wines. Send exactly one of `wineDefinition` and `newWine` for each. A list takes no `label`.',
        },
      },
    },
    WineListCheck: {
      type: 'object',
      required: ['results'],
      properties: {
        results: {
          type: 'array',
          description: 'One for each wine you sent, in the same order: an answer, or an `error` when that wine cannot be asked about, such as one without a name. The others are answered all the same.',
          items: { oneOf: [ref('WineCheck'), ref('Error')] },
        },
      },
    },
    ChangeBottleRequest: {
      type: 'object',
      description: 'At least one field. `null` empties one.',
      properties: {
        vintage: { ...VINTAGE },
        bottleSize: { type: 'string', examples: ['750ml', '1.5L', 'magnum'] },
        price: { type: ['number', 'null'], minimum: 0 },
        currency: { type: 'string', examples: ['EUR', 'SEK'] },
        rating: { type: ['number', 'null'], description: 'On `ratingScale`. Send the two together.' },
        ratingScale: RATING_SCALE,
        notes: { type: ['string', 'null'], maxLength: 5000 },
        location: { type: ['string', 'null'], maxLength: 500, description: 'A place in words, for a bottle that lies in no rack.' },
        purchaseDate: { type: ['string', 'null'], examples: ['2026-12-01'] },
        purchaseLocation: { type: ['string', 'null'], maxLength: 500 },
        purchaseUrl: { type: ['string', 'null'], maxLength: SHOP_URL_MAX_LENGTH },
      },
    },
    AddOnBottleIdentity: {
      type: 'object',
      required: ['_id', 'cellar', 'wineDefinition', 'vintage', 'bottleSize', 'status'],
      properties: {
        _id: OBJECT_ID,
        cellar: OBJECT_ID,
        wineDefinition: { ...OBJECT_ID, type: ['string', 'null'] },
        vintage: { type: ['string', 'null'] },
        bottleSize: { type: ['string', 'null'] },
        status: { type: 'string', const: 'active' },
      },
    },
    ChangeBottleResponse: {
      type: 'object',
      required: ['bottle', 'changed'],
      properties: { bottle: ref('AddOnBottleIdentity'), changed: { type: 'array', items: { type: 'string' }, description: 'The fields that were written: those you sent.' } },
    },
    PlaceBottleRequest: {
      type: 'object',
      properties: {
        cellar: { ...OBJECT_ID, description: 'Another cellar of the same owner.' },
        rack: { ...OBJECT_ID, type: ['string', 'null'], description: 'A rack, together with `position`. `null` takes the bottle out of its rack.' },
        position: { type: 'integer', minimum: 1, description: 'The number of the place in the rack.' },
      },
    },
    PlaceBottleResponse: {
      type: 'object',
      required: ['bottle', 'location'],
      properties: {
        bottle: ref('AddOnBottleIdentity'),
        location: { oneOf: [{ type: 'null' }, { type: 'object', required: ['rack', 'position'], properties: { rack: OBJECT_ID, position: { type: 'integer', minimum: 1 } } }], description: 'Null when it lies in no rack.' },
      },
    },
    DrinkRequest: {
      type: 'object',
      description: 'A field not listed here is ignored.',
      properties: {
        rating: { type: 'number', description: 'What the member gave it, on `ratingScale`.' },
        ratingScale: { ...RATING_SCALE, description: 'The scale of `rating`: `5` when it is left out. The member\'s own is in `GET /api/add-ons/me`.' },
        note: { type: 'string', maxLength: 1000 },
        drunkAt: { type: 'string', examples: ['2026-12-24'], description: 'The day it was drunk, when that is not today. Not in the future.' },
      },
    },
    DrinkResponse: {
      type: 'object',
      required: ['bottle'],
      properties: {
        bottle: {
          type: 'object',
          required: ['_id', 'cellar', 'wineDefinition', 'vintage', 'status', 'consumedAt'],
          properties: {
            _id: OBJECT_ID,
            cellar: OBJECT_ID,
            wineDefinition: { ...OBJECT_ID, type: ['string', 'null'] },
            vintage: { type: ['string', 'null'] },
            status: { type: 'string', const: 'drank' },
            consumedAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    CheckedWine: {
      type: 'object',
      required: [...Object.keys(identity.properties), 'url'],
      properties: {
        ...identity.properties,
        url: { type: ['string', 'null'], format: 'uri', description: 'The wine\'s public page, to link to. Null when it has none, such as while the wine waits for a curator.' },
      },
    },
    TellWineRequest: {
      type: 'object',
      required: ['newWine'],
      description: 'A field not listed here is ignored.',
      properties: {
        newWine: ref('NewWine'),
        photo: {
          type: 'string',
          contentEncoding: 'base64',
          description: 'A photo of the front label: a JPEG, PNG or WebP of at most about 600 kB and 4096 x 4096 pixels, in base64 and without a `data:` prefix. 1280 pixels on the long side are enough to read a label. The whole request can be 900 kB; a larger one answers `413`. Anything that is no such photo answers `400` with `code: label_photo_invalid`, and then the wine is not told either.',
        },
      },
    },
    TellWineResponse: {
      type: 'object',
      required: ['told', 'wine'],
      properties: {
        told: { type: 'boolean', const: true, description: 'Cellarion has it, and a curator will check it. The answer is the same when the member told the wine before.' },
        wine: {
          type: 'object',
          required: ['name', 'producer'],
          properties: { name: { type: 'string' }, producer: { type: ['string', 'null'] } },
        },
      },
    },
    KnownWine: {
      type: 'object',
      required: ['wine'],
      properties: { wine: ref('CheckedWine') },
    },
    SimilarWine: {
      type: 'object',
      required: ['wine', 'owned', 'rated'],
      description: 'A wine the member has at home that is much like the one you asked about, in kind and taste as Cellarion knows them. Say "like this one", not "as good as". It has the same type, and lies nearer to the asked wine than 95 of 100 wines of the registry do.',
      properties: { wine: ref('CheckedWine'), owned: ref('OwnedBottles'), rated: ref('BottleRatings') },
    },
    OwnedBottles: {
      type: 'object',
      required: ['bottles', 'onOrder', 'vintages'],
      description: 'Counted in the cellars the member owns or may edit. One they may only look at does not count. `0` and an empty list when they have none.',
      properties: {
        bottles: { ...COUNT, description: 'Bottles in the cellar now, all vintages together.' },
        onOrder: { ...COUNT, description: 'Bottles that are bought and not delivered yet. They are not part of `bottles`.' },
        vintages: {
          type: 'array',
          description: 'The same numbers, one line for each vintage.',
          items: { type: 'object', required: ['vintage', 'bottles', 'onOrder'], properties: { vintage: VINTAGE, bottles: COUNT, onOrder: COUNT } },
        },
      },
    },
    BottleRatings: {
      type: 'object',
      required: ['ratingScale', 'vintages'],
      description: 'From the bottles in the same cellars as `owned`, also those that have left the cellar. In a cellar that several people share, a rating can be somebody else\'s. A rating in a review is not counted.',
      properties: {
        ratingScale: RATING_SCALE,
        vintages: {
          type: 'array',
          description: 'One line for each vintage that is rated; empty when none is. There is no average over several vintages, because a rating of the 2015 says little about the 2020.',
          items: {
            type: 'object',
            required: ['vintage', 'average', 'count'],
            properties: {
              vintage: VINTAGE,
              average: { type: 'number', minimum: 0, description: 'The average of the ratings, in `ratingScale`. In a shared cellar they can be from several people.' },
              count: { type: 'integer', minimum: 1, description: 'How many ratings it is the average of.' },
            },
          },
        },
      },
    },
    WishedWine: {
      type: 'object',
      required: ['onWishlist', 'vintages'],
      description: 'From the member\'s own wishlist, also when they share a cellar with somebody. A wine they have marked as bought is not on it. Nothing else of the wish is told, and nothing of the rest of the list.',
      properties: {
        onWishlist: { type: 'boolean' },
        vintages: {
          type: 'array',
          items: { type: 'string', examples: ['2016'] },
          description: 'The years they wish for, the oldest first. Only plain years from 1900 on are told. An empty list beside `onWishlist: true` means that the wish names no year, or something that is not one year, such as `2015 or 2016`: say only that the wine is on the wishlist. `NV` and `Unknown` are no year here, because a wish that was imported without a vintage is kept as `NV`. A wish that adds no year can stand beside one that does. So when the list does not have the year of the bottle, do not say that it is the wrong one.',
        },
      },
    },
    WineFit: {
      type: 'object',
      required: ['percentile', 'missing'],
      properties: {
        percentile: {
          type: ['integer', 'null'],
          minimum: 0,
          maximum: 100,
          description: [
            '`85` means that this wine is closer to the wines the member chooses than 85 of 100 wines are, measured with a fixed sample of the registry. About `50` is no closer than a wine picked at random. It is given in steps of 5. Null when it could not be worked out; `missing` then says why.',
            '',
            '**It is not a predicted rating, and it says nothing about quality.** Do not show it as stars, as points or as "you will like this". Say what it is: "closer to your wines than 85 of 100 wines". Read `rated` first: a wine the member did not like can still be close to their other wines.',
            '',
            'The wines a member chooses are those they have, have on order or have drunk, in cellars they own or may edit. Wines rated below 3 of 5 stars do not count, and neither do bottles they gave away, sold or lost. A wine is never compared with itself. The comparison uses what is known about the wine: its name, producer, place, grapes and type, and its taste profile when the registry has one. So a white from a region whose reds they drink can come high, and so can most wines of a producer they often buy.',
            '',
            'It changes when the cellar changes, and the way it is worked out may change. Do not store it, and do not compare it between members.',
          ].join('\n'),
        },
        missing: {
          type: ['string', 'null'],
          enum: ['too_few_wines', 'type_needed', 'not_available', null],
          description: [
            'Why there is no `percentile`; null when there is one.',
            '- `too_few_wines`: the member has fewer than five other wines to compare it with.',
            '- `type_needed`: the registry does not know the wine, and you did not say its type. Ask again with `newWine.type`.',
            '- `not_available`: this wine cannot be compared, or not at this moment, or this server has too few wines of other members to compare with.',
            '',
            'Values may be added: take one you do not know as `not_available`.',
          ].join('\n'),
        },
      },
    },
  };
}

/** The operations that only an add-on's key opens, but for those of openapi/addOnReads.js. `candidates` is the example of a close wine. */
function pathsOf({ ref, json, ok, errors, ID, early, candidates, addedWine, inventory, rateLimitHeaders }) {
  const right = (name) => [{ addOn: [name] }];
  const text = (...paragraphs) => [...(early ? [EXPERIMENTAL] : []), ...paragraphs].join('\n\n');
  const noStore = { 'Cache-Control': { description: 'Always `no-store`: the answer is about one member.', schema: { type: 'string', const: 'no-store' } } };
  const described = { name: 'Château Exemple', producer: 'Château Exemple', country: 'France', type: 'red' };
  const [{ wine: identity }] = candidates;

  const changedBottle = { _id: ID.bottle, cellar: ID.cellar, wineDefinition: ID.wine, vintage: '2015', bottleSize: '750ml', status: 'active' };

  // One example of each answer, under the name the reference shows it by.
  const nothing = { wine: null, candidates: [], owned: null, rated: null, wished: null, fit: null };
  const checked = ok('What is known about the wine and this member.', ref('WineCheck'), undefined, noStore);
  checked.content = {
    'application/json': {
      schema: ref('WineCheck'),
      examples: {
        known: {
          summary: 'The registry has the wine',
          value: {
            wine: { ...identity, url: addedWine.url },
            candidates: [],
            owned: { bottles: 3, onOrder: 1, vintages: [{ vintage: '2015', bottles: 3, onOrder: 0 }, { vintage: '2018', bottles: 0, onOrder: 1 }] },
            rated: { ratingScale: '5', vintages: [{ vintage: '2012', average: 4.2, count: 2 }] },
            wished: { onWishlist: false, vintages: [] },
            fit: { percentile: 85, missing: null },
          },
        },
        close: { summary: 'Several wines come close', value: { ...nothing, candidates } },
        label: {
          summary: 'A label: the wine, and another it could have been',
          value: {
            wine: { ...identity, url: addedWine.url },
            candidates: [{ wine: { ...identity, _id: ID.wine2, name: 'Les Tours d\'Exemple', image: null }, score: 0.61 }],
            owned: { bottles: 0, onOrder: 0, vintages: [] },
            rated: { ratingScale: '5', vintages: [] },
            wished: { onWishlist: true, vintages: ['2016'] },
            fit: { percentile: 85, missing: null },
            read: { by: 'text', vintage: '2016' },
          },
        },
        unknown: { summary: 'The registry does not have the wine', value: { ...nothing, fit: { percentile: 70, missing: null } } },
        withoutType: { summary: 'The same, and you did not say its type', value: { ...nothing, fit: { percentile: null, missing: 'type_needed' } } },
      },
    },
  };

  const nothingTold = ok('Nothing was sent to the curators, because there may be no need: the registry has the wine (`wine`), or wines close to it (`candidates`).', { oneOf: [ref('KnownWine'), ref('WineCandidates')] });
  nothingTold.content['application/json'].examples = {
    known: { summary: 'The registry has the wine', value: { wine: { ...identity, url: addedWine.url } } },
    close: { summary: 'Several wines come close', value: { candidates } },
  };

  return {
    '/api/add-ons/me': {
      get: {
        operationId: 'whoAmIAddOn',
        tags: ['Add-ons'],
        summary: 'Who the member is, and what they allow',
        description: text('Who your add-on acts for, and what it may do for them now. Ask it when a member has connected, and again when a call answers `403`: a member can leave a right out, and a right you take off your add-on ends at once. It holds no email address and nothing from a cellar.'),
        security: right('identity'),
        responses: {
          200: ok('The member.', ref('AddOnMember'), {
            id: '9f2c4b7e1a6d4c3f8b0e5d7a2c91f604', sub: '9f2c4b7e1a6d4c3f8b0e5d7a2c91f604', clientId: 'addon_5d0c…', username: 'anna', language: 'sv', currency: 'SEK', ratingScale: '5', rights: Object.keys(RIGHTS),
          }, noStore),
          ...errors(401, 403),
        },
      },
    },
    '/api/add-ons/cellars': {
      get: {
        operationId: 'listAddOnCellars',
        tags: ['Add-ons'],
        summary: 'The cellars a bottle can go to',
        description: text('The names of the cellars the member owns or may edit, newest first, so that they can choose where a bottle goes. Two of them can have the same name, such as their own and one that is shared with them: `userRole` tells them apart. You are not told whose a shared cellar is. A cellar they may only look at is not in the list, because an add-on cannot add to it. The list is empty when they have no cellar yet.'),
        security: right('bottles_add'),
        responses: {
          200: ok('The cellars.', ref('AddOnCellars'), { cellars: [{ _id: ID.cellar, name: 'Home', userRole: 'owner' }, { _id: ID.shared, name: 'Home', userRole: 'editor' }] }, noStore),
          ...errors(401, 403),
        },
      },
    },
    ...reads.pathsOf({ ref, ok, errors, ID, noStore, text, right, rateLimitHeaders, inventory, wine: { ...identity, url: addedWine.url } }),
    '/api/add-ons/bottles/{bottleId}/drink': {
      post: {
        operationId: 'drinkAddOnBottle',
        tags: ['Add-ons'],
        summary: 'Mark a bottle as drunk for the member',
        description: text(
          'The bottle leaves the cellar and its place in the rack, and stands in the member\'s history with the rating and the note. They can bring it back in Cellarion for two days.',
          '**Only when the member says so,** for this one bottle: never because your add-on concludes that it was drunk. The rating and the note are what they give in your add-on. Send none that they did not write or choose.',
          'You have the id of a bottle from `GET /api/add-ons/inventory`, with the right `cellar_read`, or from the answer when your add-on added it. The cellar must be one the member owns or may edit: any other bottle answers `404`.',
          `One that has left already, or has not arrived yet, answers \`409\` with \`code: addon_bottle_gone\`, and its record stays as it is. So a second try after a lost answer is safe. An add-on can mark ${ADDON_LIMITS.drinksPerDay} bottles a day for one member.`,
        ),
        security: right('bottles_drink'),
        parameters: [{ $ref: '#/components/parameters/BottleId' }],
        requestBody: { required: false, content: json(ref('DrinkRequest'), { rating: 4, ratingScale: '5', note: 'With friends' }) },
        responses: {
          200: ok('The bottle, now out of the cellar.', ref('DrinkResponse'), { bottle: { _id: ID.bottle, cellar: ID.cellar, wineDefinition: ID.wine, vintage: '2015', status: 'drank', consumedAt: '2026-12-25T19:30:00.000Z' } }),
          ...errors(400, 401, 403, 404, 409),
        },
      },
    },
    '/api/add-ons/bottles/{bottleId}': {
      patch: {
        operationId: 'changeAddOnBottle',
        tags: ['Add-ons'],
        summary: 'Change what stands on a bottle',
        description: text(
          'Send only what changes: a field you leave out stays as it is, and `null` empties one. `changed` in the answer names the fields that are another value now.',
          'The bottle must be in a cellar the member owns or may edit: any other answers `404`, and one that has left the cellar `409` with `code: addon_bottle_gone`. When it was drunk, for whom it is reserved, its barcode and its wine are for the member to change: such a field answers `400` with `code: addon_field_refused`.',
          `The cellar\'s log has each change, with what stood there before and the name of your add-on. An add-on can make ${ADDON_LIMITS.changesPerDay} changes a day for one member, this call and the one below together.`,
        ),
        security: right('bottles_change'),
        parameters: [{ $ref: '#/components/parameters/BottleId' }],
        requestBody: { required: true, content: json(ref('ChangeBottleRequest'), { price: 45, currency: 'EUR', notes: 'Bought two' }) },
        responses: { 200: ok('The bottle as it is now.', ref('ChangeBottleResponse'), { bottle: changedBottle, changed: ['price', 'notes'] }), ...errors(400, 401, 403, 404, 409) },
      },
    },
    '/api/add-ons/bottles/{bottleId}/place': {
      put: {
        operationId: 'placeAddOnBottle',
        tags: ['Add-ons'],
        summary: 'Move a bottle to another place, rack or cellar',
        description: text(
          [
            'Send one of these:',
            '',
            '- **`rack` and `position`:** into that place of a rack. The rack must be in the cellar the bottle is in, or in the `cellar` you send with it.',
            '- **`cellar`:** into another cellar. It then lies in no rack there, unless you send `rack` and `position` too.',
            '- **`rack: null`:** out of its rack. It stays in the cellar.',
          ].join('\n'),
          'A place where another bottle lies answers `409` with `code: addon_slot_taken`: no bottle is ever pushed out. To swap two, take one of them out first. A cellar of another owner answers `409` with `code: addon_other_owner`, because moving a bottle there would give it away.',
          'The ids of the racks and the numbers of the places are in `GET /api/add-ons/inventory`, with the right `cellar_read`. How many places a rack has is not told: a place it does not have answers `400`.',
        ),
        security: right('bottles_change'),
        parameters: [{ $ref: '#/components/parameters/BottleId' }],
        requestBody: { required: true, content: json(ref('PlaceBottleRequest'), { rack: ID.rack, position: 5 }) },
        responses: { 200: ok('Where the bottle is now.', ref('PlaceBottleResponse'), { bottle: changedBottle, location: { rack: ID.rack, position: 5 } }), ...errors(400, 401, 403, 404, 409) },
      },
    },
    '/api/wishlist': {
      post: {
        operationId: 'addToWishlist',
        tags: ['Add-ons'],
        summary: 'Put a wine on the member\'s wishlist',
        description: text(
          'Adds one wine to the wishlist. Name it by its id or describe it, as in `POST /api/bottles`: when several wines come close the answer is `200` with `candidates` and nothing is added, and a wine the registry does not have is created, within a daily allowance.',
          'This right does not show you the wishlist (`wishlist_read` does). When the wine is on it already, for the same vintage, nothing is changed and the answer is the same `201`: it does not tell you. A wine check can tell you (`wished` in `POST /api/wines/check`), with the right `wine_match`.',
          'Send an `Idempotency-Key`, new for each wish, so that a retry after a lost answer is safe.',
        ),
        security: right('wishlist_add'),
        parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
        requestBody: {
          required: true,
          content: json(ref('AddWishRequest'), { wineDefinition: ID.wine, vintage: '2016', notes: 'Tasted in the shop', shopUrl: 'https://shop.example/chateau-exemple' }),
        },
        responses: {
          201: ok('The wine is on the wishlist.', ref('AddWishResponse'), { onWishlist: true, vintage: '2016', wine: addedWine }),
          200: ok('Nothing was added: the registry has wines close to the one described.', ref('WineCandidates'), { candidates }),
          409: {
            description: 'Nothing was added. A request with this `Idempotency-Key` is still being answered: wait `Retry-After` seconds. Or another request was creating the same wine at that moment. Either way, send the same request again with the same key.',
            content: json(ref('Error'), { error: 'Request in progress' }),
          },
          ...errors(400, 401, 403, 404, 422),
        },
      },
    },
    '/api/wines/check': {
      post: {
        operationId: 'checkWine',
        tags: ['Add-ons'],
        summary: 'Ask about one wine for the member',
        description: text(
          'How many bottles of a wine the member has (`owned`), how it is rated (`rated`), whether it is on their wishlist (`wished`), and how close it is to the wines they choose (`fit`). It only reads: nothing is created or changed, it takes no `Idempotency-Key`, and it does not count against the write limit.',
          [
            'Name the wine with `wineDefinition`, describe it with `newWine`, the same object you would add it with, or send what your app read off its label as `label`. A description leads to one of these:',
            '',
            '- **A `wine`:** the registry has it. Use its `_id` when you add it.',
            '- **`candidates`:** several wines come close. Let the member choose. Ask again with the `_id` of that one as `wineDefinition`, or with `newWine.confirmCreate: true` when it is none of them. Here that creates nothing.',
            '- **Neither:** the registry does not have the wine. When you add it with the same `newWine`, it is created.',
          ].join('\n'),
          [
            'A `label` leads to one of these, and the answer has `read` as well:',
            '',
            '- **A `wine`:** the label names it. Always show which wine it is, and offer its `candidates` as "Not this wine?".',
            '- **`candidates` and no `wine`:** the normal case for a real label. Show the first one large and the others below it, and ask again with the `_id` the member chooses as `wineDefinition`. When the barcode belongs to another wine than the text names, the wine of the barcode comes first.',
            '- **Neither:** nothing comes close. Ask the member which line is the name and which the producer, and describe the wine with `newWine`.',
            '',
            'Always offer "None of these" too. When the registry does not have the wine, there are nearly always others that come close. The text is used for this search only, and Cellarion does not keep it.',
          ].join('\n'),
          'Send the producer and the type (`red`, `white` and so on) whenever you know them. Without a producer a wine is seldom recognised. Without a type, a wine the registry does not have gets no `fit`.',
          'An id you have stored can answer `404` with `code: wine_not_found` later: two records of one wine are sometimes made into one. Describe the wine again then.',
        ),
        security: right('wine_match'),
        requestBody: { required: true, content: json(ref('WineCheckRequest'), { newWine: described }) },
        responses: { 200: checked, ...errors(400, 401, 403, 404) },
      },
    },
    '/api/wines/check-list': {
      post: {
        operationId: 'checkWines',
        tags: ['Add-ons'],
        summary: 'Ask about a whole list of wines for the member',
        description: text(
          `The same question as \`POST /api/wines/check\` for up to ${ADDON_LIMITS.winesPerList} wines at once, such as the wine list of a restaurant. Send a longer list in parts.`,
          'Reading the list and finding the wines on it is your app\'s work. Describe each of them with `newWine`, and with its type: only then does a wine that the registry does not have get a `fit`. A list takes no text to search in.',
          'Each wine counts as one check of the day. A list with more wines than are left today is not answered: you get `429`, `left` says how many still fit, and none of them is counted.',
        ),
        security: right('wine_match'),
        requestBody: { required: true, content: json(ref('WineListCheckRequest'), { wines: [{ newWine: described }, { newWine: { ...described, name: 'Exemple Blanc', type: 'white' } }] }) },
        responses: {
          200: ok('What is known about each wine and this member.', ref('WineListCheck'), {
            results: [
              checked.content['application/json'].examples.known.value,
              { ...nothing, fit: { percentile: 70, missing: null } },
            ],
          }, noStore),
          ...errors(400, 401, 403),
        },
      },
    },
    '/api/wines/tell': {
      post: {
        operationId: 'tellAboutWine',
        tags: ['Add-ons'],
        summary: 'Tell Cellarion about a wine it does not know',
        description: text(
          'For a member who looked up a wine that the registry does not have, and wants it there. The wine goes to Cellarion\'s curators, who check it and add it. The member gets a notification when the registry has it. It is not added to their cellar or their wishlist.',
          '**Send it only when the member asks for it,** with a button of its own. A wine check keeps nothing, and a member who only looks up a wine has not sent anything.',
          [
            'Describe the wine with `newWine`, as in `POST /api/bottles`. The answer is one of these:',
            '',
            '- **`201`:** it is told. Until a curator has checked it, only the curators and this member see the wine: a wine check for the member finds it, without a `url`, and they can add it to a cellar or the wishlist.',
            '- **`200` with a `wine`:** nothing is told, because the member can see the wine. With a `url` the registry has it; on a server that does not check the wines of its members, that is so from now on. Without a `url` it is one that only they see: a private draft, or a wine of theirs that waits and has the same name but another type, colour, country or classification. Show it, and do not say that the wine was told.',
            '- **`200` with `candidates`:** several wines come close. Let the member choose. Send it again with `newWine.confirmCreate: true` when it is none of them.',
          ].join('\n'),
          'A `photo` of the label helps the curators most of all. They see it, and nobody else but the member does. It is deleted at the latest a week after the wine is in the registry, or together with the wine, which goes half a year after it was last told when no curator could settle it and the member has not added it. A wine keeps the first photo it is told with.',
          'A telling counts as an add, and as a new wine when it makes one, in the same daily limits. Send an `Idempotency-Key`, new for each wine, so that a retry after a lost answer is safe.',
          `At most ${ADDON_LIMITS.toldWaiting} wines of one member can wait for the curators, told by all their add-ons together. Past that a new one answers \`429\` with \`code: told_wines_waiting\` and no \`Retry-After\`: there is room again when the curators have settled some. One that waits already can still be told again.`,
        ),
        security: right('wine_tell'),
        parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
        requestBody: { required: true, content: json(ref('TellWineRequest'), { newWine: described }) },
        responses: {
          201: ok('The wine is told.', ref('TellWineResponse'), { told: true, wine: { name: described.name, producer: described.producer } }),
          200: nothingTold,
          409: {
            description: 'Nothing was told. A request with this `Idempotency-Key` is still being answered: wait `Retry-After` seconds. Or the wine was being changed at that moment. Either way, send the same request again with the same key.',
            content: json(ref('Error'), { error: 'Request in progress' }),
          },
          413: {
            description: 'The request is larger than 900 kB, so nothing was read of it. Make the photo smaller, to at most about 600 kB before base64: a JPEG of 1280 pixels on the long side is enough. Then send it again.',
            content: json(ref('Error'), { error: 'request entity too large' }),
          },
          ...errors(400, 401, 403, 422),
        },
      },
    },
  };
}

/** What an add-on is told where the document speaks to a personal token, each added after those words. */
function sharedTexts({ schemas, parameters, responses }) {
  const { AddBottleRequest: add, NewWine: newWine, Error: error } = schemas;
  return {
    schemas: {
      Error: {
        ...error,
        properties: {
          ...error.properties,
          code: saying(error.properties.code, ' An add-on also meets `addon_right_missing`, `addon_stopped`, `addon_field_refused`, `addon_daily_limit`, `addon_bottle_gone`, `addon_slot_taken`, `addon_other_owner`, `wine_list_size` and `told_wines_waiting`.'),
          limit: saying(error.properties.limit, ' With `addon_daily_limit`: how many calls of this kind an add-on can make for one member in a day. With `told_wines_waiting`: how many wines a member told can wait for the curators.'),
          right: { type: 'string', description: 'With `addon_right_missing`: the right the member has not allowed.' },
          field: { type: 'string', description: 'With `addon_field_refused`: the field an add-on cannot send.' },
          left: { type: 'integer', minimum: 0, description: 'With `addon_daily_limit` after a list of wines: how many more wines can be checked today.' },
          max: { type: 'integer', description: 'With `wine_list_size`: the most wines a list can have.' },
        },
      },
      AddBottleRequest: {
        ...add,
        properties: {
          ...add.properties,
          cellar: saying(add.properties.cellar, ' With an add-on\'s key: one that the member owns or may edit.'),
          wineDefinition: saying(add.properties.wineDefinition, ' An add-on takes it from an earlier answer of its own, such as a wine check.'),
        },
      },
      NewWine: {
        ...saying(newWine, '\n\nOn the wishlist (`POST /api/wishlist`), and when a wine is told (`POST /api/wines/tell`), it works the same way. A wine check (`POST /api/wines/check`, `POST /api/wines/check-list`) takes the same object and never creates a wine. When a wine id that an add-on has stored answers `404`, it describes the wine once more.'),
        properties: {
          ...newWine.properties,
          confirmCreate: saying(newWine.properties.confirmCreate, ' In a wine check nothing is created: `true` only says that none of the candidates is the wine.'),
        },
      },
    },
    parameters: {
      IdempotencyKey: saying(parameters.IdempotencyKey, ' A wish works like a bottle, and so does a wine that is told. The keys of an add-on are its own: they never meet the keys of the member\'s other programs. They stay good after a refresh, and on another device of the member.'),
    },
    responses: {
      Unauthorized: saying(responses.Unauthorized, ' An add-on\'s key is different, because it lasts an hour: refresh it once and send the request again. When the refresh answers `invalid_grant`, the connection is over, and only the member can connect the add-on again.'),
      Forbidden: saying(responses.Forbidden, ' For an add-on, `code: addon_right_missing` means that the member has not allowed this; `right` names what is missing. `code: addon_stopped` means that Cellarion has stopped the add-on: keep the member\'s keys, because they work again when the add-on does.'),
      TooManyRequests: saying(responses.TooManyRequests, ` \`POST /api/wishlist\` and \`POST /api/wines/tell\` answer \`new_wine_limit\` too, and an add-on can create at most ${ADDON_LIMITS.newWinesPerDay} new wines a day for one member. \`code: addon_daily_limit\` means that the add-on has used up its calls of this kind for this member until the next UTC day. Today it can check ${ADDON_LIMITS.checksPerDay} wines, and make ${ADDON_LIMITS.addsPerDay} adds: bottles, wishes and told wines together. It can mark ${ADDON_LIMITS.drinksPerDay} bottles as drunk and make ${ADDON_LIMITS.changesPerDay} changes. These numbers may change: read \`limit\`.`),
    },
  };
}

/**
 * The document with add-ons in it. Returns a new one: `doc.components` is one
 * object shared by every build of the document, so nothing is written into it.
 *
 * @param {object} doc – what openapi/document.js builds while add-ons are off
 * @param {object} helpers – document.js's own, so both build the same shapes.
 *   `early`: the feature is in early access, and the operations are labelled
 */
function withAddOns(doc, { ref, json, ok, errors, OBJECT_ID, RATING_SCALE, ID, serverUrl, withSamples, early, rateLimitHeaders }) {
  const { components } = doc;
  const { get: listBottles, post: addBottle } = doc.paths['/api/bottles'];
  const { delete: revokeOwnToken } = doc.paths['/api/tokens/self'];
  const exampleOf = (status) => addBottle.responses[status].content['application/json'].example;
  const { candidates } = exampleOf(200);
  const { wine: addedWine } = exampleOf(201);
  const candidate = components.schemas.WineCandidates.properties.candidates.items;
  const inventory = doc.paths['/api/inventory'].get.responses[200].content['application/json'].example;
  const shared = sharedTexts(components);
  const oauth = `${serverUrl}/api/mcp/oauth`;

  return {
    ...doc,
    tags: [...doc.tags, {
      name: 'Add-ons',
      description: 'For an add-on, with the key a member gave it (see *Build an add-on*). An add-on can also add a bottle, with `POST /api/bottles`.',
    }],
    paths: {
      ...doc.paths,
      '/api/bottles': {
        get: listBottles,
        post: {
          ...saying(addBottle, [
            '\n\n**With an add-on\'s key** (the right `bottles_add`',
            early ? '; experimental, like the operations under *Add-ons*' : '',
            '), the cellar must be one the member owns or may edit (`GET /api/add-ons/cellars`): any other answers `404` with `code: cellar_not_found`.',
            ' `rating`, `ratingScale`, `drinkFrom` and `drinkTo` are for the member to decide, so each of them answers `400` with `code: addon_field_refused`.',
            ' The `bottle` in the answer holds only `_id`, `cellar`, `wineDefinition`, `vintage`, `bottleSize`, `status` and `createdAt`.',
            ' What it has added stays when the add-on is removed.',
          ].join('')),
          security: [...addBottle.security, { addOn: ['bottles_add'] }],
        },
      },
      '/api/tokens/self': {
        delete: {
          ...saying(revokeOwnToken, '\n\nAn add-on can end its own key in the same way. The refresh token that came with it ends too. A key the member has for the add-on on another device goes on working.'),
          security: [...revokeOwnToken.security, { addOn: [] }],
        },
      },
      ...withSamples(serverUrl, pathsOf({ ref, json, ok, errors, ID, early, candidates, addedWine, inventory, rateLimitHeaders })),
    },
    components: {
      ...components,
      securitySchemes: {
        ...components.securitySchemes,
        addOn: {
          type: 'oauth2',
          description: 'The key of an add-on (see *Build an add-on*). A member decides on a page of Cellarion what the add-on may do, and the add-on exchanges the code it gets back for a key and a refresh token. PKCE with `S256` is required. Send the key as `Authorization: Bearer cel_…`. It lasts an hour, and it opens only the operations whose right the member allowed.',
          flows: {
            authorizationCode: { authorizationUrl: `${oauth}/authorize`, tokenUrl: `${oauth}/token`, refreshUrl: `${oauth}/token`, scopes: RIGHTS },
          },
        },
      },
      schemas: { ...components.schemas, ...shared.schemas, ...schemasOf({ ref, OBJECT_ID, RATING_SCALE, candidate }), ...reads.schemasOf({ ref, OBJECT_ID, RATING_SCALE, components: components.schemas }) },
      parameters: { ...components.parameters, ...shared.parameters },
      responses: { ...components.responses, ...shared.responses },
    },
  };
}

module.exports = { withAddOns };
