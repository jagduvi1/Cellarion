/**
 * The tasters on paper in what each person may see (services/tastingView).
 *
 * The host types in what people without a phone wrote, so the host has to see
 * it before the reveal. The promise under test: that opens nothing else. The
 * host is sent the hidden entries of the tasters on paper and of nobody else,
 * no other role is sent any, and a hidden entry still says nothing about
 * which wine is in the glass.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const { buildView } = require('./tastingView');
const { MODES, KEY_HOLDERS_BY_MODE } = require('../config/tastings');

const [HOST, ANNA, BEN] = ['aaaaaaaaaaaaaaaaaaaaaaa1', 'aaaaaaaaaaaaaaaaaaaaaaa2', 'aaaaaaaaaaaaaaaaaaaaaaa3'];
const WINES = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2'];
const PICKS = ['f'.repeat(31) + '1', 'f'.repeat(31) + '2'];
const T = { host: 'dddddddddddddddddddddd01', anna: 'dddddddddddddddddddddd02', ben: 'dddddddddddddddddddddd03', carla: 'dddddddddddddddddddddd04', olga: 'dddddddddddddddddddddd05' };

const seat = (id, user, extra = {}) => ({ _id: id, user, guestName: null, guestKeyHash: null, role: 'taster', state: 'joined', scale: null, ...extra });
const entry = (taster, wine, note, guessed) => ({
  taster, wine: WINES[wine], score: 88, scale: '100', normalized: 67, note, updatedAt: new Date(),
  guess: guessed === undefined ? null : { wine: WINES[guessed], grapes: [], country: null, region: null, appellation: '', vintage: '', producer: '', price: null },
});

/** A running tasting: glass B is the first wine, glass A the second; everyone has scored both. */
function tasting(over = {}) {
  return {
    _id: 'eeeeeeeeeeeeeeeeeeeeeeee', host: HOST, name: 'Friday flight', date: null, place: '', theme: '',
    mode: 'blind', keyHolder: 'host', scale: '100', ownScale: false, revealStep: 'end', status: 'running', version: 7,
    wines: WINES.map((_id, i) => ({
      _id, pick: PICKS[i], flight: 1, bag: i + 1, letter: ['B', 'A'][i], wineDefinition: null, bottle: null, addedBy: HOST,
      label: { name: ['Barolo', 'Chablis'][i], producer: '', vintage: '2016', type: 'red' }, revealedAt: null, drunkAnsweredAt: null, result: null,
    })),
    tasters: [
      seat(T.host, HOST, { role: 'host' }), seat(T.anna, ANNA), seat(T.ben, BEN, { state: 'invited' }),
      seat(T.carla, null, { guestName: 'Carla', guestKeyHash: 'hash' }), seat(T.olga, null, { guestName: 'Olga', paper: true }),
    ],
    entries: [T.host, T.anna, T.carla, T.olga].flatMap((id) => [entry(id, 0, `note of ${id}`), entry(id, 1, `note of ${id}`)]),
    ...over,
  };
}
const viewFor = (t, id) => buildView(t, t.tasters.find((row) => row._id === id), { names: new Map(), wines: new Map(), askDrunk: new Set() });
const glass = (view, letter) => view.glasses.find((g) => g.letter === letter);

const EVERY_KIND = MODES.flatMap((mode) => KEY_HOLDERS_BY_MODE[mode].map((keyHolder) => [mode, keyHolder]));

test.each(EVERY_KIND)('%s, the key with %s: the host is sent the hidden entries of the taster on paper, and nobody else\'s', (mode, keyHolder) => {
  const view = viewFor(tasting({ mode, keyHolder }), T.host);
  for (const g of view.glasses) {
    expect(g.paper).toEqual([{ taster: T.olga, score: 88, scale: '100', note: `note of ${T.olga}` }]);
    // Who is done is still all that is said about the others.
    expect(g.scoredBy).toEqual([T.host, T.anna, T.carla, T.olga]);
  }
  expect(JSON.stringify(view)).not.toMatch(new RegExp(`note of (${T.anna}|${T.carla})`));
  expect(view.tasters.filter((t) => t.paper).map((t) => t.id)).toEqual([T.olga]);
});

test.each(EVERY_KIND)('%s, the key with %s: no other role is sent any of it, nor who is on paper', (mode, keyHolder) => {
  const t = tasting({ mode, keyHolder });
  if (keyHolder !== 'host') t.tasters[1].role = 'helper';
  for (const id of [T.anna, T.ben, T.carla]) {
    const view = viewFor(t, id);
    const text = JSON.stringify(view);
    expect(text).not.toContain('"paper"');
    expect(text).not.toContain(`note of ${T.olga}`);
  }
});

test('the host who tastes double blind learns no wine of a glass from what was typed in, a "which wine" guess included', () => {
  const guessFields = [{ field: 'wine', points: 10 }];
  const semi = viewFor(tasting({ mode: 'semi_blind', guessFields, entries: [entry(T.olga, 0, '', 1)] }), T.host);
  // The guess is the pick key she wrote down, never the id of the wine.
  expect(glass(semi, 'B').paper[0].guess.wine).toBe(PICKS[1]);
  expect(JSON.stringify(semi.glasses)).not.toMatch(new RegExp(WINES.join('|')));

  const double = viewFor(tasting({ mode: 'double_blind', keyHolder: 'helper' }), T.host);
  expect(JSON.stringify(double.glasses)).not.toMatch(new RegExp([...WINES, ...PICKS, 'Barolo', 'Chablis'].join('|')));
});

test('once the wine is revealed the entry is among everybody\'s scores, and nowhere twice', () => {
  const t = tasting();
  t.wines[0].revealedAt = new Date();
  for (const id of [T.host, T.anna]) {
    const g = glass(viewFor(t, id), 'B');
    expect(g.paper).toBeUndefined();
    expect(g.scores.map((s) => s.taster)).toContain(T.olga);
  }
});

test('a tasting without tasters on paper says nothing of them', () => {
  const t = tasting();
  t.tasters.pop();
  expect(JSON.stringify(viewFor(t, T.host))).not.toContain('"paper"');
});

test('a row that is somebody\'s account is never read as on paper: its hidden entries stay its own', () => {
  const t = tasting();
  t.tasters[1].paper = true;
  expect(JSON.stringify(viewFor(t, T.host))).not.toContain(`note of ${T.anna}`);
});
