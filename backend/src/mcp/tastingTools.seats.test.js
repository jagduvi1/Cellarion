/**
 * The seats and the waiting list in the MCP tasting tools: the setting, giving
 * a seat, what a yes is answered with where every seat is taken, and what each
 * result says of the line. The rules are the services'
 * (services/tastingSeats.mongo.test.js), and who may read what is the view's
 * (services/tastingSeatsView.test.js).
 */
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn() })); // the trail: tastingTools.trail.test.js
jest.mock('../services/tastingSeats', () => ({ seatTaster: jest.fn() }));
jest.mock('../services/tastingView', () => ({ getView: jest.fn(), viewOf: jest.fn(), listTastings: jest.fn() }));
jest.mock('../services/tastingPeopleOps', () => ({ removeTaster: jest.fn(), setHelper: jest.fn(), respondToInvitation: jest.fn(), joinAsMember: jest.fn() }));
jest.mock('../services/tastingOps', () => ({ createTasting: jest.fn(), updateTasting: jest.fn(), startTasting: jest.fn() }));

const { z } = require('zod');
const { seatTaster } = require('../services/tastingSeats');
const { removeTaster, setHelper, respondToInvitation, joinAsMember } = require('../services/tastingPeopleOps');
const { createTasting, updateTasting, startTasting } = require('../services/tastingOps');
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
const [ME, LEA, GUS] = [1, 2, 3].map((n) => `bbbbbbbbbbbbbbbbbbbbbbb${n}`);
const stored = { tasting: { _id: T } };
const update = async (args) => parse(await tool('update_tasting').handler({ tasting_id: T, ...args }, CTX));

const person = (id, name, over = {}) => ({ id, name, role: 'taster', state: 'joined', guest: false, me: false, ...over });
/** The host's view of a planned tasting for two: the host, a guest who has a seat from the line, and Lea waiting. */
const view = (extra = {}) => ({
  id: T, name: 'Friday flight', date: null, place: '', theme: '', mode: 'blind', keyHolder: 'host', scale: '100', ownScale: false,
  revealStep: 'end', guessFields: [], currency: null, leaderboard: null, seats: 2, status: 'planned', version: 4, host: { name: 'Hanna' },
  me: { tasterId: ME, role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: false, place: null, offer: null },
  can: { edit: true, seat: true }, counts: { wines: 1, flights: 1, tasters: 2, waiting: 1, revealed: 0 },
  tasters: [person(ME, 'Hanna', { role: 'host', me: true }), person(GUS, 'Gus', { guest: true, waited: true }), person(LEA, 'Lea', { state: 'waiting', place: 1 })],
  flight: null, glasses: null, card: null, join: null, prompts: { notes: false, notesSaved: false }, guestsDeletedAt: null,
  ...extra,
});
/** The same tasting as Lea reads it from the line. */
const waitingView = () => view({
  me: { tasterId: LEA, role: 'taster', state: 'waiting', guest: false, name: 'Lea', scale: '100', holdsKey: false, place: 1, offer: null },
  can: { leave: true }, counts: { wines: 1, flights: 1, tasters: 2, revealed: 0 },
  tasters: [person(ME, 'Hanna', { role: 'host' }), person(LEA, 'Lea', { state: 'waiting', me: true })],
});

beforeEach(() => {
  jest.clearAllMocks();
  featureFlags.set({ tastings: { state: 'beta' } });
  views.getView.mockResolvedValue({ view: view() });
  views.viewOf.mockResolvedValue(view());
  updateTasting.mockResolvedValue({ ...stored, changed: ['seats'] });
  seatTaster.mockResolvedValue(stored);
});

describe('the number of seats', () => {
  test('is a setting of create_tasting and update_tasting, a number or null for none', async () => {
    createTasting.mockResolvedValue({ ...stored, skipped: [] });
    await tool('create_tasting').handler({ name: 'Friday flight', seats: 10 }, CTX);
    expect(createTasting).toHaveBeenCalledWith(expect.anything(), { name: 'Friday flight', seats: 10 });
    const full = view({ counts: { ...view().counts, waiting: 0 } });
    views.getView.mockResolvedValue({ view: full });
    for (const seats of [10, null]) expect((await update({ seats })).data.applied).toEqual({ settings: ['seats'] });
    expect(updateTasting.mock.calls.map(([, , settings]) => settings)).toEqual([{ seats: 10 }, { seats: null }]);
    for (const name of ['create_tasting', 'update_tasting']) {
      const { seats } = tool(name).inputSchema;
      expect([1, LIMITS.tasters, null, undefined].every((value) => seats.safeParse(value).success)).toBe(true);
      for (const wrong of [0, LIMITS.tasters + 1, 2.5, '12']) expect(seats.safeParse(wrong).success).toBe(false);
    }
  });

  test('more of them, or none, while people wait asks first: who gets a seat is not put back in the line', async () => {
    for (const seats of [3, null]) {
      const asked = await update({ seats });
      expect(asked.error).toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/^seats \(people are waiting.*cannot be undone and needs confirm:true.*Nothing of this call was applied/) });
    }
    expect(updateTasting).not.toHaveBeenCalled();
    updateTasting.mockResolvedValue({ ...stored, changed: ['seats'], seated: 1 });
    expect((await update({ seats: 3, confirm: true })).data.applied).toEqual({ settings: ['seats'], tasters_seated: 1 });
    // Fewer, or the number there is, seats nobody.
    updateTasting.mockResolvedValue({ ...stored, changed: [] });
    for (const seats of [1, 2]) expect((await update({ seats })).data.applied).toEqual({ settings: [] });
  });
});

describe('whom a number of seats gives one', () => {
  const table = (over = {}) => view({
    seats: 3,
    counts: { ...view().counts, tasters: 2, waiting: 2 },
    tasters: [person(ME, 'Hanna', { role: 'host', me: true }), person(LEA, 'Lea', { state: 'waiting', place: 2 }), person(GUS, 'Gus', { state: 'waiting', place: 1, guest: true })],
    ...over,
  });
  const shown = () => updateTasting.mock.calls.map(([, , settings, options]) => [settings.seats, options]);

  test('fewer give nobody one, also while a seat is free: nothing to ask first', async () => {
    views.getView.mockResolvedValue({ view: table({ seats: 4 }) });
    expect((await update({ seats: 3 })).data.applied).toEqual({ settings: ['seats'] });
    expect(shown()).toEqual([[3, { shown: { seated: [] } }]]);
  });

  test('more give one to the first in line, and the ones the user said yes to go along, so nobody else is seated by it', async () => {
    views.getView.mockResolvedValue({ view: table({ seats: 2 }) });
    await update({ seats: 3, confirm: true });
    await update({ seats: null, confirm: true });
    expect(shown()).toEqual([[3, { shown: { seated: [GUS] } }], [null, { shown: { seated: [GUS, LEA] } }]]);
    // Somebody lined up since the look, and is not seated: the user is asked again.
    updateTasting.mockResolvedValue(REFUSE.changed());
    expect((await update({ seats: null, confirm: true })).error.code).toBe('conflict');
  });
});

describe('seat_taster_ids', () => {
  test('gives each a seat, after a removal and before the helper and the start, and says how many', async () => {
    const order = [];
    const done = (name, result = stored) => async () => { order.push(name); return result; };
    removeTaster.mockImplementation(done('remove'));
    seatTaster.mockImplementationOnce(done('seat')).mockImplementationOnce(done('seat', { ...stored, already: true }));
    setHelper.mockImplementation(done('helper'));
    startTasting.mockImplementation(done('start'));
    const res = await update({ start: true, helper_taster_id: LEA, seat_taster_ids: [LEA, GUS], remove_taster_ids: [ME], confirm: true });
    expect(order).toEqual(['remove', 'seat', 'seat', 'helper', 'start']);
    expect(seatTaster).toHaveBeenCalledWith({ req: CTX.req, via: 'mcp' }, T, LEA);
    expect(res.data.applied).toMatchObject({ tasters_removed: 1, tasters_seated: 1, already_seated: 1 });
  });

  test('needs the user\'s yes, and a seat that could not be given stops the call and says what was done before', async () => {
    const asked = await update({ seat_taster_ids: [LEA] });
    expect(asked.error.message).toMatch(/^seat_taster_ids cannot be undone and needs confirm:true/);
    expect(seatTaster).not.toHaveBeenCalled();
    seatTaster.mockResolvedValue(REFUSE.changed());
    const failed = await update({ seats: 1, seat_taster_ids: [LEA], confirm: true });
    expect(failed.error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/already applied: \{"settings":\["seats"\]\}/) });
    for (const words of [tool('update_tasting').description, tool('update_tasting').inputSchema.confirm.description, instructionsNow()]) expect(words).toContain('seat_taster_ids');
    expect(instructionsNow()).toMatch(/needs confirm:true after the user said yes to exactly that, [^.]*seating people who wait, one by one \(seat_taster_ids\) or by raising seats, since nobody is put back on the waiting list/);
    expect(z.object(tool('update_tasting').inputSchema).safeParse({ tasting_id: T, seat_taster_ids: ['Lea'] }).success).toBe(false);
  });
});

describe('what a result says of the line', () => {
  test('the host: how many wait, who, in which place, and who has their seat from there', async () => {
    const { data } = parse(await tool('get_tasting').handler({ tasting_id: T }, CTX));
    expect(data.seats).toEqual({ limit: 2, taken: 2, waiting: 1 });
    expect(data.allowed).toContain('seat');
    expect(data.tasters).toEqual([
      expect.not.objectContaining({ from_waiting_list: expect.anything() }),
      { taster_id: GUS, name: 'Gus', role: 'taster', state: 'joined', guest: true, me: false, from_waiting_list: true },
      { taster_id: LEA, name: 'Lea', role: 'taster', state: 'waiting', guest: false, me: false, waiting_place: 1 },
    ]);
    expect(data.me).not.toHaveProperty('waiting_place');
  });

  test('"am I in?": somebody who waits reads their place, and that they do', async () => {
    views.getView.mockResolvedValue({ view: waitingView() });
    const { data } = parse(await tool('get_tasting').handler({ tasting_id: T }, CTX));
    expect(data.me).toMatchObject({ state: 'waiting', waiting_place: 1 });
    expect(data.seats).toEqual({ limit: 2, taken: 2 });
    views.listTastings.mockResolvedValue({ tastings: [
      { id: T, name: 'Friday flight', date: null, place: 'At home', status: 'planned', mode: 'blind', host: { name: 'Hanna' }, role: 'taster', state: 'waiting', seats: 2, waitingPlace: 1, offer: null, wines: 1, tasters: 2 },
    ], truncated: false });
    expect(parse(await tool('list_tastings').handler({}, CTX)).data).toEqual([expect.objectContaining({ state: 'waiting', waiting_place: 1, place: 'At home' })]);
  });

  test('an invitation: what a yes gets', async () => {
    views.getView.mockResolvedValue({ view: view({ me: { ...waitingView().me, state: 'invited', place: null, offer: 'waiting' } }) });
    expect(parse(await tool('get_tasting').handler({ tasting_id: T }, CTX)).data.me.offer).toBe('waiting');
  });
});

describe('respond_to_tasting', () => {
  test('a yes that became a place in the line is said with its number, said now or before', async () => {
    views.viewOf.mockResolvedValue(waitingView());
    respondToInvitation.mockResolvedValue({ ...stored, waiting: true });
    joinAsMember.mockResolvedValue({ ...stored, waiting: true, already: true });
    for (const args of [{ tasting_id: T, action: 'accept' }, { join_code: 'a'.repeat(22) }]) {
      const res = parse(await tool('respond_to_tasting').handler(args, CTX));
      expect(res.summary).toBe('On the waiting list of "Friday flight", number 1');
      expect(res.data.me).toMatchObject({ state: 'waiting', waiting_place: 1 });
    }
  });

  test('a yes that got a seat reads as before', async () => {
    views.viewOf.mockResolvedValue(view({ me: { ...waitingView().me, state: 'joined', place: null } }));
    respondToInvitation.mockResolvedValue({ ...stored, waiting: false });
    expect(parse(await tool('respond_to_tasting').handler({ tasting_id: T, action: 'accept' }, CTX)).summary).toBe('Joined "Friday flight"');
  });
});
