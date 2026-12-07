/**
 * The bulk add in the public API document (openapi/document.js): POST
 * /api/bottles/bulk-add, which adds up to BULK_ADD_MAX bottles to one cellar
 * in one call (routes/bottlesBulk.js). Each bottle is added and answered as
 * POST /api/bottles (addBottle) would add and answer it alone
 * (services/apiBottleAdd), so its result reuses that operation's schemas.
 *
 * document.js passes its own helpers in, so both build the same shapes, and
 * the single add's bottle fields, so a field added there is accepted here too.
 */

const { BULK_ADD_MAX } = require('../services/apiNewWines');

function bulkAddSection({ ref, json, ok, errors, scope, OBJECT_ID, bottleFields, ID, addedBottle }) {
  const OTHER_WINE = '66f0a1b2c3d4e5f6a7b8c90f';

  const schemas = {
    AddBottlesRequest: {
      type: 'object',
      required: ['cellar', 'bottles'],
      description: `Up to ${BULK_ADD_MAX} bottles for one cellar. A field not listed here is ignored.`,
      properties: {
        cellar: { ...OBJECT_ID, description: 'The cellar to add every bottle to. You must own it or be its editor.' },
        bottles: { type: 'array', minItems: 1, maxItems: BULK_ADD_MAX, items: ref('AddBottlesItem') },
      },
    },
    AddBottlesItem: {
      type: 'object',
      description: 'One bottle: the fields of `AddBottleRequest` except `cellar`. Name its wine with `wineDefinition` or describe it with `newWine`, never both.',
      properties: bottleFields,
    },
    AddBottlesResponse: {
      type: 'object',
      required: ['added', 'results'],
      properties: {
        added: { type: 'integer', minimum: 0, description: 'How many bottles were added: the results with `status` 201.' },
        results: { type: 'array', minItems: 1, maxItems: BULK_ADD_MAX, items: ref('AddBottlesResult'), description: 'One for each bottle sent, in the order they were sent.' },
      },
    },
    AddBottlesResult: {
      description: 'What became of one bottle: what `POST /api/bottles` answers for that bottle alone, with its status as `status`.',
      allOf: [
        {
          type: 'object',
          required: ['index', 'status'],
          properties: {
            index: { type: 'integer', minimum: 0, description: 'The bottle\'s place in `bottles`, counted from 0.' },
            status: {
              type: 'integer',
              enum: [201, 200, 400, 404, 409, 429, 500],
              description: [
                '- `201`: added; `bottle` and `wine` as `AddBottleResponse`.',
                '- `200`: nothing added: `candidates` as `WineCandidates`.',
                '- `400`: refused as sent, with `error` saying why.',
                '- `404`: its `wineDefinition` is not a wine you can see.',
                '- `409`: its wine could not be settled while another write ran; send it again.',
                '- `429`: `code: new_wine_limit`, today\'s allowance of new wines is used up.',
                '- `500`: it failed on the server; the other bottles were not affected. Send it again.',
                '',
                'Values may be added: treat one you do not know as not added.',
              ].join('\n'),
            },
            retryAfter: { type: 'integer', minimum: 1, description: 'With `new_wine_limit`: seconds until the next UTC day, when the allowance is back. Absent when `limit` is `0`: waiting will not help.' },
          },
        },
        { oneOf: [ref('AddBottleResponse'), ref('WineCandidates'), ref('Error')] },
      ],
    },
  };

  const exampleWine = { name: 'Château Exemple', producer: 'Château Exemple', country: 'France', appellation: 'Pauillac', type: 'red' };

  const paths = {
    '/api/bottles/bulk-add': {
      post: {
        operationId: 'addBottles',
        tags: ['Adding bottles'],
        summary: 'Add many bottles to a cellar',
        description: [
          `Adds up to ${BULK_ADD_MAX} bottles to one cellar you own or edit, for an import or a delivery. Needs the \`write\` scope.`,
          '',
          'Each bottle takes the fields of `addBottle` and is added the way `addBottle` adds a bottle alone: matched against the registry, held for a curator\'s check when it creates a wine, counted against the same daily allowance of new wines. The bottles are added in order, and each gets its own result in `results`, with the status `addBottle` would have answered. A bottle that is refused never stops the others.',
          '',
          'The answer is `200` whenever the cellar was found and the list could be read, whatever became of each bottle: read `added` and each result\'s `status`. The call counts once against the write limit.',
          '',
          'Send an `Idempotency-Key` for the call. If the answer is lost, send the same call with the same key: nothing is added twice. A call that added no bottle frees its key. Send the bottles that were not added again in a new call with a new key: after `candidates` with the right wine\'s id or `confirmCreate`, after `409` or `500` as they were, after `new_wine_limit` the next UTC day.',
        ].join('\n'),
        security: scope('write'),
        parameters: [{ $ref: '#/components/parameters/IdempotencyKey' }],
        requestBody: {
          required: true,
          content: json(ref('AddBottlesRequest'), {
            cellar: ID.cellar,
            bottles: [
              { wineDefinition: ID.wine, vintage: '2016', price: 395, currency: 'SEK', purchaseDate: '2026-11-20' },
              { newWine: exampleWine, vintage: '2018', price: 420, currency: 'SEK', purchaseDate: '2026-11-20' },
              { wineDefinition: ID.wine, vintage: '2016', bottleSize: 'jug' },
            ],
          }),
        },
        responses: {
          200: ok('Every bottle\'s result, in the order they were sent.', ref('AddBottlesResponse'), {
            added: 1,
            results: [
              { index: 0, status: 201, ...addedBottle },
              {
                index: 1,
                status: 200,
                candidates: [
                  { wine: { _id: ID.wine, name: 'Château Exemple', producer: 'Château Exemple', appellation: 'Pauillac', type: 'red', country: { _id: ID.country, name: 'France' }, region: { _id: ID.region, name: 'Pauillac' } }, score: 0.86 },
                  { wine: { _id: OTHER_WINE, name: 'Château Exemple Réserve', producer: 'Château Exemple', appellation: 'Pauillac', type: 'red', country: { _id: ID.country, name: 'France' }, region: { _id: ID.region, name: 'Pauillac' } }, score: 0.79 },
                ],
              },
              { index: 2, status: 400, error: 'bottleSize "jug" is not a size Cellarion can read.' },
            ],
          }),
          ...errors(400, 401, 403, 404, 409, 422, 429),
        },
      },
    },
  };

  return { schemas, paths };
}

module.exports = { bulkAddSection, BULK_ADD_MAX };
