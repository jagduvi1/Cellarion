// A full year for the year-in-wine tests (pages/YearInWine.test.js,
// components/yearInWine/*.test.js): the shape GET /api/stats/year-in-wine
// answers with (backend services/yearInWine summariseYear).

const wine = (id, over = {}) => ({
  id, cellarId: 'c1', name: `Wine ${id}`, producer: 'Producer', vintage: '2016', type: 'red', ...over,
});

export function fullYear(over = {}) {
  return {
    year: 2025,
    level: 'full',
    joinedThisYear: false,
    currency: 'SEK',
    ratingScale: '5',
    opened: { total: 9, drank: 7, gifted: 1, sold: 1, other: 0 },
    added: { total: 12, stillInCellar: 10, net: 3 },
    drankByMonth: [0, 1, 0, 0, 0, 2, 0, 1, 0, 0, 0, 3],
    drankByType: [{ type: 'red', count: 5 }, { type: 'white', count: 2 }],
    drankByCountry: [{ name: 'Italy', code: 'IT', count: 4 }, { name: 'Germany', code: 'DE', count: 2 }, { name: 'Elsewhere', code: null, count: 1 }],
    vintageYears: { total: 73, bottles: 7 },
    favourites: {
      grape: { name: 'Nebbiolo', count: 3 },
      region: { name: 'Piedmont', count: 3 },
      country: { name: 'Italy', code: 'IT', count: 4 },
      countries: 3,
      topGrapes: [{ name: 'Nebbiolo', count: 3 }, { name: 'Riesling', count: 2 }],
      topRegions: [{ name: 'Piedmont', count: 3 }, { name: 'Mosel', count: 2 }],
      topCountries: [{ name: 'Italy', code: 'IT', count: 4 }, { name: 'Germany', code: 'DE', count: 2 }],
    },
    best: { bottle: wine('b1', { name: 'Barolo Cannubi' }), rating: 4.5, ratingScale: '5', note: 'Roses and tar' },
    oldest: { bottle: wine('b2', { name: 'Old Rioja', vintage: '2005' }), vintage: 2005, age: 20 },
    longestHeld: { bottle: wine('b3', { name: 'Long Wait' }), days: 2191 },
    window: { withWindow: 5, inWindow: 4, atPeak: 2, tooYoung: 1, past: 0 },
    money: {
      spent: { amount: 4200, priced: 10, of: 12 },
      drank: { amount: 2100, priced: 7, of: 7, perBottle: 300, perGlass: 60 },
      gifted: { amount: 250, priced: 1, of: 1 },
      priciest: { bottle: wine('b1', { name: 'Barolo Cannubi' }), price: 650 },
    },
    ...over,
  };
}

/** react-i18next's t for tests: the key, and its values as JSON. */
export function testT(key, vars) {
  return vars && typeof vars === 'object' ? `${key}:${JSON.stringify(vars)}` : key;
}
