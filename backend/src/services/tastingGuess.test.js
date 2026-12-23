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
// The keys a taster names the wines of a line-up by.
const PICK = 'e'.repeat(31) + '1';
const OTHER_PICK = 'e'.repeat(31) + '2';
const LINEUP = [{ _id: WINE, pick: PICK }, { _id: OTHER_WINE, pick: OTHER_PICK }];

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
// The tasting these wines are poured in counts its prices in SEK.
const share = (field, guess, wine = barolo) => shareOf(field, wine, guess, 'SEK');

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

  test('the appellation is the same with or without its tier, whichever side wrote it', () => {
    expect(share('appellation', { appellation: 'Barolo DOCG' })).toBe(1);
    expect(share('appellation', { appellation: 'DOCG Barolo' })).toBe(1);
    const typedWithTier = { _id: WINE, answer: { appellation: 'Chablis AOC' } };
    expect(share('appellation', { appellation: 'Chablis' }, typedWithTier)).toBe(1);
    expect(share('appellation', { appellation: 'Napa Valley' }, { _id: WINE, answer: { appellation: 'Napa Valley AVA' } })).toBe(1);
    // A rank that belongs to the name makes another appellation.
    const stEmilion = { _id: WINE, answer: { appellation: 'Saint-Émilion Grand Cru' } };
    expect(share('appellation', { appellation: 'Saint-Emilion' }, stEmilion)).toBe(0);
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

  test('a price is judged in the tasting\'s currency: an answer in another one is no answer', () => {
    expect(shareOf('price', barolo, { price: 600 }, 'EUR')).toBeNull();
    expect(shareOf('price', barolo, { price: 600 }, null)).toBeNull();
    expect(shareOf('price', barolo, { price: 600 })).toBeNull();
    expect(shareOf('price', barolo, { price: 600 }, 'sek')).toBe(1);
    // A price the host typed carries the tasting's currency, also when that is none.
    const typed = { _id: WINE, answer: { price: 600, currency: null } };
    expect(shareOf('price', typed, { price: 600 }, null)).toBe(1);
    expect(shareOf('price', typed, { price: 600 }, 'SEK')).toBeNull();

    const fields = [{ field: 'vintage', points: 10 }, { field: 'price', points: 10 }];
    expect(scoreGuess(fields, barolo, { vintage: '2016', price: 600 }, 'EUR')).toEqual({
      points: 10,
      of: 10,
      fields: { vintage: { points: 10, of: 10, known: true }, price: { points: 0, of: 0, known: false } },
    });
    expect(scoreGuess(fields, barolo, { vintage: '2016', price: 600 }, 'SEK')).toMatchObject({ points: 20, of: 20 });
  });

  test('which wine of the line-up it is', () => {
    expect(share('wine', { wine: WINE })).toBe(1);
    expect(share('wine', { wine: OTHER_WINE })).toBe(0);
    // Where the same wine stands in two glasses, naming either is right for both.
    const row = [{ _id: OTHER_WINE }, barolo];
    expect([WINE, OTHER_WINE, NEBBIOLO, null].map((wine) => shareOf('wine', barolo, { wine }, null, row))).toEqual([1, 1, 0, 0]);
    expect(scoreGuess([{ field: 'wine', points: 10 }], barolo, { wine: OTHER_WINE }, null, row)).toMatchObject({ points: 10, of: 10 });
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
    }, vocab, LINEUP);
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
      { wine: OTHER_WINE }, { wine: OTHER_PICK }, { wine: 7 }, { grapes: [{ id: NEBBIOLO }, { id: SYRAH }, { id: GRENACHE }, { id: MOURVEDRE }] }, { appellation: 'x'.repeat(201) },
    ]) {
      expect(parseGuess(bad, vocab, [LINEUP[0]]).error).toEqual(expect.any(String));
    }
  });

  test('the wine of a line-up guess is named by its pick key and kept as that wine\'s id', () => {
    expect(parseGuess({ wine: PICK }, vocab, LINEUP).guess.wine).toBe(WINE);
    expect(parseGuess({ wine: OTHER_PICK.toUpperCase() }, vocab, LINEUP).guess.wine).toBe(OTHER_WINE);
  });

  test('a wine\'s own id names nothing in a guess: only the pick key of the line-up does', () => {
    expect(parseGuess({ wine: WINE }, vocab, LINEUP).error).toEqual(expect.any(String));
    // A wine without a key cannot be picked, whatever is sent.
    expect(parseGuess({ wine: 'null' }, vocab, [{ _id: WINE, pick: null }]).error).toEqual(expect.any(String));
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
