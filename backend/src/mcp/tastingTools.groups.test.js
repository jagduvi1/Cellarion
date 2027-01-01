/**
 * MCP tasting-group tools — the wiring onto the group services (whose rules are
 * covered in services/tastingGroupOps.mongo.test.js and
 * services/tastingGroupView.test.js): the feature flag, the tools' own field
 * names, save_tasting_group doing several changes in one call, the confirms,
 * what a tasting tool does with a group, and which fields of a result hold
 * other people's text. The trail is tastingTools.trail.test.js.
 */
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn(async () => null) }));
jest.mock('../services/tastingOps', () => ({
  createTasting: jest.fn(), updateTasting: jest.fn(), addWines: jest.fn(), removeWine: jest.fn(), arrangeWines: jest.fn(), setWineAnswer: jest.fn(),
  startTasting: jest.fn(), revealWines: jest.fn(), closeTasting: jest.fn(), deleteTasting: jest.fn(),
}));
jest.mock('../services/tastingPeopleOps', () => ({ memberIdsByUsername: jest.fn(), leaveTasting: jest.fn(), respondToInvitation: jest.fn() }));
jest.mock('../services/tastingGroupOps', () => ({
  createGroup: jest.fn(), renameGroup: jest.fn(), deleteGroup: jest.fn(), inviteToGroup: jest.fn(), respondToGroupInvitation: jest.fn(), removeGroupMember: jest.fn(),
  leaveGroup: jest.fn(), handOverGroup: jest.fn(), removeTastingFromGroup: jest.fn(), setTastingGroup: jest.fn(),
}));
jest.mock('../services/tastingGroupSeat', () => ({ takeGroupSeat: jest.fn() }));
jest.mock('../services/tastingGroupView', () => ({ getGroupView: jest.fn(), viewOfGroup: jest.fn(), listGroups: jest.fn() }));
jest.mock('../services/tastingView', () => ({ getView: jest.fn(), viewOf: jest.fn(), listTastings: jest.fn() }));

const { z } = require('zod');
const ops = require('../services/tastingOps');
const people = require('../services/tastingPeopleOps');
const groups = require('../services/tastingGroupOps');
const { takeGroupSeat } = require('../services/tastingGroupSeat');
const groupViews = require('../services/tastingGroupView');
const views = require('../services/tastingView');
const featureFlags = require('../config/featureFlags');
const { LIMITS } = require('../config/tastings');
require('./tools/tastingGroups');
const { allTools, toolsForScopes } = require('./registry');
const { INSTRUCTIONS, instructionsNow } = require('./instructions');
const { REFUSE } = require('../services/tastingShared');

const TOOLS = ['list_tasting_groups', 'get_tasting_group', 'save_tasting_group', 'respond_to_tasting_group'];
const READS = TOOLS.slice(0, 2);
const G = 'fedcba9876543210fedcba98';
const T = '0123456789abcdef01234567';
const [M_HANNA, M_BEN, U_OLLE] = ['bbbbbbbbbbbbbbbbbbbbbbb1', 'bbbbbbbbbbbbbbbbbbbbbbb2', 'aaaaaaaaaaaaaaaaaaaaaaa9'];
const CTX = { user: { id: 'u1' }, req: { user: { id: 'u1' } }, scopes: ['read', 'write'] };
const tool = (name) => allTools().find((t) => t.name === name);
const call = async (name, args = {}) => JSON.parse((await tool(name).handler(args, CTX)).content[0].text);
const nothingChanged = () => { for (const fn of [...Object.values(groups), takeGroupSeat, ops.createTasting]) expect(fn).not.toHaveBeenCalled(); };

/** The organiser's page of a group, as services/tastingGroupView hands it out. */
const page = (over = {}) => ({
  id: G, name: 'Tuesday Club', owner: { name: 'Hanna' }, counts: { members: 2, tastings: 2 }, me: { memberId: M_HANNA, state: 'joined' },
  can: { startTasting: true, leave: false, rename: true, invite: true }, nextName: 'Tuesday Club 3',
  members: [
    { id: M_HANNA, name: 'Hanna', state: 'joined', owner: true, me: true, tastings: 2, hosted: 2, userId: 'u1' },
    { id: M_BEN, name: 'Ben', state: 'invited', owner: false, me: false, userId: 'u2' },
  ],
  history: {
    page: 1, pages: 2,
    rows: [
      { id: T, name: 'Tonight', date: null, status: 'running', mode: 'blind', method: 'score', host: { name: 'Hanna' }, wines: 5, tasters: 4, mine: null, canJoin: true, offer: 'waiting', winners: [] },
      { id: T, name: 'Barolo night', date: null, status: 'closed', mode: 'blind', method: 'score', host: null, wines: 5, tasters: 4, mine: 'joined', canJoin: false, winners: [{ wine: { name: 'Barolo', producer: 'Brovia', vintage: '2016', wineId: null }, average: 92.5, scale: '100' }] },
      { id: T, name: 'Ranked', date: null, status: 'closed', mode: 'open', method: 'rank', host: null, wines: 6, tasters: 4, mine: null, canJoin: false, winners: [{ wine: { name: 'Chablis', producer: '', vintage: '' }, average: 1.5, scale: null, flight: 2 }] },
    ],
  },
  best: [{ wine: { name: 'Barolo', producer: 'Brovia', vintage: '2016' }, average: 92.5, scale: '100', scores: 4, tasting: { name: 'Barolo night', date: null } }],
  guessers: [{ memberId: M_HANNA, name: 'Hanna', me: true, points: 30, of: 40, tastings: 1 }],
  candidates: [{ userId: U_OLLE, name: 'Olle' }],
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  featureFlags.set({ tastings: { state: 'beta' } });
  groupViews.getGroupView.mockResolvedValue({ view: page() });
  groupViews.viewOfGroup.mockResolvedValue(page());
  people.memberIdsByUsername.mockResolvedValue({ ids: [], unknown: [], usernames: {} });
  for (const fn of Object.values(groups)) fn.mockResolvedValue({ group: { _id: G }, invited: 0, skipped: [] });
});

describe('where the tools are', () => {
  test('reads are read-scoped, changes write-scoped, and each belongs to the tastings flag and is named in the instructions', () => {
    for (const name of TOOLS) {
      expect([name, tool(name).feature, tool(name).scope, tool(name).annotations.readOnlyHint]).toEqual([name, 'tastings', READS.includes(name) ? 'read' : 'write', READS.includes(name)]);
      expect(INSTRUCTIONS).toContain(name);
    }
    expect(toolsForScopes(['read']).map((t) => t.name).filter((name) => TOOLS.includes(name)).sort()).toEqual([...READS].sort());
  });

  test('while the flag is off none of them is there or runs, and a session is not told about them', async () => {
    featureFlags.set({});
    for (const name of TOOLS) {
      expect(toolsForScopes(['read', 'write']).map((t) => t.name)).not.toContain(name);
      expect(instructionsNow()).not.toContain(name);
      expect((await call(name, { group_id: G, name: 'x', action: 'accept' })).error.code).toBe('unavailable');
    }
    nothingChanged();
  });

  test('the instructions say that a group opens no tasting, that starting one invites everybody, and that an invitation is the user\'s to accept', () => {
    expect(INSTRUCTIONS).toMatch(/a group opens no tasting the user was not in/);
    expect(INSTRUCTIONS).toMatch(/create_tasting with group_id starts its next evening[^.]*invites every member at once: get the date, the place and the user's yes first/);
    expect(INSTRUCTIONS).toMatch(/an invitation is the user's to accept, so tell them first what the members see of each other/);
  });
});

describe('reading a group', () => {
  test('list_tasting_groups: each with the user\'s state in it', async () => {
    groupViews.listGroups.mockResolvedValue({ groups: [{ id: G, name: 'Tuesday Club', owner: { name: 'Hanna' }, state: 'invited', members: 4, tastings: 2, last: null }], truncated: false });
    const res = await call('list_tasting_groups');
    expect(res.data).toEqual([{ group_id: G, name: 'Tuesday Club', organiser: 'Hanna', state: 'invited', members: 4, tastings: 2, last_tasting: null }]);
    expect(res.written_by_others).toEqual(['name', 'organiser']);
  });

  test('get_tasting_group: the page in the tools\' own names, a rank never as a score, and its history page by page', async () => {
    const res = await call('get_tasting_group', { group_id: G, page: 1 });
    expect(groupViews.getGroupView).toHaveBeenCalledWith('u1', G, { page: 1 });
    expect(res.page).toEqual({ page: 1, pages: 2 });
    expect(res.data).toMatchObject({
      group_id: G, name: 'Tuesday Club', organiser: 'Hanna', me: { member_id: M_HANNA, state: 'joined' }, allowed: ['startTasting', 'rename', 'invite'], next_name: 'Tuesday Club 3',
      members: [{ member_id: M_HANNA, name: 'Hanna', state: 'joined', organiser: true, me: true, tastings: 2, hosted: 2 }, { member_id: M_BEN, name: 'Ben', state: 'invited' }],
      can_be_invited: [{ user_id: U_OLLE, name: 'Olle' }],
      best_wines: [{ wine: 'Brovia — Barolo', vintage: '2016', average: 92.5, scale: '100', scores_counted: 4, tasting: 'Barolo night' }],
      guess_record: [{ member_id: M_HANNA, name: 'Hanna', me: true, points: 30, of: 40, tastings: 1 }],
    });
    expect(res.data.history.map((row) => [row.tasting_id, row.my_state, row.can_join, row.winners])).toEqual([
      [T, null, true, []],
      [T, 'joined', false, [{ wine: 'Brovia — Barolo', vintage: '2016', average: 92.5, scale: '100' }]],
      [T, null, false, [{ wine: 'Chablis', vintage: null, average_rank: 1.5, flight: 2 }]],
    ]);
  });

  test('its description says who is in guess_record: also who only scored, and not for what they did not guess at', () => {
    const { description } = tool('get_tasting_group');
    expect(description).toMatch(/out of what they could earn \(of\), in the tastings they entered anything in, the best share first/);
    expect(description).toMatch(/one they held the key of while others tasted, and a bottle they brought, do not count/);
  });

  test('somebody who has not accepted is told what the page tells them, and a group that is not theirs is not found', async () => {
    groupViews.getGroupView.mockResolvedValueOnce({ view: { id: G, name: 'Tuesday Club', owner: { name: 'Hanna' }, counts: { members: 2, tastings: 2 }, me: { memberId: M_BEN, state: 'invited' }, can: { respond: true, decline: true } } });
    const res = await call('get_tasting_group', { group_id: G });
    expect(res.data).toEqual({ group_id: G, name: 'Tuesday Club', organiser: 'Hanna', me: { member_id: M_BEN, state: 'invited' }, allowed: ['respond', 'decline'], counts: { members: 2, tastings: 2 } });
    expect(res).not.toHaveProperty('page');
    groupViews.getGroupView.mockResolvedValueOnce(REFUSE.groupNotFound());
    expect((await call('get_tasting_group', { group_id: G })).error.code).toBe('not_found');
  });

  test('written_by_others names every field of it that holds other people\'s text', async () => {
    const mark = (node) => {
      if (typeof node === 'string') return `THEIRS ${node}`;
      if (Array.isArray(node)) return node.map(mark);
      return node && typeof node === 'object' ? Object.fromEntries(Object.entries(node).map(([key, value]) => [key, ['name', 'nextName', 'producer'].includes(key) || typeof value === 'object' ? mark(value) : value])) : node;
    };
    groupViews.getGroupView.mockResolvedValue({ view: mark(page()) });
    const res = await call('get_tasting_group', { group_id: G });
    const found = new Set();
    const walk = (node, path) => {
      if (typeof node === 'string') { if (node.includes('THEIRS')) found.add(path.join('.')); } else if (Array.isArray(node)) node.forEach((item) => walk(item, path));
      else if (node && typeof node === 'object') for (const [key, value] of Object.entries(node)) walk(value, [...path, key]);
    };
    walk(res.data, []);
    expect([...found].sort()).toEqual([...res.written_by_others].sort());
  });
});

describe('save_tasting_group', () => {
  test('makes a group by name or of a tasting, and invites more people in the same call', async () => {
    people.memberIdsByUsername.mockResolvedValue({ ids: ['u7'], unknown: ['nobody'], usernames: { u7: 'dan' } });
    groups.createGroup.mockResolvedValue({ group: { _id: G }, invited: 4, skipped: [] });
    groups.inviteToGroup.mockResolvedValue({ group: { _id: G }, invited: 1, skipped: [{ id: 'u7', reason: 'declined' }] });
    const res = await call('save_tasting_group', { from_tasting_id: T, name: 'Tuesday Club', invite_usernames: ['dan', 'nobody'], invite_user_ids: [U_OLLE.toUpperCase()] });
    expect(groups.createGroup).toHaveBeenCalledWith({ req: CTX.req, via: 'mcp' }, { name: 'Tuesday Club', fromTasting: T });
    // Of the two only Dan was named by his username.
    expect(groups.inviteToGroup).toHaveBeenCalledWith(expect.anything(), G, ['u7', U_OLLE], { byUsername: ['u7'] });
    expect(res.data).toMatchObject({ group_id: G, applied: { created: true, invited: { invited: 5, skipped: [{ username: 'dan', reason: 'declined' }], unknown_usernames: ['nobody'] } } });
    expect((await call('save_tasting_group', {})).error.code).toBe('invalid_input');
  });

  test('applies its steps in the order it says, and a step that fails says what was applied before it', async () => {
    const order = [];
    for (const [name, fn] of Object.entries(groups)) fn.mockImplementation(async () => { order.push(name); return name === 'deleteGroup' ? { deleted: true } : { group: { _id: G }, invited: 1, skipped: [] }; });
    const all = { group_id: G, delete: true, make_organiser_member_id: M_BEN, remove_tasting_ids: [T], remove_member_ids: [M_BEN], invite_user_ids: [U_OLLE], name: 'New', confirm: true };
    expect((await call('save_tasting_group', all)).data).toMatchObject({ group_id: G, deleted: true });
    expect(order).toEqual(['renameGroup', 'inviteToGroup', 'removeGroupMember', 'removeTastingFromGroup', 'handOverGroup', 'deleteGroup']);

    groups.removeGroupMember.mockResolvedValue(REFUSE.groupChanged());
    const failed = await call('save_tasting_group', all);
    expect(failed.error).toEqual({ code: 'conflict', message: expect.stringMatching(/already applied: \{"name":"set","invited":\{"invited":1\}\}/) });
  });

  test.each([
    ['remove_member_ids', { remove_member_ids: [M_BEN] }], ['remove_tasting_ids', { remove_tasting_ids: [T] }],
    ['make_organiser_member_id', { make_organiser_member_id: M_BEN }], ['delete', { delete: true }],
  ])('%s asks first: without confirm:true nothing of the call is applied', async (name, args) => {
    for (const confirm of [undefined, false]) {
      const res = await call('save_tasting_group', { group_id: G, name: 'New', ...args, confirm });
      expect(res.error).toEqual({ code: 'invalid_input', message: expect.stringMatching(new RegExp(`^${name} cannot be undone and needs confirm:true`)) });
    }
    // And it has to be said of which group.
    expect((await call('save_tasting_group', { ...args, name: 'New', confirm: true })).error.code).toBe('invalid_input');
    nothingChanged();
  });

  test('a tasting is not put in a group that is there by this tool, and a call that says nothing changes nothing', async () => {
    expect((await call('save_tasting_group', { group_id: G, from_tasting_id: T })).error.message).toMatch(/update_tasting → group_id/);
    expect((await call('save_tasting_group', { group_id: G })).error.message).toMatch(/Nothing to change/);
    nothingChanged();
    people.memberIdsByUsername.mockResolvedValue({ ids: [], unknown: ['nobody'], usernames: {} });
    expect((await call('save_tasting_group', { group_id: G, invite_usernames: ['nobody'] })).data.applied).toEqual({ invited: { invited: 0, unknown_usernames: ['nobody'] } });
  });

  test('says what the members see of each other before anyone is invited, and what the budget and the caps are', () => {
    const { description } = tool('save_tasting_group');
    expect(description).toMatch(/Members see each other's names, the group's tastings with their winning wines.*say so before you invite anyone/);
    expect(description).toContain(`${LIMITS.invitesPerDay} a day, together with those to tastings`);
    expect(description).toContain(`at most ${LIMITS.groupMembers} members`);
    expect(description).toContain(`a member who organises ${LIMITS.groupsPerOwner} makes no other and is handed none`);
    // A no is one group's to remember: it goes with the group.
    expect(description).toMatch(/One who said no is not asked again by that group for \d+ days/);
    expect(tool('update_tasting').inputSchema.invite_usernames.description).toMatch(/over all their tastings and tasting groups/);
  });
});

describe('respond_to_tasting_group', () => {
  test('accepts and declines; leaving asks first', async () => {
    expect((await call('respond_to_tasting_group', { group_id: G, action: 'accept' })).data.group_id).toBe(G);
    groups.respondToGroupInvitation.mockResolvedValue({ declined: true });
    expect((await call('respond_to_tasting_group', { group_id: G, action: 'decline' })).data).toEqual({ group_id: G, declined: true });
    expect(groups.respondToGroupInvitation.mock.calls.map((args) => args[2])).toEqual([true, false]);
    expect((await call('respond_to_tasting_group', { group_id: G, action: 'leave' })).error.message).toMatch(/confirm:true/);
    expect(groups.leaveGroup).not.toHaveBeenCalled();
    groups.leaveGroup.mockResolvedValue({ left: true });
    expect((await call('respond_to_tasting_group', { group_id: G, action: 'leave', confirm: true })).data).toEqual({ group_id: G, left: true });
  });

  test('its description has the user told what the members see before they accept', () => {
    expect(tool('respond_to_tasting_group').description).toMatch(/before you send accept read them what it means: the members see each other's names.*points in the guessing game, and every member is invited to its tastings/);
  });
});

describe('the tasting tools and a group', () => {
  const view = { id: T, name: 'Tuesday Club 3', status: 'planned', mode: 'blind', guessFields: [], tasters: [], host: { name: 'Hanna' }, me: {}, can: {}, counts: { wines: 0, tasters: 1 }, flight: null, glasses: null, prompts: {}, group: { id: G, name: 'Tuesday Club' } };
  beforeEach(() => { views.viewOf.mockResolvedValue(view); views.getView.mockResolvedValue({ view }); });

  test('create_tasting starts the group\'s next evening, with or without a name, and says how many were invited', async () => {
    ops.createTasting.mockResolvedValue({ tasting: { _id: T }, skipped: [], invited: 6 });
    const res = await call('create_tasting', { group_id: G, date: '2027-02-06T19:00:00+01:00' });
    expect(ops.createTasting).toHaveBeenCalledWith(expect.anything(), { group: G, date: '2027-02-06T19:00:00+01:00' });
    expect(res.summary).toBe('Created "Tuesday Club 3" with 0 wine(s); 6 member(s) of the group invited');
    expect(res.data).toMatchObject({ invited: 6, group: { group_id: G, name: 'Tuesday Club' } });
    ops.createTasting.mockResolvedValue({ tasting: { _id: T }, skipped: [] });
    await call('create_tasting', { name: 'Again', copy_from_tasting_id: T });
    expect(ops.createTasting).toHaveBeenLastCalledWith(expect.anything(), { name: 'Again', copyFrom: T });
    expect(z.object(tool('create_tasting').inputSchema).safeParse({ group_id: G }).success).toBe(true);
    expect(tool('create_tasting').description).toMatch(/every other member is invited at once.*get the date, the place and the user's yes to inviting them first/);
    expect(tool('create_tasting').description).toMatch(/guess_fields, grid_fields, drill, flavour_mode, currency\) wherever this call says nothing else/);
    // What the host's own bottles cost, and how many their table seats, is no other host's to tell; what an evening cost nobody's.
    expect(tool('create_tasting').description).toMatch(/theme and cost are never copied, and show_prices and seats only from a tasting the user hosted themselves/);
    expect(tool('create_tasting').description).toMatch(/nor is the price among what is guessed, from anybody else's tasting; its currency only where that one told its prices/);
    expect(tool('create_tasting').description).toMatch(/the whole group is invited all the same, and the yeses past them wait for a seat/);
  });

  test('update_tasting puts a tasting in a group and takes it out; respond_to_tasting takes the user\'s own seat in one, and that needs no confirm', async () => {
    groups.setTastingGroup.mockResolvedValue({ tasting: { _id: T } });
    expect((await call('update_tasting', { tasting_id: T, group_id: G })).data.applied).toEqual({ group: 'set' });
    expect((await call('update_tasting', { tasting_id: T, group_id: null })).data.applied).toEqual({ group: 'cleared' });
    expect(groups.setTastingGroup.mock.calls.map((args) => args.slice(1))).toEqual([[T, G], [T, null]]);
    takeGroupSeat.mockResolvedValue({ tasting: { _id: T } });
    expect((await call('respond_to_tasting', { tasting_id: T, action: 'join' })).summary).toBe('Joined "Tuesday Club 3"');
    expect(takeGroupSeat).toHaveBeenCalledWith(expect.anything(), T);
  });

  test('coming in through the group is a place in the line where every seat is taken: the user can be told so before, and is after', async () => {
    const { data } = await call('get_tasting_group', { group_id: G });
    expect(data.history.map((row) => [row.can_join, row.offer])).toEqual([[true, 'waiting'], [false, undefined], [false, undefined]]);
    expect(tool('get_tasting_group').description).toMatch(/offer says what that gets them: seat, or waiting \(a place on the waiting list\)/);
    expect(tool('respond_to_tasting').description).toMatch(/for join get_tasting_group → history → offer\), every way in is a place at the end of the waiting list: say so/);
    takeGroupSeat.mockResolvedValue({ tasting: { _id: T }, waiting: true });
    views.viewOf.mockResolvedValue({ ...view, me: { state: 'waiting', place: 3 } });
    const res = await call('respond_to_tasting', { tasting_id: T, action: 'join' });
    expect([res.summary, res.data.me.waiting_place]).toEqual(['On the waiting list of "Tuesday Club 3", number 3', 3]);
  });

  test('the tools say who can still come in: nobody once every wine is revealed, and not through the group whom the host took out', () => {
    expect(tool('respond_to_tasting').description).toMatch(/accept while the tasting is planned or running/);
    expect(tool('respond_to_tasting').description).toMatch(/for a member of its group action join, unless the host took them out/);
    expect(tool('update_tasting').description).toMatch(/members are invited while the tasting is planned or running/);
    expect(tool('update_tasting').description).toMatch(/A member who was removed from a tasting of a tasting group cannot take a seat in it as a member of the group again, but can be invited again/);
    expect(tool('get_tasting_group').description).toMatch(/can_join[^:]*: while the tasting is planned or running, unless its host took them out or is not in the group any more/);
  });

  test('a tasting whose group the user is not in names it without an id', async () => {
    views.getView.mockResolvedValue({ view: { ...view, group: { name: 'Tuesday Club' } } });
    expect((await call('get_tasting', { tasting_id: T })).data.group).toEqual({ name: 'Tuesday Club' });
    views.getView.mockResolvedValue({ view: { ...view, group: null } });
    expect((await call('get_tasting', { tasting_id: T })).data).not.toHaveProperty('group');
  });
});
