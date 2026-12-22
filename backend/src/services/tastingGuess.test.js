/**
 * Guessing in a tasting: what a guess earns, and how a guess, an answer and
 * the host's choice of fields are read.
 */
const { parseGuess, parseAnswer, parseGuessFields, isEmptyGuess, isDone, scoreGuess, shareOf } = require('./tastingGuess');

const ITALY = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const FRANCE = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const PIEDMONT = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const TUSCANY = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const BURGUNDY = 'bbbbbbbbbbbbbbbbbbbbbbb3';
const NEBBIOLO = 'cccccccccccccccccccccc01';
const SYRAH = 'cccccccccccccccccccccc02';
const GRENACHE = 'cccccccccccccccccccccc03';
const MOURVEDRE = 'cccccccccccccccccccccc04';
const WINE = 'dddddddddddddddddddddd01';
const OTHER_WINE = 'dddddddddddddddddddddd02';

const rows = (list) => new Map(list.map((row) => [row.id, row]));
const byName = (list) => new Map(list.map((row) => [row.name.toLowerCase(), row]));
const countries = [{ id: ITALY, name: 'Italy' }, { id: FRANCE, name: 'France' }];
const regions = [{ id: PIEDMONT, name: 'Piedmont', country: ITALY }, { id: TUSCANY, name: 'Tuscany', country: ITALY }, { id: BURGUNDY, name: 'Burgundy', country: FRANCE }];
const grapes = [{ id: NEBBIOLO, name: 'Nebbiolo' }, { id: SYRAH, name: 'Syrah' }, { id: GRENACHE, name: 'Grenache' }, { id: MOURVEDRE, name: 'Mourvèdre' }];
const vocab = {
  countryById: rows(countries), countryByName: byName(countries),
  regionById: rows(regions), regionByName: byName(regions),
  grapeById: rows(grapes), grapeByName: new Map([...byName(grapes), ['shiraz', grapes[1]], ['mourvedre', grapes[3]]]),
};

const barolo = {
  _id: WINE,
  answer: {
    country: { id: ITALY, name: 'Italy' },
    region: { id: PIEDMONT, name: 'Piedmont', country: ITALY },
    appellation: 'Barolo',
    grapes: [{ id: NEBBIOLO, name: 'Nebbiolo' }],
    producer: 'Fratelli Brovia',
    vintage: '2016',
    price: 600,
    currency: 'SEK',
  },
};
const gsm = { _id: OTHER_WINE, answer: { grapes: [{ id: GRENACHE, name: 'Grenache' }, { id: SYRAH, name: 'Syrah' }, { id: MOURVEDRE, name: 'Mourvèdre' }] } };
const share = (field, guess, wine = barolo) => shareOf(field, wine, guess);

describe('what a guess earns', () => {
  test('the country: right or wrong', () => {
    expect(share('country', { country: { id: ITALY, name: 'Italy' } })).toBe(1);
    expect(share('country', { country: { id: FRANCE, name: 'France' } })).toBe(0);
    expect(share('country', {})).toBe(0);
  });

  test('the region: all for the right one, half for another region of the right country', () => {
    expect(share('region', { region: { id: PIEDMONT, name: 'Piedmont', country: ITALY } })).toBe(1);
    expect(share('region', { region: { id: TUSCANY, name: 'Tuscany', country: ITALY } })).toBe(0.5);
    expect(share('region', { region: { id: BURGUNDY, name: 'Burgundy', country: FRANCE } })).toBe(0);
  });

  test('the appellation, however it was spelled', () => {
    expect(share('appellation', { appellation: 'barolo' })).toBe(1);
    expect(share('appellation', { appellation: 'Barbaresco' })).toBe(0);
    const stEmilion = { _id: WINE, answer: { appellation: 'Saint-Émilion Grand Cru' } };
    expect(share('appellation', { appellation: 'saint emilion grand cru' }, stEmilion)).toBe(1);
  });

  test('the grape: one variety is all or nothing, a blend counts the share that matches', () => {
    expect(share('grape', { grapes: [{ id: NEBBIOLO, name: 'Nebbiolo' }] })).toBe(1);
    expect(share('grape', { grapes: [{ id: SYRAH, name: 'Syrah' }] })).toBe(0);
    expect(share('grape', { grapes: [{ id: SYRAH, name: 'Syrah' }] }, gsm)).toBeCloseTo(1 / 3);
    expect(share('grape', { grapes: [{ id: SYRAH, name: 'Syrah' }, { id: GRENACHE, name: 'Grenache' }, { id: MOURVEDRE, name: 'Mourvèdre' }] }, gsm)).toBe(1);
    // Naming every grape there is earns less, not more.
    expect(share('grape', { grapes: [{ id: NEBBIOLO, name: 'Nebbiolo' }, { id: SYRAH, name: 'Syrah' }, { id: GRENACHE, name: 'Grenache' }] })).toBeCloseTo(1 / 3);
  });

  test('a grape the taxonomy lacks still matches by its name', () => {
    const odd = { _id: WINE, answer: { grapes: [{ id: null, name: 'Rotgipfler' }] } };
    expect(share('grape', { grapes: [{ id: null, name: 'rotgipfler' }] }, odd)).toBe(1);
  });

  test('the vintage: the year is all, within two years half', () => {
    expect(share('vintage', { vintage: '2016' })).toBe(1);
    expect(share('vintage', { vintage: '2014' })).toBe(0.5);
    expect(share('vintage', { vintage: '2018' })).toBe(0.5);
    expect(share('vintage', { vintage: '2013' })).toBe(0);
    expect(share('vintage', { vintage: 'NV' })).toBe(0);
    expect(share('vintage', { vintage: 'NV' }, { _id: WINE, answer: { vintage: 'NV' } })).toBe(1);
  });

  test('the producer, however it was written', () => {
    expect(share('producer', { producer: 'fratelli brovia' })).toBe(1);
    expect(share('producer', { producer: 'Fratelli Brovia Winery' })).toBe(1);
    expect(share('producer', { producer: 'Vietti' })).toBe(0);
  });

  test('the price: within 15% is all, within 30% half', () => {
    expect(share('price', { price: 650 })).toBe(1);
    expect(share('price', { price: 510 })).toBe(1);
    expect(share('price', { price: 450 })).toBe(0.5);
    expect(share('price', { price: 780 })).toBe(0.5);
    expect(share('price', { price: 300 })).toBe(0);
  });

  test('which wine of the line-up it is', () => {
    expect(share('wine', { wine: WINE })).toBe(1);
    expect(share('wine', { wine: OTHER_WINE })).toBe(0);
  });

  test('a field the wine has no answer for earns nobody anything, and is not counted', () => {
    expect(share('region', { region: { id: PIEDMONT, name: 'Piedmont', country: ITALY } }, gsm)).toBeNull();
    const fields = [{ field: 'grape', points: 10 }, { field: 'region', points: 10 }, { field: 'price', points: 5 }];
    expect(scoreGuess(fields, gsm, { grapes: [{ id: SYRAH, name: 'Syrah' }] })).toEqual({
      points: 3.33,
      of: 10,
      fields: { grape: { points: 3.33, of: 10, known: true }, region: { points: 0, of: 0, known: false }, price: { points: 0, of: 0, known: false } },
    });
  });

  test('the points of the fields add up, each with the host\'s weight', () => {
    const fields = [{ field: 'country', points: 5 }, { field: 'region', points: 10 }, { field: 'grape', points: 20 }, { field: 'vintage', points: 10 }];
    const guess = { country: { id: ITALY, name: 'Italy' }, region: { id: TUSCANY, name: 'Tuscany', country: ITALY }, grapes: [{ id: NEBBIOLO, name: 'Nebbiolo' }], vintage: '2015' };
    expect(scoreGuess(fields, barolo, guess)).toMatchObject({ points: 35, of: 45 });
    expect(scoreGuess(fields, barolo, null)).toMatchObject({ points: 0, of: 45 });
    expect(scoreGuess([], barolo, guess)).toEqual({ points: 0, of: 0, fields: {} });
  });
});

describe('reading a guess', () => {
  test('ids become the taxonomy\'s own names, a synonym its variety, and text the lists lack is kept as text', () => {
    const { guess } = parseGuess({
      country: { id: ITALY }, region: { name: 'piedmont' }, grapes: [{ name: 'Shiraz' }, 'Rotgipfler', { id: NEBBIOLO, name: 'whatever the client said' }],
      appellation: ' Barolo <b>DOCG</b> ', vintage: 2016, producer: 'Brovia', price: '600',
    }, vocab, [WINE]);
    expect(guess).toEqual({
      wine: null,
      country: { id: ITALY, name: 'Italy' },
      region: { id: PIEDMONT, name: 'Piedmont', country: ITALY },
      grapes: [{ id: SYRAH, name: 'Syrah' }, { id: null, name: 'Rotgipfler' }, { id: NEBBIOLO, name: 'Nebbiolo' }],
      appellation: 'Barolo DOCG',
      vintage: '2016',
      producer: 'Brovia',
      price: 600,
    });
  });

  test('a guess with nothing in it is no guess', () => {
    expect(parseGuess({}, vocab, [])).toEqual({ guess: null });
    expect(parseGuess({ grapes: [], appellation: '  ', price: '' }, vocab, [])).toEqual({ guess: null });
    expect(parseGuess(null, vocab, [])).toEqual({ guess: null });
    expect(isEmptyGuess({ price: 0 })).toBe(false);
  });

  test('what cannot be a guess is refused', () => {
    for (const bad of [
      'Nebbiolo', [], { country: { id: 'ffffffffffffffffffffffff' } }, { grapes: 'Nebbiolo' }, { vintage: '1066' }, { price: 'a lot' }, { price: true },
      { wine: OTHER_WINE }, { grapes: [{ id: NEBBIOLO }, { id: SYRAH }, { id: GRENACHE }, { id: MOURVEDRE }] }, { appellation: 'x'.repeat(201) },
    ]) {
      expect(parseGuess(bad, vocab, [WINE]).error).toEqual(expect.any(String));
    }
  });

  test('the wine of a line-up guess must be a wine of this tasting', () => {
    expect(parseGuess({ wine: WINE }, vocab, [WINE, OTHER_WINE]).guess.wine).toBe(WINE);
  });

  test('a taster is done with a glass once they scored it or guessed at it', () => {
    expect(isDone({ score: 90, guess: null })).toBe(true);
    expect(isDone({ score: null, guess: { vintage: '2016' } })).toBe(true);
    expect(isDone({ score: null, note: 'only a note', guess: null })).toBe(false);
    expect(isDone(null)).toBe(false);
  });
});

describe('reading an answer and the fields', () => {
  test('only the fields sent change; null clears one', () => {
    expect(parseAnswer({ region: { id: PIEDMONT }, price: 450 }, vocab)).toEqual({
      answer: { region: { id: PIEDMONT, name: 'Piedmont', country: ITALY }, price: 450 },
    });
    expect(parseAnswer({ country: null, grapes: [], appellation: '' }, vocab)).toEqual({ answer: { country: null, grapes: [], appellation: '' } });
    expect(parseAnswer({ vintage: 'next year' }, vocab).error).toEqual(expect.any(String));
  });

  test('the fields are kept once each, in the fixed order, ten points where none is said', () => {
    expect(parseGuessFields([{ field: 'vintage', points: 5 }, 'grape', { field: 'grape', points: 99 }, { field: 'country' }])).toEqual({
      guessFields: [{ field: 'grape', points: 10 }, { field: 'country', points: 10 }, { field: 'vintage', points: 5 }],
    });
    expect(parseGuessFields([]).guessFields).toEqual([]);
    for (const bad of ['grape', [{ field: 'colour' }], [{ field: 'grape', points: -1 }], [{ field: 'grape', points: 1000 }]]) {
      expect(parseGuessFields(bad).error).toEqual(expect.any(String));
    }
  });
});
