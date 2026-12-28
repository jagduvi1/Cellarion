/**
 * A faulty bottle in the MCP tasting tools: the wiring of update_tasting
 * faulty_letters onto services/tastingFaulty, and what get_tasting and
 * tasting_results say of such a wine. The rules are covered in
 * services/tastingFaulty.test.js and services/tastingFaulty.mongo.test.js, the
 * member's activity trail in tastingTools.trail.test.js.
 */
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn() }));
jest.mock('../services/tastingFaulty', () => ({ setFaultyGlasses: jest.fn() }));
jest.mock('../services/tastingView', () => ({ getView: jest.fn(), viewOf: jest.fn(), listTastings: jest.fn() }));
jest.mock('../services/tastingPeopleOps', () => ({ setJoinLink: jest.fn() }));
jest.mock('../services/tastingOps', () => ({ updateTasting: jest.fn(), closeTasting: jest.fn() }));

const { z } = require('zod');
const { setFaultyGlasses } = require('../services/tastingFaulty');
const { setJoinLink } = require('../services/tastingPeopleOps');
const { updateTasting, closeTasting } = require('../services/tastingOps');
const views = require('../services/tastingView');
const { REFUSE } = require('../services/tastingShared');
const { LIMITS } = require('../config/tastings');
const featureFlags = require('../config/featureFlags');
require('./tools/tastings');
const { allTools } = require('./registry');
const { instructionsNow } = require('./instructions');

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const USER = 'c'.repeat(24);
const CTX = { user: { id: USER }, req: { user: { id: USER } }, scopes: ['read', 'write'] };
const T = '0123456789abcdef01234567';
const ME = 'bbbbbbbbbbbbbbbbbbbbbbb1';
const stored = { tasting: { _id: T } };
const result = (over) => ({ average: 80, low: 80, high: 80, spread: null, count: 1, rank: 1, mostDivisive: false, myDelta: null, ...over });
const glass = (letter, over = {}) => ({ letter, flight: 1, revealed: true, wine: { name: `Wine ${letter}`, producer: '', vintage: '' }, my: null, result: result(), scores: [], ...over });

/** The host's view of a revealed tasting in which the best-scored wine, A, came out of a faulty bottle; D is hidden and marked too. */
const view = (over = {}) => ({
  id: T, name: 'Friday flight', date: null, place: '', theme: '', mode: 'blind', keyHolder: 'host', method: 'score', scale: '100', ownScale: false,
  revealStep: 'end', guessFields: [], currency: null, showPrices: false, leaderboard: null, stats: null, status: 'running', version: 4, host: { name: 'Hanna' },
  me: { tasterId: ME, role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: true },
  can: { edit: true, markFaulty: true }, bring: false, myWines: [], counts: { wines: 4, flights: 1, tasters: 1, revealed: 3 },
  tasters: [{ id: ME, name: 'Hanna', role: 'host', state: 'joined', guest: false, me: true }],
  flight: [
    { id: 'aaaaaaaaaaaaaaaaaaaaaaa1', bag: 1, flight: 1, wine: { name: 'Wine A', producer: '', vintage: '' }, hasBottle: false, letter: 'A', faulty: true, revealed: true },
    { id: 'aaaaaaaaaaaaaaaaaaaaaaa2', bag: 2, flight: 1, wine: { name: 'Wine B', producer: '', vintage: '' }, hasBottle: false, letter: 'B', revealed: true },
  ],
  glasses: [
    glass('A', { faulty: true, result: result({ average: 97, rank: null }) }),
    glass('B', { result: result({ average: 70, rank: 2 }) }),
    glass('C', { result: result({ average: 90, rank: 1 }) }),
    { letter: 'D', flight: 1, revealed: false, faulty: true, wine: null, my: null, scoredBy: [] },
  ],
  card: null, join: null, prompts: { notes: false, notesSaved: false }, guestsDeletedAt: null,
  ...over,
});
const send = async (args) => parse(await tool('update_tasting').handler({ tasting_id: T, ...args }, CTX));

beforeEach(() => {
  jest.clearAllMocks();
  featureFlags.set({ tastings: { state: 'beta' } });
  views.getView.mockResolvedValue({ view: view() });
  views.viewOf.mockResolvedValue(view());
  setFaultyGlasses.mockResolvedValue({ ...stored, marked: [], cleared: [] });
});

test('faulty_letters passes the whole list on as this member, without a confirm, and says which marks came and went', async () => {
  setFaultyGlasses.mockResolvedValue({ ...stored, marked: ['A'], cleared: ['C'] });
  const { data } = await send({ faulty_letters: ['A', 'b'] });
  expect(setFaultyGlasses).toHaveBeenCalledWith({ req: CTX.req, via: 'mcp' }, T, ['A', 'b']);
  expect(data.applied).toEqual({ faulty: { marked: ['A'], cleared: ['C'] } });
});

test('an empty list is a request, to clear them all; one that finds them so is unchanged; without the list nothing is touched', async () => {
  expect((await send({ faulty_letters: [] })).data.applied).toEqual({ faulty: 'unchanged' });
  expect(setFaultyGlasses).toHaveBeenCalledWith(expect.anything(), T, []);
  setFaultyGlasses.mockClear();
  updateTasting.mockResolvedValue({ ...stored, changed: ['name'] });
  await send({ name: 'Renamed' });
  expect(setFaultyGlasses).not.toHaveBeenCalled();
  expect((await send({})).error).toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/faulty_letters/) });
});

test('in one call with the closing the marks go on first, since a closed tasting takes none', async () => {
  const order = [];
  const done = (name, extra) => async () => { order.push(name); return { ...stored, ...extra }; };
  setJoinLink.mockImplementation(done('link'));
  setFaultyGlasses.mockImplementation(done('faulty', { marked: ['A'], cleared: [] }));
  closeTasting.mockImplementation(done('close'));
  expect((await send({ close: true, faulty_letters: ['A'], join_link: 'closed' })).error.message).toMatch(/^close cannot be undone/);
  expect(order).toEqual([]);
  await send({ close: true, faulty_letters: ['A'], join_link: 'closed', confirm: true });
  expect(order).toEqual(['link', 'faulty', 'close']);
  expect(tool('update_tasting').description).toMatch(/the join link; the cost; the group; the faulty glasses; start; close; delete/);
});

test('a refusal keeps its sentence and says what was applied before it', async () => {
  updateTasting.mockResolvedValue({ ...stored, changed: ['name'] });
  for (const [refusal, code] of [[REFUSE.closed(), 'conflict'], [REFUSE.notRunning(), 'conflict'], [REFUSE.noSuchGlass('Q'), 'not_found'], [REFUSE.hostOnly(), 'invalid_input']]) {
    setFaultyGlasses.mockResolvedValue(refusal);
    expect((await send({ name: 'Renamed', faulty_letters: ['Q'] })).error).toEqual({ code, message: `${refusal.error.message} (already applied: {"settings":["name"]})` });
  }
  const input = z.object(tool('update_tasting').inputSchema);
  expect(input.safeParse({ tasting_id: T, faulty_letters: ['AB'] }).success).toBe(true);
  for (const letters of [['ABCD'], [''], [1], 'A', Array(LIMITS.wines + 1).fill('A')]) {
    expect([letters, input.safeParse({ tasting_id: T, faulty_letters: letters }).success]).toEqual([letters, false]);
  }
});

test('get_tasting shows the mark on the glass, hidden or not, and on the flight row where the view has it', async () => {
  const { data } = parse(await tool('get_tasting').handler({ tasting_id: T }, CTX));
  expect(data.glasses.map((g) => [g.letter, g.faulty])).toEqual([['A', true], ['B', undefined], ['C', undefined], ['D', true]]);
  expect(data.flight.map((row) => [row.letter, row.faulty])).toEqual([['A', true], ['B', undefined]]);
  expect(data.allowed).toContain('markFaulty');
});

test('tasting_results lists a faulty wine after the ones with a place, whatever it scored, and says why it has none', async () => {
  const { data } = parse(await tool('tasting_results').handler({ tasting_id: T }, CTX));
  expect(data.wines.map((w) => [w.letter, w.rank, w.average, w.faulty])).toEqual([['C', 1, 90, undefined], ['B', 2, 70, undefined], ['A', null, 97, true]]);
});

test('where the wines are ranked it is last of its own flight', async () => {
  views.getView.mockResolvedValue({ view: view({
    method: 'rank',
    glasses: [
      glass('A', { faulty: true, my: { rank: null }, result: result({ average: null, count: 0, rank: null }) }), glass('B', { my: { rank: 1 }, result: result({ average: 1, rank: 1 }) }),
      glass('C', { flight: 2, my: { rank: 1 }, result: result({ average: 1, rank: 1 }) }),
    ],
  }) });
  const { data } = parse(await tool('tasting_results').handler({ tasting_id: T }, CTX));
  expect(data.wines.map((w) => [w.flight, w.letter, w.rank])).toEqual([[1, 'B', 1], [1, 'A', null], [2, 'C', 1]]);
  // Nobody reads "first of two" out of the only sound wine of its flight.
  expect(data.wines.map((w) => [w.letter, w.wines_in_flight])).toEqual([['B', 1], ['A', 1], ['C', 1]]);
});

test('the descriptions and the instructions say what the mark does, that the list is all of them, and that the wine is not to be called bad', () => {
  const { description } = tool('update_tasting').inputSchema.faulty_letters;
  expect(description).toMatch(/ALL of them.*\[\] clears every mark/);
  expect(description).toMatch(/no rank.*left out of the statistics.*nobody's guess at it counts/);
  expect(description).toMatch(/runs or is revealed, not before the start and not once it is closed/);
  expect(description).toMatch(/on the user's own word/);
  expect(tool('tasting_results').description).toMatch(/faulty: true is a wine whose bottle.*never that the wine did badly/);
  expect(tool('get_tasting').description).toMatch(/faulty: true on a glass.*says nothing about which wine it is/);
  expect(instructionsNow()).toMatch(/faulty is marked by its letter with update_tasting faulty_letters, on the host's word: .*a faulty bottle, not a bad wine/);
});

test('where the wines are ranked an assistant is told that an order still has to place a faulty glass, and that the places of the others are counted without it', () => {
  const { description } = tool('update_tasting').inputSchema.faulty_letters;
  expect(description).toMatch(/ranked an order still has to place that glass, and the places of the others are then counted without it.*a mark taken away gives it all back/);
  expect(tool('rank_wines').description).toMatch(/A glass marked as faulty has to be placed too; once the flight is revealed the places of the others are counted without it/);
  expect(instructionsNow()).toMatch(/where the wines are ranked an order still has to place it, and the places of the others are counted without it/);
  const results = tool('tasting_results').description;
  expect(results).toMatch(/where method is rank it has no figures, and every rank there is, the average ones and each taster's, counts the sound wines of the flight alone/);
  expect(results).toMatch(/wines_in_flight, how many of them are sound/);
  // Nowhere is it said any more that where it was put decides anything.
  for (const name of ['get_tasting', 'tasting_results', 'update_tasting', 'rank_wines']) expect([name, /still counts|where it is put counts/.test(JSON.stringify(tool(name).description))]).toEqual([name, false]);
});

test('an assistant is told that a faulty glass that is scored waits for nobody, and that its score does not reach the cellar', () => {
  expect(tool('reveal_tasting').description).toMatch(/has not scored or ranked yet \(where the wines are scored, a glass marked as faulty waits for nobody\)/);
  expect(tool('save_tasting_notes').description).toMatch(/Of a wine whose bottle was faulty only the note goes into the journal and onto the bottle, never the score or the rank/);
  expect(instructionsNow()).toMatch(/the user's score onto their own bottles, a faulty one excepted/);
});
