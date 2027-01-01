/**
 * What GET /api/bottles can be asked for, in the public API document
 * (openapi/document.js). services/bottleListQuery reads them;
 * openapi/contract.test.js holds the answers to the document.
 */
const BOTTLE_LIST_PARAMETERS = [
  { $ref: '#/components/parameters/Limit' },
  { $ref: '#/components/parameters/Offset' },
  { name: 'status', in: 'query', schema: { type: 'string', enum: ['active', 'all', 'ordered', 'drank', 'gifted', 'sold', 'other', 'consumed'], default: 'active' }, description: '`consumed` = drank, gifted, sold or other.' },
  { name: 'maturity', in: 'query', schema: { type: 'string', examples: ['peak', 'late,declining'] }, description: 'One or more of `not-ready`, `early`, `peak`, `late`, `declining`, `none`, comma-separated.' },
  { name: 'search', in: 'query', schema: { type: 'string' }, description: 'Words that must all appear (accents ignored) in the wine name, producer, grapes, country, region, appellation, type, notes or location.' },
  { name: 'type', in: 'query', schema: { type: 'string' }, description: 'Wine type, e.g. `red`. Comma-separated for several.' },
  { name: 'vintage', in: 'query', schema: { type: 'string' }, description: 'One or more vintages, comma-separated.' },
  { name: 'sweetnessCategory', in: 'query', schema: { type: 'string', examples: ['dry', 'off-dry,medium-sweet'] }, description: 'One or more of `dry`, `off-dry`, `medium-sweet`, `sweet`, comma-separated: the bottles whose wine reads as one of them (the wine\'s `sweetnessCategory`). `not-stated` finds the wines that could state one and do not. A fortified wine, a drink that is not wine and a bottle without a wine are found by none of them, and a value that names none of the five finds nothing.' },
  { name: 'minPrice', in: 'query', schema: { type: 'number', minimum: 0 }, description: 'Only bottles that cost at least this much, in `priceCurrency`. A bottle without a price is left out, unless you send `includeUnpriced`.' },
  { name: 'maxPrice', in: 'query', schema: { type: 'number', minimum: 0 }, description: 'Only bottles that cost at most this much, in `priceCurrency`. A bottle without a price is left out, unless you send `includeUnpriced`.' },
  { name: 'includeUnpriced', in: 'query', schema: { type: 'string', const: '1' }, description: 'Send `1` with `minPrice` or `maxPrice` to keep the bottles without a price. A price of 0, or one that cannot be converted, counts as none. Without a bound it does nothing.' },
  { name: 'priceCurrency', in: 'query', schema: { type: 'string', examples: ['EUR'] }, description: 'The currency of `minPrice` and `maxPrice`; without it, the one you chose in Settings. A price in another currency is converted at the rate of the day it was paid.' },
  { name: 'sort', in: 'query', schema: { type: 'string', enum: ['createdAt', '-createdAt', 'vintage', '-vintage', 'price', '-price', 'rating', '-rating', 'name', '-name', 'maturity', '-maturity'], default: '-createdAt' }, description: 'A leading `-` sorts descending. Prices in several currencies are compared after conversion, at the rate of the day each was paid.' },
];

module.exports = { BOTTLE_LIST_PARAMETERS };
