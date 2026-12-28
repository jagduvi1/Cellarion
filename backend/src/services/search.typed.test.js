/**
 * services/search: what the typed search sends to Meilisearch (the client is
 * mocked; search.relevance.meili.test.js runs the same queries on a real one).
 */
jest.mock('meilisearch', () => ({ Meilisearch: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Discussion', () => ({}));

const { Meilisearch } = require('meilisearch');
const { meiliSynonyms } = require('../config/searchSynonyms');

describe('withoutVintageYears', () => {
  const { withoutVintageYears } = require('./search');

  test.each([
    ['2019 Barolo', 'Barolo'],
    ['Barolo 2019', 'Barolo'],
    ['2016 Brunello di Montalcino', 'Brunello di Montalcino'],
    ['Chateau Lynch-Bages Pauillac 2015', 'Chateau Lynch-Bages Pauillac'],
    ['Barolo, 2019', 'Barolo'],
    ['Barolo (2019)', 'Barolo'],
    ['2015 2016 Barolo', 'Barolo'],
  ])('"%s" → "%s"', (query, expected) => {
    expect(withoutVintageYears(query)).toBe(expected);
  });

  test.each([
    'Campuget 1753 Syrah Grenache', // a brand number, not a vintage year
    'Penfolds Bin 389',
    'Grande Cuvée 170ème',
    'Sassicaia 1.5l',
    '1990s Barolo',
  ])('"%s" keeps its numbers', (query) => {
    expect(withoutVintageYears(query)).toBe(query);
  });

  test('a query that is only a year stays a year', () => {
    expect(withoutVintageYears('2019')).toBe('2019');
    expect(withoutVintageYears(' 2019 ')).toBe('2019');
  });
});

describe('searchTyped and search against the client', () => {
  let index;
  let multiSearch;

  const boot = async () => {
    let service;
    jest.isolateModules(() => { service = require('./search'); });
    await service.initialize({ sync: false });
    return service;
  };

  beforeEach(() => {
    multiSearch = jest.fn();
    index = {
      updateSettings: jest.fn().mockResolvedValue({ taskUid: 1 }),
      search: jest.fn().mockResolvedValue({ hits: [{ id: 'a' }], estimatedTotalHits: 1 }),
    };
    Meilisearch.mockImplementation(() => ({
      health: jest.fn().mockResolvedValue({ status: 'available' }),
      index: jest.fn(() => index),
      multiSearch,
    }));
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  test('the wines index is configured with the synonym groups', async () => {
    await boot();
    const winesSettings = index.updateSettings.mock.calls[0][0];
    expect(winesSettings.synonyms).toEqual(meiliSynonyms());
  });

  test('a typed query loses its vintage year and drops its most common words first', async () => {
    const service = await boot();
    const res = await service.searchTyped('2019 Barolo', { limit: 10, offset: 20, type: 'red' });
    expect(res).toEqual({ ids: ['a'], estimatedTotalHits: 1 });
    const [query, params] = index.search.mock.calls[0];
    expect(query).toBe('Barolo');
    expect(params).toMatchObject({ matchingStrategy: 'frequency', limit: 10, offset: 20, filter: ['type = "red"'] });
  });

  test('duplicate matching keeps the default: the query as given, no strategy', async () => {
    const service = await boot();
    await service.search('Barolo 2019 Vajra', { limit: 20 });
    const [query, params] = index.search.mock.calls[0];
    expect(query).toBe('Barolo 2019 Vajra');
    expect(params.matchingStrategy).toBeUndefined();
  });

  test('an unknown strategy is not passed on', async () => {
    const service = await boot();
    await service.search('Barolo', { matchingStrategy: 'loose' });
    expect(index.search.mock.calls[0][1].matchingStrategy).toBeUndefined();
  });

  test('the lines of a label go out as one request, and their wines come back in turn from every line', async () => {
    const hits = (...ids) => ({ hits: ids.map((id) => ({ id, name: `Wine ${id}` })) });
    multiSearch.mockResolvedValue({ results: [hits('a', 'b', 'c', 'd'), hits(), hits('b', 'e')] });
    const service = await boot();
    const found = await service.searchLines(['elvio cogno', 'zzz', 'barolo'], { limit: 4, max: 4 });
    expect(found.map((wine) => wine.id)).toEqual(['a', 'b', 'e', 'c']); // each once, and 'd' is past the cap
    expect(multiSearch).toHaveBeenCalledTimes(1);
    const [{ queries }] = multiSearch.mock.calls[0];
    expect(queries.map((query) => query.q)).toEqual(['elvio cogno', 'zzz', 'barolo']);
    // The type is the wine's colour, which the ranking holds against the label's.
    for (const query of queries) expect(query).toMatchObject({ indexUid: 'wines', limit: 4, matchingStrategy: 'frequency', attributesToRetrieve: expect.arrayContaining(['name', 'producer', 'type']) });
  });

  test('the lines of a label are refused while there is nothing to search', async () => {
    Meilisearch.mockImplementation(() => ({ health: jest.fn().mockRejectedValue(new Error('away')), multiSearch }));
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const service = await boot();
    await expect(service.searchLines(['barolo'])).rejects.toThrow('not available');
    expect(multiSearch).not.toHaveBeenCalled();
  });
});
