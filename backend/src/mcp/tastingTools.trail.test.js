/**
 * What a member reads under "Recent AI activity" after their assistant worked
 * in a tasting: one row for each call that changed something, never a word of
 * what anybody entered (mcp/tastingTrail). The rules of the services are
 * covered with them; what they say was so already, and a create_tasting sent
 * twice, in tastingTools.mongo.test.js.
 */
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn() }));
jest.mock('../services/tastingOps', () => ({
  createTasting: jest.fn(), updateTasting: jest.fn(), addWines: jest.fn(), removeWine: jest.fn(), arrangeWines: jest.fn(), setWineAnswer: jest.fn(),
  startTasting: jest.fn(), revealWines: jest.fn(), closeTasting: jest.fn(), deleteTasting: jest.fn(),
}));
jest.mock('../services/tastingPeopleOps', () => ({
  inviteMembers: jest.fn(), memberIdsByUsername: jest.fn(), respondToInvitation: jest.fn(), setHelper: jest.fn(),
  removeTaster: jest.fn(), leaveTasting: jest.fn(), setJoinLink: jest.fn(), joinAsMember: jest.fn(),
}));
jest.mock('../services/tastingPaperOps', () => ({ addPaperTasters: jest.fn() }));
jest.mock('../services/tastingSeats', () => ({ seatTaster: jest.fn() }));
jest.mock('../services/tastingEntryOps', () => ({ saveEntry: jest.fn(), saveNotes: jest.fn(), answerDrunk: jest.fn() }));
jest.mock('../services/tastingRanking', () => ({ saveRanking: jest.fn() }));
jest.mock('../services/tastingBringOps', () => ({ bringWines: jest.fn(), takeWineBack: jest.fn(), setMyWineAnswer: jest.fn() }));
jest.mock('../services/tastingCostOps', () => ({ setCost: jest.fn() }));
jest.mock('../services/tastingGroupOps', () => ({
  createGroup: jest.fn(), renameGroup: jest.fn(), deleteGroup: jest.fn(), inviteToGroup: jest.fn(), respondToGroupInvitation: jest.fn(), removeGroupMember: jest.fn(),
  leaveGroup: jest.fn(), handOverGroup: jest.fn(), removeTastingFromGroup: jest.fn(), setTastingGroup: jest.fn(),
}));
jest.mock('../services/tastingGroupSeat', () => ({ takeGroupSeat: jest.fn() }));
jest.mock('../services/tastingWriteupOps', () => ({ setWriteup: jest.fn() }));
jest.mock('../services/tastingGroupView', () => ({ getGroupView: jest.fn(), viewOfGroup: jest.fn(), listGroups: jest.fn() }));
jest.mock('../services/tastingFaulty', () => ({ setFaultyGlasses: jest.fn() }));
jest.mock('../services/tastingView', () => ({ getView: jest.fn(), viewOf: jest.fn(), listTastings: jest.fn() }));

const { logAction, replay } = require('./actionLedger');
const ops = require('../services/tastingOps');
const people = require('../services/tastingPeopleOps');
const { addPaperTasters } = require('../services/tastingPaperOps');
const { seatTaster } = require('../services/tastingSeats');
const entries = require('../services/tastingEntryOps');
const { saveRanking } = require('../services/tastingRanking');
const bringing = require('../services/tastingBringOps');
const { setCost } = require('../services/tastingCostOps');
const groups = require('../services/tastingGroupOps');
const { takeGroupSeat } = require('../services/tastingGroupSeat');
const { setWriteup } = require('../services/tastingWriteupOps');
const { viewOfGroup } = require('../services/tastingGroupView');
const { setFaultyGlasses } = require('../services/tastingFaulty');
const views = require('../services/tastingView');
const featureFlags = require('../config/featureFlags');
require('./tools/tastings');
require('./tools/tastingGroups');
require('./tools/tastingWriteup');
const { allTools } = require('./registry');
const { REFUSE } = require('../services/tastingShared');
const { reversibleActionsFor } = require('./revert');
const McpActionLog = require('../models/McpActionLog');

const USER = 'c'.repeat(24);
const CTX = { user: { id: USER }, req: { user: { id: USER } }, scopes: ['read', 'write', 'consume'] };
const T = '0123456789abcdef01234567';
const W1 = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const OLGA = 'bbbbbbbbbbbbbbbbbbbbbbb2';
const call = (name, args = {}) => allTools().find((t) => t.name === name).handler({ tasting_id: T, ...args }, CTX);
const tasting = { tasting: { _id: T, wines: [{}, {}] } };
const G = 'fedcba9876543210fedcba98';
const callGroup = (name, args = {}) => allTools().find((t) => t.name === name).handler({ group_id: G, ...args }, CTX);
const group = { group: { _id: G } };

const view = (extra = {}) => ({
  id: T, name: 'Friday flight', date: null, place: 'Storgatan 5', theme: '', mode: 'blind', keyHolder: 'host', scale: '100', ownScale: false,
  revealStep: 'end', guessFields: [], currency: null, showPrices: false, leaderboard: null, stats: null, status: 'planned', version: 4, host: { name: 'Hanna' },
  me: { tasterId: 'bbbbbbbbbbbbbbbbbbbbbbb1', role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: true },
  can: { edit: true }, bring: true, myWines: [], counts: { wines: 2, flights: 1, tasters: 2, revealed: 0 },
  tasters: [{ id: OLGA, name: 'Olga Paper', role: 'taster', state: 'joined', guest: true, me: false, paper: true }],
  writeup: { text: 'Olga liked the Syrah', published: true, token: 'L'.repeat(22), publishedAt: null, editedAt: null, takenDown: false, page: { name: 'Friday flight', text: '', wines: [] } },
  flight: null, glasses: null, card: null, join: null, prompts: { notes: false, notesSaved: false }, guestsDeletedAt: null,
  ...extra,
});

/** The rows the calls so far left, as the member reads them. */
const read = () => logAction.mock.calls.map(([, row]) => row.result.summary);

beforeEach(() => {
  jest.clearAllMocks();
  featureFlags.set({ tastings: { state: 'everyone' } });
  replay.mockResolvedValue(null);
  views.getView.mockResolvedValue({ view: view() });
  views.viewOf.mockResolvedValue(view());
  viewOfGroup.mockResolvedValue({ id: G, name: 'Tuesday Club', owner: { name: 'Hanna' }, counts: { members: 2, tastings: 1 }, me: { memberId: OLGA, state: 'invited' }, can: { respond: true } });
});

const DID = [
  ['create_tasting', { tasting_id: undefined, name: 'Friday flight' }, () => ops.createTasting.mockResolvedValue({ ...tasting, skipped: [] }),
    'Tasting "Friday flight": created'],
  ['create_tasting', { tasting_id: undefined, group_id: G }, () => ops.createTasting.mockResolvedValue({ ...tasting, skipped: [], invited: 6 }),
    'Tasting "Friday flight": created, 6 member(s) of its group invited'],
  ['update_tasting', { group_id: G }, () => groups.setTastingGroup.mockResolvedValue(tasting), 'Tasting "Friday flight": put in a group'],
  ['update_tasting', { group_id: null }, () => groups.setTastingGroup.mockResolvedValue(tasting), 'Tasting "Friday flight": taken out of its group'],
  ['update_tasting', { place: 'Storgatan 5', show_prices: true, add_wines: [{ name: 'Secret Syrah' }], start: true, confirm: true }, () => {
    ops.updateTasting.mockResolvedValue({ ...tasting, changed: ['place', 'showPrices'] });
    ops.addWines.mockResolvedValue({ ...tasting, added: 1, skipped: [] });
    ops.startTasting.mockResolvedValue(tasting);
  }, 'Tasting "Friday flight": settings changed (place, showPrices), 1 wine(s) added, started'],
  ['update_tasting', { invite_usernames: ['anna', 'nobody'], add_paper_tasters: ['Olga Paper'], remove_taster_ids: [OLGA], join_link: 'closed', confirm: true }, () => {
    people.memberIdsByUsername.mockResolvedValue({ ids: ['u2'], unknown: ['nobody'] });
    people.inviteMembers.mockResolvedValue({ ...tasting, invited: 1, skipped: [] });
    addPaperTasters.mockResolvedValue({ ...tasting, added: 1 });
    people.removeTaster.mockResolvedValue(tasting);
    people.setJoinLink.mockResolvedValue(tasting);
  }, 'Tasting "Friday flight": 1 member(s) invited, 1 taster(s) on paper added, 1 taster(s) removed, join link closed'],
  ['update_tasting', { seats: 12, seat_taster_ids: [OLGA, W1], confirm: true }, () => {
    ops.updateTasting.mockResolvedValue({ ...tasting, changed: ['seats'], seated: 2 });
    seatTaster.mockResolvedValueOnce(tasting).mockResolvedValueOnce({ ...tasting, already: true });
  }, 'Tasting "Friday flight": settings changed (seats), 3 seat(s) given from the waiting list'],
  ['update_tasting', { cost: { total: 91, people: [{ taster_id: OLGA, paid: true }], drop_left_shares: true } }, () => setCost.mockResolvedValue({ ...tasting, changed: ['total', 'split', 'paid', 'gone'] }),
    'Tasting "Friday flight": cost of the evening changed (the total, who shares it, who has paid, shares of people who left)'],
  ['update_tasting', { faulty_letters: ['A', 'B'], close: true, confirm: true }, () => {
    setFaultyGlasses.mockResolvedValue({ ...tasting, marked: ['A', 'B'], cleared: ['C'] });
    ops.closeTasting.mockResolvedValue(tasting);
  }, 'Tasting "Friday flight": wine A and B marked as faulty, wine C no longer marked as faulty, closed'],
  ['update_tasting', { delete: true, confirm: true }, () => ops.deleteTasting.mockResolvedValue({ deleted: true }), 'Tasting: deleted'],
  ['score_wine', { letter: 'c', score: 91, note: 'tar and roses' }, () => entries.saveEntry.mockResolvedValue({ entry: { letter: 'C', score: 91, scale: '100', note: 'tar and roses' }, saved: ['score', 'note'], cleared: [] }),
    'Tasting: wine C, score and note saved'],
  ['score_wine', { letter: 'C', note: 'tar and roses', for_taster_id: OLGA }, () => entries.saveEntry.mockResolvedValue({ entry: { letter: 'C', score: null, scale: null, note: 'tar and roses' }, saved: ['note'], cleared: [] }),
    'Tasting: wine C, note saved for a taster on paper'],
  ['score_wine', { letter: 'C', score: null, note: 'tar and roses' }, () => entries.saveEntry.mockResolvedValue({ entry: { letter: 'C', score: null, scale: '100', note: 'tar and roses' }, saved: ['note'], cleared: ['score'] }),
    'Tasting: wine C, note saved, score cleared'],
  ['score_wine', { letter: 'C', grid: { nose: 'tar and roses', acidity: 5 } }, () => entries.saveEntry.mockResolvedValue({ entry: { letter: 'C', score: null, scale: '100', note: '', grid: { nose: 'tar and roses', acidity: 5 } }, saved: ['grid'], cleared: [] }),
    'Tasting: wine C, grid saved'],
  ['score_wine', { letter: 'C', note: 'x', grid: null }, () => entries.saveEntry.mockResolvedValue({ entry: { letter: 'C', score: null, scale: '100', note: 'x', grid: null }, saved: ['note'], cleared: ['grid'] }),
    'Tasting: wine C, note saved, grid cleared'],
  ['score_wine', { letter: 'C', flavours: ['tar and roses'] }, () => entries.saveEntry.mockResolvedValue({ entry: { letter: 'C', score: null, scale: '100', note: '', flavours: [{ name: 'tar and roses' }] }, saved: ['flavours'], cleared: [] }),
    'Tasting: wine C, flavours saved'],
  ['score_wine', { letter: 'C', flavours: [], for_taster_id: OLGA }, () => entries.saveEntry.mockResolvedValue({ entry: null, saved: [], cleared: ['flavours'] }),
    'Tasting: wine C, flavours cleared for a taster on paper'],
  ['update_tasting', { flavour_mode: 'free' }, () => ops.updateTasting.mockResolvedValue({ ...tasting, changed: ['flavourMode'] }),
    'Tasting "Friday flight": settings changed (flavourMode)'],
  ['update_tasting', { grid_fields: ['acidity'], drill: true, answers: [{ wine_entry_id: W1, tasting_profile: { acidity: 5 } }] }, () => {
    ops.updateTasting.mockResolvedValue({ ...tasting, changed: ['gridFields', 'drill'] });
    ops.setWineAnswer.mockResolvedValue({ ...tasting, saved: ['structure'], cleared: [] });
  }, 'Tasting "Friday flight": settings changed (gridFields, drill), answers set for 1 wine(s)'],
  ['score_wine', { letter: 'C', scale: '20' }, () => entries.saveEntry.mockResolvedValue({ entry: null, saved: ['scale'], cleared: [] }), 'Tasting: scale chosen for your scores'],
  ['score_wine', { letter: 'C', score: 17.5, scale: '20', for_taster_id: OLGA }, () => entries.saveEntry.mockResolvedValue({ entry: { letter: 'C', score: 17.5, scale: '20', note: '' }, saved: ['score', 'scale'], cleared: [] }),
    'Tasting: wine C, score saved for a taster on paper, scale chosen for the scores of a taster on paper'],
  ['rank_wines', { flight: 2, order: ['D', 'C'] }, () => saveRanking.mockResolvedValue({ ranking: { flight: 2, order: ['D', 'C'] } }), 'Tasting: ranking of flight 2 saved'],
  ['rank_wines', { flight: 2, order: [] }, () => saveRanking.mockResolvedValue({ ranking: { flight: 2, order: [] } }), 'Tasting: ranking of flight 2 cleared'],
  ['bring_wine', { add: [{ name: 'Secret Syrah' }], remove_wine_entry_ids: [W1] }, () => {
    bringing.takeWineBack.mockResolvedValue(tasting);
    bringing.bringWines.mockResolvedValue({ ...tasting, added: 1, skipped: [] });
  }, 'Tasting "Friday flight": 1 of your bottles taken out, 1 of your bottles added'],
  ['reveal_tasting', { letters: ['A', 'B'], confirm: true }, () => ops.revealWines.mockResolvedValue({ ...tasting, revealed: ['A', 'B'], complete: false }), 'Tasting "Friday flight": revealed A, B'],
  ['respond_to_tasting', { action: 'accept' }, () => people.respondToInvitation.mockResolvedValue(tasting), 'Tasting "Friday flight": invitation accepted'],
  ['respond_to_tasting', { action: 'accept' }, () => people.respondToInvitation.mockResolvedValue({ ...tasting, waiting: true }), 'Tasting "Friday flight": invitation accepted, on the waiting list'],
  ['respond_to_tasting', { action: 'decline', confirm: true }, () => people.respondToInvitation.mockResolvedValue({ declined: true }), 'Tasting: invitation declined'],
  ['respond_to_tasting', { action: 'leave', confirm: true }, () => people.leaveTasting.mockResolvedValue({ left: true }), 'Tasting: left'],
  ['respond_to_tasting', { tasting_id: undefined, join_code: 'a'.repeat(22) }, () => people.joinAsMember.mockResolvedValue(tasting), 'Tasting "Friday flight": joined by its link'],
  ['respond_to_tasting', { tasting_id: undefined, join_code: 'a'.repeat(22) }, () => people.joinAsMember.mockResolvedValue({ ...tasting, waiting: true }), 'Tasting "Friday flight": joined by its link, on the waiting list'],
  ['respond_to_tasting', { action: 'join' }, () => takeGroupSeat.mockResolvedValue(tasting), 'Tasting "Friday flight": joined as a member of its group'],
  ['respond_to_tasting', { action: 'join' }, () => takeGroupSeat.mockResolvedValue({ ...tasting, waiting: true }), 'Tasting "Friday flight": joined as a member of its group, on the waiting list'],
  ['save_tasting_notes', { save: true, bottles: [{ letter: 'A', drunk: true }, { letter: 'B', drunk: false }] }, () => {
    entries.saveNotes.mockResolvedValue({ saved: true, journalEntries: ['j1'], bottlesRated: 2 });
    entries.answerDrunk.mockImplementation(async (...[, , , drunk]) => ({ drunk, bottleId: W1 }));
  }, 'Tasting: your notes saved to your journal, 2 of your bottles rated, 1 of your bottles marked as drunk, 1 of your bottles not marked as drunk, as you answered'],
  ['publish_tasting_writeup', { text: 'Olga liked the Syrah' }, () => setWriteup.mockResolvedValue({ ...tasting, changed: ['text'] }), 'Tasting "Friday flight": write-up saved'],
  ['publish_tasting_writeup', { text: 'Olga liked the Syrah', publish: true, confirm: true }, () => setWriteup.mockResolvedValue({ ...tasting, changed: ['text', 'published'] }),
    'Tasting "Friday flight": write-up saved, write-up published'],
  ['publish_tasting_writeup', { publish: false }, () => setWriteup.mockResolvedValue({ ...tasting, changed: ['published'] }), 'Tasting "Friday flight": write-up taken down'],
];

test.each(DID)('%s %j leaves one row that says what was done', async (name, args, arrange, summary) => {
  arrange();
  expect((await call(name, args)).isError).toBeUndefined();
  expect(read()).toEqual([summary]);
  const [ctx, row] = logAction.mock.calls[0];
  expect(ctx).toBe(CTX);
  expect(row).toMatchObject({ tool: name, action: 'tasting', detail: { tastingId: T } });
  expect(row.result).toEqual({ summary, data: { tasting_id: T } });
  // Not a name, a note, a score, an order, a wine, the place or a word of a write-up or its link: only that there was one.
  expect(JSON.stringify(row)).not.toMatch(/Olga|anna|nobody|tar and roses|\b91\b|Syrah|Storgatan|"D", ?"C"|liked|LLLL/);
});

// The same for the groups: a row there names the group by its id, and what it is called.
const DID_IN_A_GROUP = [
  ['save_tasting_group', { group_id: undefined, from_tasting_id: T, invite_usernames: ['anna', 'nobody'] }, () => {
    groups.createGroup.mockResolvedValue({ ...group, invited: 2, skipped: [] });
    people.memberIdsByUsername.mockResolvedValue({ ids: ['u2'], unknown: ['nobody'], usernames: { u2: 'anna' } });
    groups.inviteToGroup.mockResolvedValue({ ...group, invited: 1, skipped: [] });
  }, 'Tasting group "Tuesday Club": created, 3 member(s) invited'],
  ['save_tasting_group', { name: 'Tuesday Club', remove_member_ids: [OLGA, W1], remove_tasting_ids: [T], make_organiser_member_id: W1, confirm: true }, () => {
    for (const fn of [groups.renameGroup, groups.removeGroupMember, groups.removeTastingFromGroup, groups.handOverGroup]) fn.mockResolvedValue(group);
  }, 'Tasting group "Tuesday Club": renamed, 2 member(s) removed, 1 tasting(s) taken out, handed to another member'],
  ['save_tasting_group', { delete: true, confirm: true }, () => groups.deleteGroup.mockResolvedValue({ deleted: true }), 'Tasting group: deleted'],
  ['respond_to_tasting_group', { action: 'accept' }, () => groups.respondToGroupInvitation.mockResolvedValue(group), 'Tasting group "Tuesday Club": invitation accepted'],
  ['respond_to_tasting_group', { action: 'decline' }, () => groups.respondToGroupInvitation.mockResolvedValue({ declined: true }), 'Tasting group: invitation declined'],
  ['respond_to_tasting_group', { action: 'leave', confirm: true }, () => groups.leaveGroup.mockResolvedValue({ left: true }), 'Tasting group: left'],
];

test.each(DID_IN_A_GROUP)('%s %j leaves one row about the group that says what was done', async (name, args, arrange, summary) => {
  arrange();
  expect((await callGroup(name, args)).isError).toBeUndefined();
  expect(read()).toEqual([summary]);
  const [, row] = logAction.mock.calls[0];
  expect(row).toMatchObject({ tool: name, action: 'tasting', detail: { groupId: G } });
  expect(row.result).toEqual({ summary, data: { group_id: G } });
  // Nobody is named, by name or by id.
  expect(JSON.stringify(row)).not.toMatch(new RegExp(`Hanna|anna|nobody|${OLGA}|${W1}|${T}`));
});

test('a group that was so already, or an answer given before, leaves no row; what was applied before a later step was refused does', async () => {
  groups.renameGroup.mockResolvedValue({ ...group, already: true });
  groups.inviteToGroup.mockResolvedValue({ ...group, invited: 0, skipped: [{ id: 'u2', reason: 'already_in' }] });
  people.memberIdsByUsername.mockResolvedValue({ ids: [], unknown: [], usernames: {} });
  groups.handOverGroup.mockResolvedValue({ ...group, already: true });
  await callGroup('save_tasting_group', { name: 'Tuesday Club', invite_user_ids: [OLGA], make_organiser_member_id: W1, confirm: true });
  groups.respondToGroupInvitation.mockResolvedValue({ ...group, already: true });
  await callGroup('respond_to_tasting_group', { action: 'accept' });
  groups.setTastingGroup.mockResolvedValue({ ...tasting, already: true });
  await call('update_tasting', { group_id: G });
  takeGroupSeat.mockResolvedValue({ ...tasting, already: true });
  await call('respond_to_tasting', { action: 'join' });
  expect(read()).toEqual([]);

  groups.createGroup.mockResolvedValue({ ...group, invited: 0, skipped: [] });
  groups.inviteToGroup.mockResolvedValue(REFUSE.groupFull());
  expect((await callGroup('save_tasting_group', { group_id: undefined, name: 'Tuesday Club', invite_user_ids: [OLGA] })).isError).toBe(true);
  expect(read()).toEqual(['Tasting group: created']);
  expect(logAction.mock.calls[0][1].detail.groupId).toBe(G);
});

test('every tool that writes is in one of the lists above', () => {
  const writes = allTools().filter((t) => t.feature === 'tastings' && !t.annotations.readOnlyHint).map((t) => t.name);
  expect([...new Set([...DID, ...DID_IN_A_GROUP].map(([name]) => name))].sort()).toEqual(writes.sort());
});

test('a call that was refused leaves nothing, and neither does an answer that had been given before', async () => {
  ops.createTasting.mockResolvedValue(REFUSE.tooManyOpen());
  entries.saveEntry.mockResolvedValue(REFUSE.closed());
  expect((await call('score_wine', { letter: 'C', score: 91 })).isError).toBe(true);
  expect((await call('update_tasting', { close: true })).isError).toBe(true);
  expect((await call('reveal_tasting', { all: true })).isError).toBe(true);
  expect((await call('create_tasting', { tasting_id: undefined, name: 'Friday flight', idempotency_key: 'k1' })).isError).toBe(true);
  ops.revealWines.mockResolvedValue({ ...tasting, revealed: [], complete: true });
  await call('reveal_tasting', { all: true, confirm: true });
  entries.saveNotes.mockResolvedValue({ saved: true, journalEntries: [], bottlesRated: 0, already: true });
  entries.answerDrunk.mockResolvedValue({ drunk: false, bottleId: W1, already: true });
  await call('save_tasting_notes', { save: true, bottles: [{ letter: 'A', drunk: true }] });
  // A seat they had, and a yes said before.
  seatTaster.mockResolvedValue({ ...tasting, already: true });
  await call('update_tasting', { seat_taster_ids: [OLGA], confirm: true });
  people.respondToInvitation.mockResolvedValue({ ...tasting, waiting: true, already: true });
  await call('respond_to_tasting', { action: 'accept' });
  setCost.mockResolvedValue({ ...tasting, changed: [] });
  await call('update_tasting', { cost: { people: [{ taster_id: OLGA, paid: true }] } });
  setWriteup.mockResolvedValue({ ...tasting, changed: [] });
  await call('publish_tasting_writeup', { text: 'Olga liked the Syrah', publish: true, confirm: true });
  expect((await call('publish_tasting_writeup', { text: 'Olga liked the Syrah', publish: true })).isError).toBe(true);
  setFaultyGlasses.mockResolvedValue({ ...tasting, marked: [], cleared: [] });
  expect((await call('update_tasting', { faulty_letters: ['A'] })).isError).toBeUndefined();
  expect(read()).toEqual([]);
});

test('what was applied before a later step was refused, or failed, is written down', async () => {
  ops.updateTasting.mockResolvedValue({ ...tasting, changed: ['theme'] });
  ops.startTasting.mockResolvedValue(REFUSE.changed());
  expect((await call('update_tasting', { theme: 'Barolo', start: true, confirm: true })).isError).toBe(true);
  ops.startTasting.mockRejectedValue(new Error('the database is away'));
  await expect(call('update_tasting', { theme: 'Barolo', start: true, confirm: true })).rejects.toThrow('the database is away');
  expect(read()).toEqual(['Tasting: settings changed (theme)', 'Tasting: settings changed (theme)']);
});

test('a call that changed something and could not be answered names its tasting all the same', async () => {
  views.viewOf.mockRejectedValue(new Error('the database is away'));
  ops.createTasting.mockResolvedValue({ ...tasting, skipped: [] });
  await expect(call('create_tasting', { tasting_id: undefined, name: 'Friday flight', idempotency_key: 'k1' })).rejects.toThrow('the database is away');
  people.joinAsMember.mockResolvedValue(tasting);
  await expect(call('respond_to_tasting', { tasting_id: undefined, join_code: 'a'.repeat(22) })).rejects.toThrow('the database is away');
  expect(logAction.mock.calls.map(([, row]) => [row.detail.tastingId, row.idempotencyKey, row.result.summary]))
    .toEqual([[T, 'k1', 'Tasting: created'], [T, null, 'Tasting: joined by its link']]);
});

test('a join by link is written down under the tasting that was joined, whichever id was sent along', async () => {
  const looked = 'f'.repeat(24);
  people.joinAsMember.mockResolvedValue(tasting);
  await call('respond_to_tasting', { tasting_id: looked, join_code: 'a'.repeat(22) });
  expect(logAction.mock.calls.map(([, row]) => [row.detail.tastingId, row.result.data])).toEqual([[T, { tasting_id: T }]]);
});

test('a key that is busy, or another tool\'s, is refused as the ledger says, and nothing is created or read', async () => {
  const busy = { isError: true, idempotencyBusy: true, content: [{ type: 'text', text: '{"error":{"code":"busy"}}' }] };
  replay.mockResolvedValue(busy);
  expect(await call('create_tasting', { tasting_id: undefined, name: 'Friday flight', idempotency_key: 'k1' })).toBe(busy);
  expect(replay).toHaveBeenCalledWith(CTX, 'k1', 'create_tasting');
  expect(ops.createTasting).not.toHaveBeenCalled();
  expect(views.getView).not.toHaveBeenCalled();
  expect(read()).toEqual([]);
});

test('the ledger takes such a row, and nothing offers to undo it', () => {
  expect(McpActionLog.schema.path('action').enumValues).toContain('tasting');
  expect(reversibleActionsFor(['read', 'write', 'consume'])).not.toContain('tasting');
});
