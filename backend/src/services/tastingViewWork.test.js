/**
 * How much work one answer is: buildView for the largest evening the limits
 * allow, 60 people and 40 wines with everything switched on.
 *
 * WHY THIS TEST EXISTS:
 * Every phone at the table asks for the tasting again every few seconds, all of
 * them read the whole of it each time it moves, and the one process that answers
 * them serves everybody else too. Looking through every entry for every glass, or
 * judging a guess once for the glass and once more for the table of guessers,
 * reads no different and takes several times as long. So the work is counted and
 * not timed: how often an id is read, and how often a guess is judged.
 */
jest.mock('./tastingGuess', () => {
  const actual = jest.requireActual('./tastingGuess');
  return { ...actual, scoreGuess: jest.fn(actual.scoreGuess) };
});

const { scoreGuess } = require('./tastingGuess');
const { buildView } = require('./tastingView');
const { LIMITS, GUESS_FIELDS, GRID_FIELDS, letterAt } = require('../config/tastings');

// An id as MongoDB hands it over: an object that is made into text each time it is compared.
let read = 0;
class Id {
  constructor(n) { this.hex = n.toString(16).padStart(24, '0'); }

  toString() { read += 1; return this.hex; }

  toJSON() { return this.hex; }
}

const now = new Date('2027-01-15T19:00:00Z');
/** An evening of that size, every wine revealed and entered for by everybody; `ranked` and `status` say how. */
function evening({ people, wines: count, method = 'score', status = 'revealed' }) {
  let next = 1;
  const id = () => new Id(next++);
  const tasters = Array.from({ length: people }, (_, i) => ({ _id: id(), user: id(), role: i ? 'taster' : 'host', state: 'joined' }));
  const country = { id: id(), name: 'Italy' };
  const wines = Array.from({ length: count }, (_, j) => ({
    _id: id(), wineDefinition: null, bottle: null, addedBy: tasters[0].user, pick: null, label: { name: `Wine ${j}`, producer: 'Brovia', vintage: '2016' },
    flight: 1 + Math.floor(j / 8), letter: letterAt(j), revealedAt: status === 'running' ? null : now, result: null, faulty: j === 1,
    answer: { grapes: [{ id: null, name: 'Nebbiolo' }], country, region: null, appellation: 'Barolo', vintage: '2016', producer: 'Brovia', price: 400, currency: 'SEK', structure: null },
  }));
  const entries = tasters.flatMap((taster, i) => wines.map((wine, j) => ({
    taster: taster._id, wine: wine._id, score: method === 'rank' ? null : 80 + ((i + j) % 20), scale: '100', normalized: 60 + ((i + j) % 40), rank: method === 'rank' ? 1 + ((i + j) % 8) : null,
    note: 'tar', guess: { grapes: [], country, vintage: '2015', producer: 'Brovia', price: 300 }, grid: { nose: 'tar', acidity: 1 + ((i + j) % 5) }, flavours: [{ name: 'tar' }], updatedAt: now,
  })));
  return {
    _id: id(), host: tasters[0].user, name: 'Everybody', mode: 'blind', keyHolder: 'host', bring: false, method, scale: '100', status, version: 1, startedAt: now, revealedAt: now,
    guessFields: GUESS_FIELDS.filter((field) => field !== 'wine').map((field) => ({ field, points: 10 })), gridFields: [...GRID_FIELDS], flavourMode: 'free', currency: 'SEK', showPrices: true, tasters, wines, entries,
  };
}
const context = () => ({ names: new Map(), wines: new Map(), askDrunk: new Set(), group: null, member: true, profiles: new Map() });

/** What one answer for this person takes: the ids that are read and the guesses that are judged. */
function workOf(tasting, me) {
  read = 0;
  scoreGuess.mockClear();
  const view = buildView(tasting, me, context());
  return { view, ids: read, judged: scoreGuess.mock.calls.length };
}

const FULL = { people: LIMITS.tasters, wines: LIMITS.wines };

test.each([['scored', { method: 'score' }], ['ranked', { method: 'rank' }], ['with every wine still hidden', { status: 'running' }]])(
  'the largest evening, %s: every entry is looked at a few times, never once for each wine',
  (_, how) => {
    const tasting = evening({ ...FULL, ...how });
    for (const me of [tasting.tasters[0], tasting.tasters[1]]) {
      const { view, ids } = workOf(tasting, me);
      expect(view.glasses).toHaveLength(FULL.wines);
      // Looked up for each glass it would be twice for each wine, 80 times an entry, before anything is made of it.
      expect(ids / tasting.entries.length).toBeLessThan(30);
    }
  },
);

test('a guess is judged once, though the glass and the table of the guessers both tell what it earned', () => {
  const tasting = evening({ people: 12, wines: 8 });
  const { view, judged } = workOf(tasting, tasting.tasters[1]);
  // The host holds the key, so what they entered is judged nowhere.
  expect(view.leaderboard).toHaveLength(11);
  const judgedEntries = tasting.entries.filter((entry) => entry.taster !== tasting.tasters[0]._id).length;
  // And once for each wine what there was to earn on it.
  expect(judged).toBe(judgedEntries + tasting.wines.length);
  const told = view.glasses.reduce((sum, glass) => sum + glass.scores.find((row) => row.taster === tasting.tasters[3]._id).points.points, 0);
  expect(view.leaderboard.find((row) => row.taster === tasting.tasters[3]._id).points).toBe(told);
});

test('twice the wines is twice the work and not four times', () => {
  const work = (wines) => { const tasting = evening({ people: 30, wines }); return workOf(tasting, tasting.tasters[1]).ids; };
  expect(work(40) / work(20)).toBeLessThan(2.5);
});
