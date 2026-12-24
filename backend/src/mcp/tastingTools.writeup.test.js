/**
 * MCP publish_tasting_writeup, and what the tasting tools show of a write-up —
 * the wiring onto services/tastingWriteupOps (whose rules are covered in
 * services/tastingWriteupOps.mongo.test.js): the flag, the user's yes before
 * any word goes public, and the names the answer goes by. The trail is
 * tastingTools.trail.test.js, the fields other people wrote tastingTools.test.js.
 */
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn(async () => null) }));
jest.mock('../services/tastingWriteupOps', () => ({ setWriteup: jest.fn() }));
jest.mock('../services/tastingView', () => ({ getView: jest.fn(), viewOf: jest.fn(), listTastings: jest.fn() }));

const { z } = require('zod');
const { setWriteup } = require('../services/tastingWriteupOps');
const views = require('../services/tastingView');
const featureFlags = require('../config/featureFlags');
const { LIMITS } = require('../config/tastings');
require('./tools/tastingWriteup');
const { allTools, toolsForScopes } = require('./registry');
const { INSTRUCTIONS, instructionsNow } = require('./instructions');
const { REFUSE } = require('../services/tastingShared');

const T = '0123456789abcdef01234567';
const LINK = 'LINKLINKLINKLINKLINKLI';
const CTX = { user: { id: 'u1' }, req: { user: { id: 'u1' } }, scopes: ['read', 'write'] };
const tool = (name) => allTools().find((t) => t.name === name);
const call = async (args, name = 'publish_tasting_writeup') => JSON.parse((await tool(name).handler({ tasting_id: T, ...args }, CTX)).content[0].text);

const PAGE = {
  name: 'Friday flight', date: '2026-11-20T19:00:00.000Z', mode: 'blind', method: 'score', scale: '100', text: 'C was the surprise.',
  wines: [
    { letter: 'A', flight: null, name: 'Barolo', producer: 'Brovia', vintage: '2016', wineId: 'c'.repeat(24), rank: 1, average: 91, count: 4, mostDivisive: true },
    { letter: 'B', flight: null, name: 'Mystery', producer: '', vintage: '', wineId: null, rank: null, average: null, count: 0, mostDivisive: false },
  ],
};
/** A closed tasting as its host sees it, with that write-up; `mine` false for one of the tasters. */
const view = (writeup, { mine = true } = {}) => ({
  id: T, name: 'Friday flight', status: 'closed', mode: 'blind', host: { name: 'Hanna' }, guessFields: [], counts: { wines: 2, tasters: 3 }, tasters: [], flight: null, glasses: [],
  me: { role: mine ? 'host' : 'taster', state: 'joined', scale: '100', holdsKey: false }, can: { writeup: mine, publish: mine && !writeup?.published, delete: mine }, prompts: { notes: false },
  writeup,
});
const hosted = (over = {}) => view({ text: 'C was the surprise.', published: true, token: LINK, publishedAt: 'P', editedAt: 'E', takenDown: false, page: PAGE, ...over });

beforeEach(() => {
  jest.clearAllMocks();
  featureFlags.set({ tastings: { state: 'beta' } });
  setWriteup.mockResolvedValue({ tasting: { _id: T }, changed: ['text', 'published'] });
  views.viewOf.mockResolvedValue(hosted());
});

test('it is a write tool of the tastings flag, named in the instructions while the flag is on', async () => {
  expect(tool('publish_tasting_writeup')).toMatchObject({ scope: 'write', feature: 'tastings', annotations: { readOnlyHint: false, destructiveHint: true } });
  expect(instructionsNow()).toMatch(/publish_tasting_writeup \[host, a closed tasting\][^.]*confirm:true/);
  featureFlags.set({});
  expect(toolsForScopes(['read', 'write']).map((t) => t.name)).not.toContain('publish_tasting_writeup');
  expect(instructionsNow()).not.toContain('publish_tasting_writeup');
  expect(INSTRUCTIONS).toContain('publish_tasting_writeup');
  expect((await call({ text: 'x', publish: true, confirm: true })).error.code).toBe('unavailable');
  expect(setWriteup).not.toHaveBeenCalled();
});

test('publishing needs the user\'s yes, to the very text that is sent: without either nothing runs', async () => {
  for (const args of [{ publish: true }, { text: 'x', publish: true }, { text: 'x', publish: true, confirm: false }]) {
    const res = await call(args);
    expect([args, res.error.code]).toEqual([args, 'invalid_input']);
    expect(res.error.message).toMatch(/needs confirm:true.*Nothing of this call was applied/);
  }
  expect((await call({ publish: true, confirm: true })).error.message).toMatch(/Send text along with publish:true/);
  expect((await call({ confirm: true })).error.message).toMatch(/Pass text, publish, or both/);
  expect(setWriteup).not.toHaveBeenCalled();

  await call({ text: 'x', publish: true, confirm: true });
  await call({ text: null, publish: true, confirm: true });
  // Neither says which text it replaces: then they know of none.
  expect(setWriteup.mock.calls.map(([op, id, change]) => [op, id, change])).toEqual([
    [{ req: CTX.req, via: 'mcp' }, T, { text: 'x', published: true, shown: { editedAt: null } }], [{ req: CTX.req, via: 'mcp' }, T, { text: null, published: true, shown: { editedAt: null } }],
  ]);
});

test('a text replaces the one the user has read and no other: without its edited_at, or with an older one, nothing is saved', async () => {
  setWriteup.mockResolvedValue({ ...REFUSE.changed(), why: 'text' });
  const res = await call({ text: 'New words' });
  expect(res.error).toMatchObject({ code: 'conflict', message: expect.stringMatching(/another text.*get_tasting.*edited_at.*Nothing was saved/) });
  expect(res.error.message).not.toMatch(/public at once/);
  expect((await call({ text: 'New words', edited_at: '2026-11-22T10:00:00.000Z', publish: true, confirm: true })).error.message).toBe(res.error.message);
  expect(setWriteup).toHaveBeenLastCalledWith(expect.anything(), T, { text: 'New words', published: true, shown: { editedAt: '2026-11-22T10:00:00.000Z' } });
  // To take a page down replaces nothing.
  await call({ publish: false });
  expect(setWriteup).toHaveBeenLastCalledWith(expect.anything(), T, { text: undefined, published: false, shown: { published: false } });
  expect(tool('publish_tasting_writeup').description).toMatch(/not kept.*edited_at/);
});

test('a text that would be public at once, because the page is published, needs that yes too', async () => {
  setWriteup.mockResolvedValue(REFUSE.changed());
  const res = await call({ text: 'New words' });
  expect(setWriteup).toHaveBeenLastCalledWith(expect.anything(), T, { text: 'New words', published: undefined, shown: { published: false, editedAt: null } });
  expect(res.error).toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/public at once.*confirm:true.*Nothing was saved/) });
  // With the yes a refusal is what the service says.
  expect((await call({ text: 'New words', confirm: true })).error.code).toBe('conflict');
  expect(setWriteup).toHaveBeenLastCalledWith(expect.anything(), T, { text: 'New words', published: undefined, shown: { editedAt: null } });
});

test('taking a page down ends its link for good, so it asks first, in what that means; where there is no page there is nothing to ask', async () => {
  // What the service says of a page the caller did not know of, or did not say so.
  setWriteup.mockResolvedValue({ ...REFUSE.changed(), why: 'published' });
  for (const args of [{ publish: false }, { publish: false, text: 'New words' }]) {
    const res = await call(args);
    expect(res.error).toMatchObject({ code: 'invalid_input', message: expect.stringMatching(/link.*never work again.*confirm:true.*Nothing was changed/) });
  }
  expect(setWriteup).toHaveBeenLastCalledWith(expect.anything(), T, { text: 'New words', published: false, shown: { published: false, editedAt: null } });
  setWriteup.mockResolvedValue({ tasting: { _id: T }, changed: ['published'] });
  expect((await call({ publish: false, confirm: true })).error).toBeUndefined();
  expect(setWriteup).toHaveBeenLastCalledWith(expect.anything(), T, { text: undefined, published: false });
  setWriteup.mockResolvedValue({ tasting: { _id: T }, changed: [] });
  expect((await call({ publish: false })).error).toBeUndefined();
  const { description, inputSchema } = tool('publish_tasting_writeup');
  expect(description).toMatch(/publish:false takes the page down[^.]*needs confirm:true/);
  expect(inputSchema.confirm.description).toMatch(/publish:false while it is published/);
  expect(instructionsNow()).toMatch(/publish_tasting_writeup[^.]*with confirm:true[^.]*\. Taking the page down needs confirm:true too/);
});

test('its description says that an evening of a group may be called after the group, since its name is on the page', () => {
  expect(tool('publish_tasting_writeup').description).toMatch(/tasting's name[^.]*one started from a tasting group without a name of its own is called after the group/);
});

test('it answers with the link for the user to pass on, the page as it is public, and what changed', async () => {
  const { data, summary } = await call({ text: 'C was the surprise.', publish: true, confirm: true });
  expect(summary).toMatch(/published: give the user its url/);
  expect(data).toMatchObject({ tasting_id: T, applied: ['text', 'published'], allowed: ['writeup', 'delete'] });
  expect(data.writeup).toEqual({
    published: true, url: `https://cellarion.app/tastings/writeup/${LINK}`, published_at: 'P', text: 'C was the surprise.', edited_at: 'E', taken_down: false,
    page: {
      ...PAGE,
      wines: [
        { letter: 'A', rank: 1, wine: 'Brovia — Barolo', vintage: '2016', wine_id: 'c'.repeat(24), average: 91, scores_counted: 4, most_divisive: true },
        { letter: 'B', rank: null, wine: 'Mystery', vintage: null, wine_id: null, average: null, scores_counted: 0, most_divisive: false },
      ],
    },
  });
  views.viewOf.mockResolvedValue(hosted({ published: false, token: null, publishedAt: null }));
  expect((await call({ text: 'x' })).data.writeup).toMatchObject({ published: false, url: null });
});

test('a wine from a faulty bottle is said to be one on the page, and has no figure an assistant could tell', async () => {
  const corked = { letter: 'C', flight: null, name: 'Corked', producer: 'Somebody', vintage: '2015', wineId: null, faulty: true, rank: null, average: null, count: null, mostDivisive: false };
  views.viewOf.mockResolvedValue(hosted({ page: { ...PAGE, wines: [...PAGE.wines, corked] } }));
  const { wines } = (await call({ text: 'x' })).data.writeup.page;
  expect(wines.map((row) => [row.letter, row.faulty])).toEqual([['A', undefined], ['B', undefined], ['C', true]]);
  expect(wines[2]).toEqual({ letter: 'C', faulty: true, rank: null, wine: 'Somebody — Corked', vintage: '2015', wine_id: null, average: null, scores_counted: null, most_divisive: false });
  expect(tool('publish_tasting_writeup').description).toMatch(/one from a faulty bottle last, said to be so and without a figure/);
});

test('get_tasting: the host gets the draft and the page it would make, a taster the published text, marked as somebody else\'s words, or nothing', async () => {
  views.getView.mockResolvedValue({ view: hosted({ published: false, token: null, publishedAt: null, takenDown: true }) });
  const host = await call({}, 'get_tasting');
  expect(host.data.writeup).toMatchObject({ published: false, url: null, taken_down: true, text: 'C was the surprise.', page: { name: 'Friday flight' } });

  views.getView.mockResolvedValue({ view: view({ published: true, token: LINK, publishedAt: 'P', text: 'C was the surprise.' }, { mine: false }) });
  const taster = await call({}, 'get_tasting');
  expect(taster.data.writeup).toEqual({ published: true, url: `https://cellarion.app/tastings/writeup/${LINK}`, published_at: 'P', text: 'C was the surprise.' });
  expect(taster.written_by_others).toEqual(expect.arrayContaining(['writeup.text', 'writeup.page']));

  views.getView.mockResolvedValue({ view: view(null, { mine: false }) });
  expect('writeup' in (await call({}, 'get_tasting')).data).toBe(false);
});

test('list_tastings says which tastings have a page', async () => {
  const row = { id: T, name: 'Friday flight', date: null, place: '', status: 'closed', mode: 'blind', host: { name: 'Hanna' }, role: 'taster', state: 'joined', wines: 2, tasters: 3 };
  views.listTastings.mockResolvedValue({ tastings: [{ ...row, published: true }, row], truncated: false });
  expect((await call({}, 'list_tastings')).data.map((one) => one.published)).toEqual([true, undefined]);
});

test('its text takes as much as the screen does, and its description says who can read the page and that it names nobody', () => {
  const schema = z.object(tool('publish_tasting_writeup').inputSchema);
  expect(schema.safeParse({ tasting_id: T, text: 'x'.repeat(LIMITS.writeup) }).success).toBe(true);
  expect(schema.safeParse({ tasting_id: T, text: 'x'.repeat(LIMITS.writeup + 1) }).success).toBe(false);
  const { description } = tool('publish_tasting_writeup');
  for (const said of [/anyone who has its link can read/, /it adds no taster's name, score or note/, /confirm:true after the user has read the text/, /post it nowhere yourself/, /name no other person in the text unless the user says that person agreed/]) {
    expect(description).toMatch(said);
  }
});
