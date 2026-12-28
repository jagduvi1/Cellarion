/**
 * The tasters on paper in the MCP tasting tools: the wiring of update_tasting
 * add_paper_tasters, score_wine and rank_wines for_taster_id and get_tasting
 * paper_entries onto the services, whose rules are covered in
 * services/tastingPaperOps.mongo.test.js and services/tastingPaperView.test.js.
 */
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn() })); // the trail: tastingTools.trail.test.js
jest.mock('../services/tastingPaperOps', () => ({ addPaperTasters: jest.fn() }));
jest.mock('../services/tastingEntryOps', () => ({ saveEntry: jest.fn(), saveNotes: jest.fn(), answerDrunk: jest.fn() }));
jest.mock('../services/tastingRanking', () => ({ saveRanking: jest.fn() }));
jest.mock('../services/tastingView', () => ({ getView: jest.fn(), viewOf: jest.fn(), listTastings: jest.fn() }));
jest.mock('../services/tastingPeopleOps', () => ({ removeTaster: jest.fn(), setHelper: jest.fn() }));
jest.mock('../services/tastingOps', () => ({ updateTasting: jest.fn(), startTasting: jest.fn() }));

const { z } = require('zod');
const { addPaperTasters } = require('../services/tastingPaperOps');
const { saveEntry } = require('../services/tastingEntryOps');
const { saveRanking } = require('../services/tastingRanking');
const { removeTaster } = require('../services/tastingPeopleOps');
const { updateTasting, startTasting } = require('../services/tastingOps');
const views = require('../services/tastingView');
const { REFUSE } = require('../services/tastingShared');
const featureFlags = require('../config/featureFlags');
require('./tools/tastings');
const { allTools } = require('./registry');
const { instructionsNow } = require('./instructions');
const { LIMITS } = require('../config/tastings');

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const USER = 'c'.repeat(24);
const CTX = { user: { id: USER }, req: { user: { id: USER } }, scopes: ['read', 'write'] };
const T = '0123456789abcdef01234567';
const [ME, OLGA] = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2'];
const stored = { tasting: { _id: T } };

/** The host's view of a running tasting with Olga on paper, as services/tastingView hands it out. */
const view = (extra = {}) => ({
  id: T, name: 'Friday flight', date: null, place: '', theme: '', mode: 'blind', keyHolder: 'host', scale: '100', ownScale: false,
  revealStep: 'end', guessFields: [], currency: null, leaderboard: null, status: 'running', version: 4, host: { name: 'Hanna' },
  me: { tasterId: ME, role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: true },
  can: { edit: true, score: true }, counts: { wines: 1, flights: 1, tasters: 2, revealed: 0 },
  tasters: [
    { id: ME, name: 'Hanna', role: 'host', state: 'joined', guest: false, me: true },
    { id: OLGA, name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true },
  ],
  flight: null,
  glasses: [{
    letter: 'A', flight: 1, revealed: false, wine: null, my: null, scoredBy: [OLGA],
    paper: [{ taster: OLGA, score: 91, scale: '100', note: 'cherries' }],
  }],
  card: null, join: null, prompts: { notes: false, notesSaved: false }, guestsDeletedAt: null,
  ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  featureFlags.set({ tastings: { state: 'beta' } });
  views.viewOf.mockResolvedValue(view());
});

test('add_paper_tasters passes the names on, after the settings and before a removal, and says how many were added', async () => {
  const order = [];
  const done = (name, extra) => async () => { order.push(name); return { ...stored, ...extra }; };
  updateTasting.mockImplementation(done('settings', { changed: ['name'] }));
  addPaperTasters.mockImplementation(done('paper', { added: 2 }));
  removeTaster.mockImplementation(done('remove'));
  startTasting.mockImplementation(done('start'));
  const res = parse(await tool('update_tasting').handler({
    tasting_id: T, start: true, remove_taster_ids: [ME], add_paper_tasters: ['Olga', 'Per'], name: 'Renamed', confirm: true,
  }, CTX));
  expect(order).toEqual(['settings', 'paper', 'remove', 'start']);
  expect(addPaperTasters).toHaveBeenCalledWith({ req: CTX.req, via: 'mcp' }, T, ['Olga', 'Per']);
  expect(res.data.applied).toMatchObject({ paper_tasters_added: 2 });
  // Whose id to score with next is in the answer.
  expect(res.data.tasters).toEqual([
    expect.not.objectContaining({ paper: expect.anything() }),
    { taster_id: OLGA, name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true },
  ]);
});

test('adding people on paper needs no confirm: they can be taken out again; an empty list changes nothing', async () => {
  addPaperTasters.mockResolvedValue({ ...stored, added: 1 });
  expect(parse(await tool('update_tasting').handler({ tasting_id: T, add_paper_tasters: ['Olga'] }, CTX)).data.applied).toEqual({ paper_tasters_added: 1 });
  addPaperTasters.mockClear();
  expect(parse(await tool('update_tasting').handler({ tasting_id: T, add_paper_tasters: [] }, CTX)).error.code).toBe('invalid_input');
  expect(addPaperTasters).not.toHaveBeenCalled();
});

test('a refusal says what was applied before it, and names longer than are kept do not pass the input', async () => {
  updateTasting.mockResolvedValue({ ...stored, changed: ['name'] });
  addPaperTasters.mockResolvedValue(REFUSE.full());
  const res = parse(await tool('update_tasting').handler({ tasting_id: T, name: 'Renamed', add_paper_tasters: ['Olga'] }, CTX));
  expect(res.error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/full.*already applied: \{"settings":\["name"\]\}/) });
  const input = z.object(tool('update_tasting').inputSchema);
  expect(input.safeParse({ tasting_id: T, add_paper_tasters: ['x'.repeat(LIMITS.guestName)] }).success).toBe(true);
  expect(input.safeParse({ tasting_id: T, add_paper_tasters: ['x'.repeat(LIMITS.guestName + 1)] }).success).toBe(false);
});

test('score_wine for_taster_id saves the entry of that taster, as the host; without it the user\'s own', async () => {
  saveEntry.mockResolvedValue({ entry: { letter: 'A', score: 91, scale: '100', note: 'cherries' }, version: 5, saved: ['score'], cleared: [] });
  const res = parse(await tool('score_wine').handler({ tasting_id: T, letter: 'a', score: 91, for_taster_id: OLGA }, CTX));
  expect(saveEntry).toHaveBeenCalledWith({ req: CTX.req, via: 'mcp' }, { userId: USER }, T, 'a', { score: 91 }, { forTaster: OLGA });
  expect(res.data).toEqual({ tasting_id: T, for_taster_id: OLGA, letter: 'A', score: 91, scale: '100', note: 'cherries' });
  // The note came off somebody's sheet.
  expect(res.written_by_others).toEqual(['note', 'guess', 'grid', 'flavours']);

  const own = parse(await tool('score_wine').handler({ tasting_id: T, letter: 'a', score: 91 }, CTX));
  expect(saveEntry).toHaveBeenLastCalledWith(expect.anything(), { userId: USER }, T, 'a', { score: 91 });
  expect(own.data).not.toHaveProperty('for_taster_id');
  expect(own).not.toHaveProperty('written_by_others');
});

test('rank_wines for_taster_id saves the order of that taster, as the host; without it the user\'s own', async () => {
  saveRanking.mockResolvedValue({ ranking: { flight: 1, order: ['B', 'A'] }, version: 5 });
  const res = parse(await tool('rank_wines').handler({ tasting_id: T, flight: 1, order: ['b', 'a'], for_taster_id: OLGA }, CTX));
  expect(saveRanking).toHaveBeenCalledWith({ req: CTX.req, via: 'mcp' }, { userId: USER }, T, { flight: 1, order: ['b', 'a'] }, { forTaster: OLGA });
  expect(res.data).toEqual({ tasting_id: T, for_taster_id: OLGA, flight: 1, order: ['B', 'A'] });

  const own = parse(await tool('rank_wines').handler({ tasting_id: T, flight: 1, order: ['b', 'a'] }, CTX));
  expect(saveRanking).toHaveBeenLastCalledWith(expect.anything(), { userId: USER }, T, { flight: 1, order: ['b', 'a'] });
  expect(own.data).not.toHaveProperty('for_taster_id');

  // Where the taster has been taken out meanwhile, a missing glass is not the only thing it can be.
  saveRanking.mockResolvedValue(REFUSE.changed());
  expect(parse(await tool('rank_wines').handler({ tasting_id: T, flight: 1, order: ['b'], for_taster_id: OLGA }, CTX)).error.message).toMatch(/that taster has left the tasting.*Nothing was saved/);
  saveRanking.mockResolvedValue(REFUSE.hostOnly());
  expect(parse(await tool('rank_wines').handler({ tasting_id: T, flight: 1, order: ['b', 'a'], for_taster_id: OLGA }, CTX)).error.message).toBe(REFUSE.hostOnly().error.message);
});

test('somebody who is not the host, and a taster who scores for themselves, come back as refusals', async () => {
  saveEntry.mockResolvedValue(REFUSE.hostOnly());
  const res = parse(await tool('score_wine').handler({ tasting_id: T, letter: 'A', score: 91, for_taster_id: OLGA }, CTX));
  expect(res.error).toEqual({ code: 'invalid_input', message: REFUSE.hostOnly().error.message });
});

test('get_tasting shows the host what was typed in for a hidden glass, by name, and marks it as other people\'s words', async () => {
  views.getView.mockResolvedValue({ view: view() });
  const res = parse(await tool('get_tasting').handler({ tasting_id: T }, CTX));
  expect(res.data.glasses[0].paper_entries).toEqual([{ taster_id: OLGA, taster: 'Olga', score: 91, scale: '100', note: 'cherries' }]);
  expect(res.written_by_others).toContain('glasses.paper_entries');

  const guess = { wine: null, grapes: [], country: null, region: null, appellation: '', vintage: '2016', producer: '', price: null };
  views.getView.mockResolvedValue({ view: view({
    guessFields: [{ field: 'vintage', points: 10 }],
    glasses: [{ ...view().glasses[0], paper: [{ taster: OLGA, score: null, scale: '100', note: '', guess }] }],
  }) });
  expect(parse(await tool('get_tasting').handler({ tasting_id: T }, CTX)).data.glasses[0].paper_entries).toEqual([
    { taster_id: OLGA, taster: 'Olga', score: null, scale: '100', note: null, guess: { vintage: '2016' } },
  ]);
});

test('the descriptions and the instructions say who may do it and for whom', () => {
  const score = tool('score_wine');
  expect(score.description).toMatch(/for_taster_id.*only the host may, and only for a person added without a phone/s);
  expect(score.description).toMatch(/never for the host themselves or for anyone who scores on a screen/);
  expect(score.inputSchema.for_taster_id.description).toMatch(/Host only, for a taster on paper only/);
  const rank = tool('rank_wines');
  expect(rank.description).toMatch(/for_taster_id.*only the host may, and only for a person added without a phone/s);
  expect(rank.description).toMatch(/where it leaves a wine out, ask the user/);
  expect(rank.inputSchema.for_taster_id.description).toMatch(/Host only, for a taster on paper only/);
  expect(tool('update_tasting').description).toMatch(/add_paper_tasters/);
  expect(tool('update_tasting').inputSchema.add_paper_tasters.description).toMatch(/the host types in what they wrote \(score_wine and rank_wines, for_taster_id\)/);
  // Nobody else tells somebody without a screen that their name is kept: the host does, before it is.
  expect(tool('update_tasting').inputSchema.add_paper_tasters.description).toMatch(/The user should tell them first that their name and what they say are written down/);
  expect(instructionsNow()).toMatch(/add_paper_tasters/);
  expect(instructionsNow()).toMatch(/for_taster_id the host enters what a taster on paper .* and for nobody else/);
});
