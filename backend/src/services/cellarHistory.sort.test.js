/**
 * A history in the cellar list's orders (services/cellarHistory sortHistory),
 * and how a section pages in them (sliceHistory, historyPaging).
 *
 * The History page offers the cellar page's sort select, with newest and
 * oldest by the day a bottle left. Every order ends in the default one, so
 * the same bottles always take the same places and a section's next page,
 * asked for after its last bottle, neither repeats nor skips one.
 */

jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));

const WineVintageProfile = require('../models/WineVintageProfile');
const { sortHistory, sliceHistory, historyPaging, DEFAULT_HISTORY_SORT } = require('./cellarHistory');
const { HISTORY_SORTS } = require('../config/constants');

const id = (n) => `64b0000000000000000000${String(n).padStart(2, '0')}`;
const day = (d) => new Date(Date.UTC(2026, 0, d));
const BAROLO = { _id: 'w1', name: 'Barolo', producer: 'Vietti' };
const CHABLIS = { _id: 'w2', name: 'Chablis', producer: 'Fèvre' };
const RIESLING = { _id: 'w3', name: 'Riesling', producer: 'Dönnhoff' };

// a and c are two identical Barolos drunk on different days; e waits for its
// wine (a pending request), has no vintage, no price and no date.
const ROWS = {
  a: { _id: id(1), status: 'drank', consumedReason: 'drank', consumedAt: day(5), wineDefinition: BAROLO, vintage: '2016', price: 80 },
  b: { _id: id(2), status: 'drank', consumedReason: 'drank', consumedAt: day(3), wineDefinition: CHABLIS, vintage: '2020', price: 30 },
  c: { _id: id(3), status: 'drank', consumedReason: 'drank', consumedAt: day(1), wineDefinition: BAROLO, vintage: '2016', price: 80 },
  d: { _id: id(4), status: 'gifted', consumedReason: 'gifted', consumedAt: day(4), wineDefinition: RIESLING, vintage: '2019', price: null },
  e: { _id: id(5), status: 'drank', consumedReason: 'drank', consumedAt: null, pendingWineRequest: { wineName: 'Zinfandel', producer: 'Ridge' } },
};
const letter = Object.fromEntries(Object.entries(ROWS).map(([k, b]) => [b._id, k]));
const fresh = () => Object.values(ROWS).map((b) => ({ ...b }));
const order = async (sort) => (await sortHistory(fresh(), sort)).map((b) => letter[b._id]).join('');

beforeEach(() => {
  jest.clearAllMocks();
  WineVintageProfile.find.mockReturnValue({ lean: async () => [] });
});

describe('sortHistory: the cellar list\'s orders, newest and oldest by the day a bottle left', () => {
  test('the default is newest gone first; oldest first keeps a bottle without a date last', async () => {
    expect(DEFAULT_HISTORY_SORT).toBe('-consumedAt');
    expect(await order('-consumedAt')).toBe('adbce');
    expect(await order('consumedAt')).toBe('cbdae');
  });

  test('name: A to Z and Z to A, a wine still waiting for its record by the name its request gives', async () => {
    // The two Barolos tie on the name and keep the default order between them.
    expect(await order('name')).toBe('acbde');
    expect(await order('-name')).toBe('edbac');
  });

  test('producer: accents do not count, and one producer\'s wines keep their order both ways', async () => {
    // Dönnhoff, Fèvre, Ridge, Vietti.
    expect(await order('producer')).toBe('dbeac');
    expect(await order('-producer')).toBe('acebd');
  });

  test('vintage and price as MongoDB orders them: a missing value first going up, last going down', async () => {
    expect(await order('vintage')).toBe('eacdb');
    expect(await order('-vintage')).toBe('bdace');
    // d and e have no price: they tie and keep the default order.
    expect(await order('price')).toBe('debac');
    expect(await order('-price')).toBe('acbde');
  });

  test('rating: across scales, by the rating given when the bottle left, else the one it had; unrated last both ways', async () => {
    const rated = {
      a: { rating: 5, ratingScale: '5', consumedRating: 3, consumedRatingScale: '5' }, // the verdict given then wins
      b: { rating: 4.5, ratingScale: '5' }, // not rated when it left
      c: { consumedRating: 98, consumedRatingScale: '100' },
      d: {},
      e: { consumedRating: 16, consumedRatingScale: '20' },
    };
    const rows = () => fresh().map((b) => ({ ...b, ...rated[letter[b._id]] }));
    const byRating = async (sort) => (await sortHistory(rows(), sort)).map((b) => letter[b._id]).join('');
    expect(await byRating('-rating')).toBe('cbead');
    expect(await byRating('rating')).toBe('aebcd');
    // Nobody rated anything: the default order.
    expect(await order('-rating')).toBe('adbce');
    expect(await order('rating')).toBe('adbce');
  });

  test('quantity counts identical bottles within their section, as a cellar card counts its bottles', async () => {
    // The two Barolos (drunk) first, then one of each, A to Z.
    expect(await order('-quantity')).toBe('acbde');
    expect(await order('quantity')).toBe('bdeac');
  });

  test('maturity: by the drink window today, drink-soon first, a bottle without a window last', async () => {
    const y = new Date().getFullYear();
    const span = (from) => ({ earlyFrom: from, earlyUntil: from + 2, peakFrom: from + 3, peakUntil: from + 5, lateFrom: from + 6, lateUntil: from + 8 });
    WineVintageProfile.find.mockReturnValue({
      lean: async () => [
        { wineDefinition: 'w1', vintage: '2016', status: 'reviewed', ...span(y - 4) }, // peak
        { wineDefinition: 'w2', vintage: '2020', status: 'reviewed', ...span(y - 20) }, // declining
        { wineDefinition: 'w3', vintage: '2019', status: 'reviewed', ...span(y + 3) }, // not ready
      ],
    });
    expect(await order('maturity')).toBe('bacde');
    expect(WineVintageProfile.find).toHaveBeenCalledTimes(1);
  });

  test('every order the page offers is total: no two bottles compare equal', async () => {
    for (const sort of HISTORY_SORTS) {
      const once = await order(sort);
      const reversedInput = (await sortHistory(fresh().reverse(), sort)).map((b) => letter[b._id]).join('');
      expect(reversedInput).toBe(once);
    }
  });
});

describe('a section\'s next page in another order', () => {
  test('continues after the last of its bottles still in the history; the count decides only when all have left', async () => {
    const list = await sortHistory(fresh(), 'name'); // a c b d e; drank: a c b e
    const page = (opts) => sliceHistory(list, { reason: 'drank', limit: 10, ...opts }).page.map((b) => letter[b._id]).join('');
    expect(page({ after: [id(3), id(1)], skip: 2 })).toBe('be');
    // The last bottle shown (c) has left the history meanwhile: after a.
    const withoutC = list.filter((b) => letter[b._id] !== 'c');
    expect(sliceHistory(withoutC, { reason: 'drank', limit: 10, after: [id(3), id(1)], skip: 2 }).page.map((b) => letter[b._id]).join('')).toBe('be');
    // None of them is there any more: as many as the section shows.
    expect(page({ after: [id(8), id(9)], skip: 2 })).toBe('be');
    expect(page({ after: [id(1)], skip: 99 })).toBe('cbe');
  });

  test('?after and ?sort are read only for an order other than the default; ?before only for the default', () => {
    const byName = historyPaging({ limit: '2', sort: 'name', after: `${id(3).toUpperCase()},nope,${id(1)}`, skip: '2', before: `|${id(3)}` });
    expect(byName).toEqual(expect.objectContaining({ sort: 'name', after: [id(3), id(1)], cursor: null, skip: 2, continuing: true }));
    const many = Array.from({ length: 15 }, (_, i) => id(i + 10)).join(',');
    expect(historyPaging({ limit: '2', sort: 'name', after: many }).after).toHaveLength(10);

    const byDate = historyPaging({ limit: '2', before: `${day(5).toISOString()}|${id(1)}`, after: id(3) });
    expect(byDate.sort).toBe('-consumedAt');
    expect(byDate.after).toBeNull();
    expect(byDate.cursor).toEqual({ consumedAt: day(5), _id: id(1) });

    // An order the page does not offer, or a repeated parameter, is the default.
    expect(historyPaging({ limit: '2', sort: 'colour' }).sort).toBe('-consumedAt');
    expect(historyPaging({ limit: '2', sort: ['name', 'price'] }).sort).toBe('-consumedAt');
    expect(historyPaging({ limit: '2', sort: ['name'] }).sort).toBe('-consumedAt');
    expect(historyPaging({ limit: '2', sort: 'name', after: 'not-an-id' }).after).toBeNull();
    expect(historyPaging({ limit: '2', sort: 'name' }).continuing).toBe(false);
  });
});
