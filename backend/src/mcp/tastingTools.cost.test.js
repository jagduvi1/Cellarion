/**
 * The cost of an evening in the MCP tasting tools: what get_tasting says of it
 * to the host and to a taster, and the cost argument of update_tasting. The
 * rules are the services' (services/tastingCost.test.js and .mongo.test.js),
 * and who may read what is the view's (services/tastingCostView.test.js).
 */
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn() })); // the trail: tastingTools.trail.test.js
jest.mock('../services/tastingCostOps', () => ({ setCost: jest.fn() }));
jest.mock('../services/tastingView', () => ({ getView: jest.fn(), viewOf: jest.fn(), listTastings: jest.fn() }));
jest.mock('../services/tastingPeopleOps', () => ({ setJoinLink: jest.fn() }));
jest.mock('../services/tastingOps', () => ({ updateTasting: jest.fn(), startTasting: jest.fn() }));

const { z } = require('zod');
const { setCost } = require('../services/tastingCostOps');
const { setJoinLink } = require('../services/tastingPeopleOps');
const { updateTasting, startTasting } = require('../services/tastingOps');
const views = require('../services/tastingView');
const { REFUSE, invalid } = require('../services/tastingShared');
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
const [HANNA, ANNA, GUS] = [1, 2, 3].map((n) => `bbbbbbbbbbbbbbbbbbbbbbb${n}`);
const [W1, W2, W3] = [1, 2, 3].map((n) => `aaaaaaaaaaaaaaaaaaaaaaa${n}`);
const stored = { tasting: { _id: T } };
const update = async (args) => parse(await tool('update_tasting').handler({ tasting_id: T, ...args }, CTX));
const shown = async () => parse(await tool('get_tasting').handler({ tasting_id: T }, CTX));

const person = (id, name, over = {}) => ({ id, name, role: 'taster', state: 'joined', guest: false, me: false, ...over });
const ANSWER = { country: null, region: null, appellation: '', grapes: [], producer: '', vintage: '' };
const row = (id, price, currency, over = {}) => ({ id, bag: 1, flight: 1, wine: { name: 'Barolo', producer: 'Brovia', vintage: '2016' }, hasBottle: true, letter: 'A', revealed: false, answer: { ...ANSWER, price, currency }, ...over });
/** The host's view of an evening that cost 1 000: one person has paid, one is taken out, two shares were left behind. */
const view = (extra = {}) => ({
  id: T, name: 'Friday flight', date: null, place: '', theme: '', mode: 'blind', keyHolder: 'host', scale: '100', ownScale: false,
  revealStep: 'end', guessFields: [], currency: 'SEK', leaderboard: null, seats: null, status: 'running', version: 4, host: { name: 'Hanna' },
  me: { tasterId: HANNA, role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: true, place: null, offer: null },
  can: { edit: true, cost: true }, counts: { wines: 3, flights: 1, tasters: 3, waiting: 0, revealed: 0 },
  tasters: [person(HANNA, 'Hanna', { role: 'host', me: true }), person(ANNA, 'Anna'), person(GUS, 'Gus', { guest: true })],
  flight: [row(W1, 600, 'SEK', { faulty: true }), row(W2, null, null), row(W3, 80, null)],
  glasses: null, card: null, join: null, prompts: { notes: false, notesSaved: false }, guestsDeletedAt: null,
  cost: {
    total: 1000, heads: 4, share: 250, gone: 2, mine: { inSplit: true, paid: false },
    people: [{ id: HANNA, inSplit: true, paid: false }, { id: ANNA, inSplit: true, paid: true }, { id: GUS, inSplit: false, paid: false }],
  },
  ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  featureFlags.set({ tastings: { state: 'beta' } });
  views.getView.mockResolvedValue({ view: view() });
  views.viewOf.mockResolvedValue(view());
  setCost.mockResolvedValue({ ...stored, changed: ['total'] });
});

describe('get_tasting', () => {
  test('the host reads the whole of it: who shares it and has paid, the shares left behind, and what their wines cost, to add up', async () => {
    const res = await shown();
    expect(res.data.cost).toEqual({
      total: 1000, currency: 'SEK', people_sharing: 4, share_each: 250, my_share: 250, my_share_paid: false, left_shares: 2,
      people: [
        { taster_id: HANNA, name: 'Hanna', in_split: true, paid: false }, { taster_id: ANNA, name: 'Anna', in_split: true, paid: true },
        { taster_id: GUS, name: 'Gus', in_split: false, paid: false },
      ],
      // The prices are not shown and nothing is guessed, so the flight says none: the host's screen has them all the same.
      // The first of them was corked: it was paid for like the others.
      wine_prices: [{ wine_entry_id: W1, price: 600, currency: 'SEK' }, { wine_entry_id: W3, price: 80, currency: 'SEK' }],
    });
    expect(res.data.flight[0]).not.toHaveProperty('answer');
    expect(res.written_by_others).toContain('cost.people.name');
    expect(res.data.allowed).toContain('cost');
  });

  test('a bottle somebody else brought is not among what the host\'s wines cost, nobody\'s by now or not', async () => {
    views.getView.mockResolvedValue({ view: view({ bring: true, myWines: [], flight: [row(W1, 600, 'SEK'), row(W2, 300, 'SEK', { broughtBy: 'Anna' }), row(W3, 80, 'SEK', { broughtBy: null })] }) });
    expect((await shown()).data.cost.wine_prices).toEqual([{ wine_entry_id: W1, price: 600, currency: 'SEK' }]);
  });

  test('a taster reads their own share and nobody else\'s, and no word of a cost where the view has none for them', async () => {
    const theirs = { me: { ...view().me, tasterId: ANNA, role: 'taster' }, can: { leave: true }, flight: null, status: 'revealed' };
    views.getView.mockResolvedValue({ view: view({ ...theirs, cost: { total: 1000, heads: 4, share: 250, mine: { inSplit: true, paid: true } } }) });
    expect((await shown()).data.cost).toEqual({ total: 1000, currency: 'SEK', people_sharing: 4, share_each: 250, my_share: 250, my_share_paid: true });
    views.getView.mockResolvedValue({ view: view({ ...theirs, cost: null }) });
    expect((await shown()).data).not.toHaveProperty('cost');
  });
});

describe('update_tasting cost', () => {
  test('is handed to the service the app uses, in its own names, after the join link and before the start', async () => {
    const order = [];
    const done = (name, result = stored) => async () => { order.push(name); return result; };
    updateTasting.mockImplementation(done('settings', { ...stored, changed: ['currency'] }));
    setJoinLink.mockImplementation(done('link'));
    setCost.mockImplementation(done('cost', { ...stored, changed: ['total', 'paid', 'split'] }));
    startTasting.mockImplementation(done('start'));
    const res = await update({
      currency: 'SEK', join_link: 'open', start: true, confirm: true,
      cost: { total: 2940, currency: 'SEK', people: [{ taster_id: ANNA, paid: true }, { taster_id: GUS, in_split: false }] },
    });
    expect(order).toEqual(['settings', 'link', 'cost', 'start']);
    expect(setCost).toHaveBeenCalledWith({ req: CTX.req, via: 'mcp' }, T, {
      total: 2940, currency: 'SEK', people: [{ id: ANNA, inSplit: undefined, paid: true }, { id: GUS, inSplit: false, paid: undefined }], gone: undefined,
    }, {});
    expect(res.data.applied).toMatchObject({ cost: ['total', 'paid', 'split'], started: true });
    expect(tool('update_tasting').description).toMatch(/the join link; the cost; the group; the faulty glasses; start; close; delete/);
  });

  test('a null clears the total, and what was so already is said as an empty list', async () => {
    setCost.mockResolvedValue({ ...stored, changed: [] });
    expect((await update({ cost: { total: null } })).data.applied).toEqual({ cost: [] });
    expect(setCost.mock.calls[0][2]).toMatchObject({ total: null });
  });

  test('taking out the shares left behind asks first, since they do not come back, and says yes only to those the user was told of', async () => {
    const asked = await update({ cost: { total: 1200, drop_left_shares: true } });
    expect(asked.error).toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/^cost drop_left_shares cannot be undone and needs confirm:true.*Nothing of this call was applied/) });
    expect(setCost).not.toHaveBeenCalled();
    setCost.mockResolvedValue({ ...stored, changed: ['gone'] });
    await update({ cost: { drop_left_shares: true }, confirm: true });
    expect(setCost).toHaveBeenCalledWith(expect.anything(), T, expect.objectContaining({ gone: 0 }), { shown: { gone: 2 } });
    // With none there is nothing to lose, and the rest of a note asks nothing.
    views.getView.mockResolvedValue({ view: view({ cost: { ...view().cost, gone: 0 } }) });
    setCost.mockResolvedValue({ ...stored, changed: [] });
    expect((await update({ cost: { drop_left_shares: true } })).data.applied).toEqual({ cost: [] });
  });

  test('a refusal tells a model whom it can mark, and keeps its own words where it has some', async () => {
    updateTasting.mockResolvedValue({ ...stored, changed: ['name'] });
    setCost.mockResolvedValue(REFUSE.changed());
    const res = await update({ name: 'x', cost: { people: [{ taster_id: GUS, paid: true }] } });
    expect(res.error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/only where there is a total and they are in_split.*already applied: \{"settings":\["name"\]\}/) });
    setCost.mockResolvedValue(invalid('Say which currency the amount is in'));
    expect((await update({ cost: { total: 5 } })).error).toEqual({ code: 'invalid_input', message: 'Say which currency the amount is in' });
  });

  test('takes an amount, ticks and people by id, and nothing else', () => {
    const { cost } = tool('update_tasting').inputSchema;
    for (const right of [undefined, { total: null }, { total: 0 }, { total: LIMITS.cost }, { currency: 'EUR' }, { drop_left_shares: true }]) expect(cost.safeParse(right).success).toBe(true);
    for (const wrong of [{ total: '100' }, { total: -1 }, { total: LIMITS.cost + 1 }, { people: [{ taster_id: 'Anna', paid: true }] }, { people: [{ taster_id: ANNA, paid: 'yes' }] }, { drop_left_shares: false }]) {
      expect(z.object({ cost }).safeParse({ cost: wrong }).success).toBe(false);
    }
  });
});

test('the descriptions and the instructions say when a taster reads it, that no money moves, and that who has paid is told to nobody', () => {
  expect(tool('get_tasting').description).toMatch(/cost is there for the host at any time, and for a taster who shares it once every wine is revealed/);
  expect(tool('get_tasting').description).toMatch(/Where a taster has none, a wine is still hidden, or else no cost is noted or it is not shared with them/);
  expect(instructionsNow()).toMatch(/cost is the host's note[^.]*get_tasting gives it to the host at any time and to a taster who shares it, as their own share, once every wine is revealed/);
  expect(tool('update_tasting').inputSchema.confirm.description).toContain('drop_left_shares');
  for (const words of [tool('update_tasting').description, instructionsNow()]) {
    expect(words).toMatch(/Cellarion moves no money: never offer to collect, request, send or link a payment/);
    expect(words).toMatch(/mark someone paid only on the user's word/);
    expect(words).toMatch(/never tell another taster who has or has not paid/);
    expect(words).toMatch(/never state the cost where a taster could read it/);
  }
});
