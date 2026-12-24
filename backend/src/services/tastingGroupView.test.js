/**
 * What each person may see of a tasting group (services/tastingGroupView.
 * buildGroupView) over what tastingView.closedRecordOf lets it know of an
 * evening.
 *
 * The promises under test: of an evening that is not closed the page of a group
 * says nothing of its wines, to nobody; and of the people it names only members
 * who joined, and to the organiser whom they invited. So these tests read the
 * whole answer as text, not just the fields a screen happens to use.
 */
jest.mock('../models/WineDefinition', () => ({}));
jest.mock('../models/Bottle', () => ({}));
jest.mock('../models/Cellar', () => ({}));
jest.mock('../models/Tasting', () => ({}));
jest.mock('../models/User', () => ({}));

const fs = require('fs');
const path = require('path');
const { buildGroupView } = require('./tastingGroupView');
const { closedRecordOf } = require('./tastingView');
const { toNormalized } = require('../utils/ratingUtils');
const { GROUP } = require('../config/tastings');

const id = (kind, n) => `${kind.repeat(20)}${String(n).padStart(4, '0')}`;
const [HANNA, ANNA, BEN, DAN, OUTSIDER] = [1, 2, 3, 4, 5].map((n) => id('a', n));
const NAMES = new Map([[HANNA, 'Hanna'], [ANNA, 'Anna'], [BEN, 'Ben'], [DAN, 'Dan'], [OUTSIDER, 'Olle Outside']]);
const ROW = { [HANNA]: id('b', 1), [ANNA]: id('b', 2), [BEN]: id('b', 3), [DAN]: id('b', 4) };
const NOW = new Date('2027-03-01T12:00:00Z');

const row = (user, state = 'joined') => ({
  _id: ROW[user], user, state, invitedAt: NOW, joinedAt: state === 'joined' ? NOW : null, declinedAt: state === 'declined' ? NOW : null,
});
const group = (over = {}) => ({
  _id: id('c', 1), name: 'Tuesday Club', owner: HANNA, members: [row(HANNA), row(ANNA), row(BEN, 'invited'), row(DAN, 'declined')], ...over,
});

let made = 0;
const wine = (n, over = {}) => ({
  _id: id('d', n), pick: `${n}`.repeat(32).slice(0, 32), flight: 1, letter: String.fromCharCode(64 + n), bag: n, wineDefinition: id('e', n), bottle: null, addedBy: HANNA,
  label: { name: `Secret wine ${n}`, producer: `Secret producer ${n}`, vintage: '2016', type: 'red' },
  answer: { country: { id: null, name: 'Secretland' }, grapes: [] }, revealedAt: NOW, result: null, ...over,
});
const seat = (user, over = {}) => ({ _id: `${ROW[user] || id('f', 9)}`.replace(/^b/, 'f'), user, guestName: null, role: 'taster', state: 'joined', ...over });
const seatOf = (user) => seat(user)._id;
const score = (user, n, value, over = {}) => ({
  taster: seatOf(user), wine: id('d', n), score: value, scale: '100', normalized: value === null ? null : toNormalized(value, '100'), rank: null, note: 'Secret note', guess: null, ...over,
});
/** A closed evening with Hanna and Anna at the table, and one wine they both scored. */
const evening = (over = {}) => ({
  _id: id('9', ++made), host: HANNA, hostInherited: false, name: 'Barolo night', place: 'Storgatan 5', theme: 'Secret theme', status: 'closed', mode: 'blind', method: 'score',
  scale: '100', guessFields: [], currency: null, date: null, startedAt: new Date(NOW - made * 1000), createdAt: new Date(NOW - made * 1000), joinCode: 'SECRETJOINCODESECRETJO',
  wines: [wine(1), wine(2)],
  tasters: [seat(HANNA, { role: 'host' }), seat(ANNA)],
  entries: [score(HANNA, 1, 91), score(ANNA, 1, 93), score(HANNA, 2, 85), score(ANNA, 2, 84)],
  ...over,
});

/** The page of a group for `user`, with these evenings in it, newest first. */
const viewFor = (user, tastings = [], { of = group(), ...over } = {}) => {
  const recordOf = new Map(tastings.map((tasting) => [tasting._id, closedRecordOf(tasting)]).filter(([, record]) => record));
  const ctx = {
    names: NAMES, held: tastings.length, tastings, recordOf, records: [...recordOf.values()], registry: new Map(),
    candidates: [{ userId: OUTSIDER, name: 'Olle Outside' }], page: 1, limit: GROUP.historyPage, ...over,
  };
  return buildGroupView(of, of.members.find((one) => one.user === user), ctx);
};
const text = (view) => JSON.stringify(view);

describe('who sees whom', () => {
  test.each([[BEN, 'invited', true], [DAN, 'declined', false]])('one who has not said yes sees the name, the organiser and two counts: no member, no tasting, no wine', (user, state, decline) => {
    const view = viewFor(user, [evening()]);
    expect(view).toEqual({
      id: id('c', 1), name: 'Tuesday Club', owner: { name: 'Hanna' }, counts: { members: 2, tastings: 1 },
      me: { memberId: ROW[user], state }, can: { respond: true, decline },
    });
  });

  test('a member sees who joined, never who is only invited or said no; the organiser sees all three', () => {
    const view = viewFor(ANNA);
    expect(view.members.map((one) => [one.name, one.state, one.owner, one.me])).toEqual([['Hanna', 'joined', true, false], ['Anna', 'joined', false, true]]);
    expect(text(view)).not.toMatch(/Ben|Dan/);
    expect(viewFor(HANNA).members.map((one) => [one.name, one.state])).toEqual([['Hanna', 'joined'], ['Anna', 'joined'], ['Ben', 'invited'], ['Dan', 'declined']]);
  });

  test('only the organiser gets account ids and the people who can be invited, and may decide anything', () => {
    const member = viewFor(ANNA, [evening()]);
    for (const user of [HANNA, ANNA, BEN, DAN, OUTSIDER]) expect(text(member)).not.toContain(user);
    expect(text(member)).not.toContain('Olle Outside');
    expect(member.can).toEqual({ startTasting: true, leave: true });
    const organiser = viewFor(HANNA);
    expect(organiser.members.map((one) => one.userId)).toEqual([HANNA, ANNA, BEN, DAN]);
    expect(organiser.candidates).toEqual([{ userId: OUTSIDER, name: 'Olle Outside' }]);
    expect(organiser.can).toEqual({ startTasting: true, leave: false, rename: true, invite: true, remove: true, handOver: true, delete: true, removeTasting: true });
  });

  test('the next tasting is called after the group and how many it has had, and fits the name of a tasting', () => {
    expect(viewFor(ANNA, [evening(), evening()]).nextName).toBe('Tuesday Club 3');
    expect(viewFor(ANNA, [], { held: 1200, of: group({ name: 'x'.repeat(80) }) }).nextName).toBe(`${'x'.repeat(80)} 1201`);
  });
});

describe('an evening that is not closed', () => {
  // Every wine of it is somebody's to guess still, or could be.
  const open = (status) => evening({
    status, name: 'Tonight', mode: 'blind', guessFields: [{ field: 'country', points: 10 }],
    wines: [wine(1, { revealedAt: status === 'revealed' ? NOW : null }), wine(2, { revealedAt: status === 'planned' ? null : NOW })],
  });

  test.each(['planned', 'running', 'revealed'])('%s: a name, a day, a mode and counts, and nothing that names a wine: for its host, a member at the table and one who is not', (status) => {
    const of = group({ members: [row(HANNA), row(ANNA), row(BEN)] });
    for (const user of [HANNA, ANNA, BEN]) {
      const view = viewFor(user, [open(status)], { of });
      expect(view.history.rows).toHaveLength(1);
      expect(view.history.rows[0]).toMatchObject({ name: 'Tonight', status, mode: 'blind', wines: 2, tasters: 2, winners: [] });
      expect(view.best).toEqual([]);
      expect(view.guessers).toEqual([]);
      expect(text(view)).not.toMatch(/Secret/i);
      for (const secret of [id('d', 1), id('d', 2), id('e', 1), id('e', 2), '1'.repeat(32)]) expect(text(view)).not.toContain(secret);
    }
  });

  test('once it is closed it names its winner and counts for the best wines', () => {
    const third = { tasters: [seat(HANNA), seat(ANNA), seat(BEN)], entries: [score(HANNA, 1, 91), score(ANNA, 1, 93), score(BEN, 1, 95), score(HANNA, 2, 80)] };
    const view = viewFor(ANNA, [evening(third)]);
    expect(view.history.rows[0].winners).toEqual([{ wine: { name: 'Secret wine 1', producer: 'Secret producer 1', vintage: '2016', wineId: null }, average: 93, scale: '100' }]);
    expect(view.best).toEqual([expect.objectContaining({ average: 93, scores: 3, tasting: { name: 'Barolo night', date: expect.any(Date) } })]);
  });
});

describe('a closed evening', () => {
  test('it still names its winner where its figures were never frozen, and reads the frozen ones where they were', () => {
    const live = evening();
    expect(live.wines.every((one) => one.result === null)).toBe(true);
    expect(closedRecordOf(live).winners).toMatchObject([{ average: 92, count: 2, scale: '100' }]);
    // The table that saw it is gone since: the figures of the evening stand.
    const frozen = evening({
      entries: [], wines: [wine(1, { result: { average: 70, count: 5, spread: 1, low: 69, high: 71, rank: 2 } }), wine(2, { result: { average: 88, count: 5, spread: 1, low: 80, high: 90, rank: 1 } })],
    });
    expect(viewFor(ANNA, [frozen]).history.rows[0].winners).toMatchObject([{ wine: { name: 'Secret wine 2' }, average: 88 }]);
  });

  test('where the wines were ranked the lowest average rank wins, flight by flight, and no scale stands beside it', () => {
    const frozen = (average, rank) => ({ average, count: 4, spread: 0.5, low: 1, high: 3, rank });
    const ranked = (over) => evening({ method: 'rank', entries: [], ...over });
    const one = ranked({ wines: [wine(1, { result: frozen(2.5, 2) }), wine(2, { result: frozen(1.25, 1) })] });
    expect(viewFor(ANNA, [one]).history.rows[0]).toMatchObject({ method: 'rank', winners: [{ wine: { name: 'Secret wine 2' }, average: 1.25, scale: null }] });
    expect(viewFor(ANNA, [one]).history.rows[0].winners[0]).not.toHaveProperty('flight');

    const several = ranked({ wines: [wine(1, { flight: 2, result: frozen(1, 1) }), wine(2, { result: frozen(1.75, 1) }), wine(3, { result: frozen(2.25, 2) })] });
    expect(viewFor(ANNA, [several]).history.rows[0].winners.map((won) => [won.flight, won.wine.name, won.average])).toEqual([[1, 'Secret wine 2', 1.75], [2, 'Secret wine 1', 1]]);
    // A place in one flight is no score: such an evening gives the group no best wine, never its worst.
    expect(viewFor(ANNA, [one, several]).best).toEqual([]);
    // The same from the entries, where the tasting was closed without its figures.
    const cutShort = ranked({ entries: [score(HANNA, 1, null, { rank: 2 }), score(HANNA, 2, null, { rank: 1 }), score(ANNA, 1, null, { rank: 2 }), score(ANNA, 2, null, { rank: 1 })] });
    expect(viewFor(ANNA, [cutShort]).history.rows[0].winners).toMatchObject([{ wine: { name: 'Secret wine 2' }, average: 1 }]);
  });

  test('a shared first place names each of the wines, up to three, and one nobody judged has no winner', () => {
    const tie = [1, 2, 3, 4].map((n) => wine(n, { result: { average: 90, count: 3, spread: 0, low: 90, high: 90, rank: 1 } }));
    expect(viewFor(ANNA, [evening({ wines: tie, entries: [] })]).history.rows[0].winners).toHaveLength(GROUP.winners);
    expect(viewFor(ANNA, [evening({ entries: [] })]).history.rows[0].winners).toEqual([]);
  });

  test('of an evening ranked in many flights the winner of each is named, and where a flight has several, up to three of it', () => {
    const won = (n, flight, rank = 1) => wine(n, { flight, result: { average: 1.5, count: 4, spread: 0.5, low: 1, high: 3, rank } });
    const five = evening({ method: 'rank', entries: [], wines: [...[1, 2, 3, 4, 5].map((n) => won(n, n)), won(6, 5, 2)] });
    expect(viewFor(ANNA, [five]).history.rows[0].winners.map((one) => [one.flight, one.wine.name])).toEqual([1, 2, 3, 4, 5].map((n) => [n, `Secret wine ${n}`]));
    const shared = evening({ method: 'rank', entries: [], wines: [won(1, 1), won(2, 1), won(3, 1), won(4, 1), won(5, 2)] });
    expect(viewFor(ANNA, [shared]).history.rows[0].winners.map((one) => one.flight)).toEqual([1, 1, 1, 2]);
  });

  test('the average of one taster is that taster\'s score, and is told to nobody who was not there', () => {
    const [won] = viewFor(ANNA, [evening({ entries: [score(HANNA, 1, 77)] })]).history.rows[0].winners;
    expect(won).toMatchObject({ wine: { name: 'Secret wine 1' }, average: null });
  });

  test('nor is the winner of a flight that one person alone ranked: it is the wine that person put first', () => {
    const alone = evening({ method: 'rank', entries: [score(HANNA, 1, null, { rank: 2 }), score(HANNA, 2, null, { rank: 1 })] });
    expect(viewFor(ANNA, [alone]).history.rows[0].winners).toEqual([]);
    const frozen = { average: 1, count: 1, spread: null, low: 1, high: 1, rank: 1 };
    expect(viewFor(ANNA, [evening({ method: 'rank', entries: [], wines: [wine(1, { result: frozen })] })]).history.rows[0].winners).toEqual([]);
  });

  test('the wine the table agreed on wins, also where one person alone placed a late bottle before it', () => {
    const frozen = (average, count, rank) => ({ average, count, spread: null, low: 1, high: 3, rank });
    const late = evening({ method: 'rank', entries: [], wines: [wine(1, { result: frozen(1.33, 3, 2) }), wine(2, { result: frozen(2.33, 3, 3) }), wine(3, { late: true, result: frozen(1, 1, 1) })] });
    expect(viewFor(ANNA, [late]).history.rows[0].winners).toMatchObject([{ wine: { name: 'Secret wine 1' }, average: 1.33 }]);
  });

  test('the history has no place, theme or join link, and nobody\'s score, note or guess', () => {
    const guessed = score(ANNA, 1, 93, { guess: { country: { id: null, name: 'Secretland' }, grapes: [] } });
    const view = viewFor(HANNA, [evening({ guessFields: [{ field: 'country', points: 10 }], entries: [score(HANNA, 1, 91), guessed] })]);
    for (const secret of ['Storgatan', 'Secret theme', 'SECRETJOIN', 'Secret note', 'Secretland', '91', '93']) expect(text(view)).not.toContain(secret);
    expect(Object.keys(view.history.rows[0]).sort()).toEqual(['canJoin', 'date', 'host', 'id', 'method', 'mine', 'mode', 'name', 'status', 'tasters', 'wines', 'winners']);
  });
});

describe('the best wines', () => {
  const scored = (scale, average, count, over = {}) => evening({
    scale, entries: [], wines: [wine(1, { result: { average, count, spread: 1, low: average, high: average, rank: 1 }, label: { name: `${average}/${scale}`, producer: '', vintage: '' } })], ...over,
  });

  test('are compared across scales, each on its own; a wine fewer than three scored is left out', () => {
    const view = viewFor(ANNA, [scored('20', 18.5, 4), scored('100', 90, 3), scored('5', 4.8, 5), scored('100', 99, 2)]);
    expect(view.best.map((one) => [one.wine.name, one.average, one.scale, one.scores])).toEqual([['4.8/5', 4.8, '5', 5], ['18.5/20', 18.5, '20', 4], ['90/100', 90, '100', 3]]);
  });

  test('of two the group liked as much the one more scored comes first, then the newer; ten at the most', () => {
    const [newer, older, more] = [scored('100', 90, 3, { name: 'Newer' }), scored('100', 90, 3, { name: 'Older' }), scored('100', 90, 6, { name: 'More' })];
    expect(viewFor(ANNA, [newer, older, more]).best.map((one) => one.tasting.name)).toEqual(['More', 'Newer', 'Older']);
    expect(viewFor(ANNA, Array.from({ length: 14 }, (_, n) => scored('100', 80 + n, 3))).best).toHaveLength(GROUP.bestWines);
  });
});

describe('the guessing record', () => {
  const COUNTRY = [{ field: 'country', points: 10 }];
  const guess = (name) => ({ country: { id: null, name }, grapes: [] });
  const GUEST = { _id: id('f', 7), user: null, guestName: 'Carla', role: 'taster', state: 'joined' };

  test('adds up what each member earned out of what there was to earn, as the table of an evening counts it, the best share first', () => {
    const right = guess('Secretland');
    const [first, second] = [
      evening({ guessFields: COUNTRY, entries: [score(HANNA, 1, 90, { guess: right }), score(HANNA, 2, 90, { guess: right }), score(ANNA, 1, 90, { guess: right }), score(ANNA, 2, 90, { guess: right })] }),
      evening({ guessFields: COUNTRY, entries: [score(ANNA, 1, 90, { guess: right })] }),
    ];
    expect(viewFor(ANNA, [first, second]).guessers).toEqual([
      { memberId: ROW[HANNA], name: 'Hanna', me: false, points: 20, of: 20, tastings: 1 },
      { memberId: ROW[ANNA], name: 'Anna', me: true, points: 30, of: 40, tastings: 2 },
    ]);
  });

  test('counts members of the group only: a guest and a taster from outside it are not in it, nor is an evening without guessing', () => {
    const others = { tasters: [seat(HANNA), GUEST, seat(OUTSIDER, { _id: id('f', 8) })], guessFields: COUNTRY };
    const entries = [score(HANNA, 1, 90, { guess: guess('France') }), ...[GUEST._id, id('f', 8)].map((taster) => ({ ...score(HANNA, 1, 90, { guess: guess('Secretland') }), taster }))];
    const view = viewFor(ANNA, [evening({ ...others, entries }), evening()]);
    expect(view.guessers.map((one) => one.name)).toEqual(['Hanna']);
    expect(text(view)).not.toMatch(/Carla|Olle/);
  });
});

describe('members who come and go', () => {
  test('one who left is in no table, and the evening they hosted has no host; nor has one whose host inherited it', () => {
    const of = group({ members: [row(HANNA), row(BEN)] });
    const bens = evening({ host: BEN, hostInherited: true, tasters: [seat(BEN, { role: 'host' }), seat(ANNA)] });
    const annas = evening({ host: ANNA, tasters: [seat(ANNA, { role: 'host' }), seat(HANNA), seat(BEN)], guessFields: [{ field: 'country', points: 10 }], entries: [score(ANNA, 1, 95)] });
    const view = viewFor(HANNA, [bens, annas], { of, candidates: [] });
    expect(view.history.rows.map((one) => one.host)).toEqual([null, null]);
    expect(view.members.map((one) => [one.name, one.tastings, one.hosted])).toEqual([['Hanna', 1, 0], ['Ben', 2, 0]]);
    expect(text(view)).not.toContain('Anna');
  });

  test('an evening that was called off has nobody who took part in it', () => {
    const view = viewFor(ANNA, [evening({ startedAt: null, entries: [] }), evening()]);
    expect(view.members.find((one) => one.name === 'Hanna')).toMatchObject({ tastings: 1, hosted: 1 });
  });

  test('Join is offered only in a planned or running tasting the asker has not said yes to, and a row opens only for who has, or still can', () => {
    const at = (status, state) => evening({ status, tasters: [seat(HANNA, { role: 'host' }), ...(state ? [seat(ANNA, { state })] : [])] });
    const rows = (status) => viewFor(ANNA, [at(status, null), at(status, 'invited'), at(status, 'declined'), at(status, 'joined'), at(status, 'waiting')]).history.rows.map((one) => [one.canJoin, one.mine]);
    for (const status of ['planned', 'running']) expect(rows(status)).toEqual([[true, null], [true, 'invited'], [true, null], [false, 'joined'], [false, 'waiting']]);
    // Nobody comes in any more: an invitation that was never answered opens nothing.
    for (const status of ['revealed', 'closed']) expect(rows(status)).toEqual([[false, null], [false, null], [false, null], [false, 'joined'], [false, null]]);
  });

  test('Join is not offered to one the host has taken out, nor to anyone once the host is not in the group; the page says neither', () => {
    const planned = (over) => evening({ status: 'planned', tasters: [seat(HANNA, { role: 'host' })], ...over });
    const offered = (user, tasting, of) => viewFor(user, [tasting], of ? { of } : {}).history.rows[0].canJoin;
    expect(offered(ANNA, planned())).toBe(true);
    expect(offered(ANNA, planned({ keptOut: [ANNA] }))).toBe(false);
    expect(offered(HANNA, planned({ keptOut: [ANNA], host: ANNA, tasters: [seat(ANNA, { role: 'host' })] }))).toBe(true);
    expect(text(viewFor(HANNA, [planned({ keptOut: [ANNA] })]).history)).not.toMatch(new RegExp(`keptOut|${ANNA}`));
    // Hanna has left, was never in it, or is only invited again.
    const without = group({ owner: ANNA, members: [row(ANNA), row(BEN)] });
    expect(offered(BEN, planned(), without)).toBe(false);
    expect(offered(BEN, planned(), group({ owner: ANNA, members: [row(ANNA), row(BEN), row(HANNA, 'invited')] }))).toBe(false);
    // One who took the evening over with somebody's account and is in the group is its host.
    expect(offered(BEN, planned({ hostInherited: true }), group({ members: [row(HANNA), row(BEN)] }))).toBe(true);
  });
});

test('the page never reads what a wine is or what anybody entered: that comes from the closed records of tastingView alone', () => {
  const source = fs.readFileSync(path.join(__dirname, 'tastingGroupView.js'), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  expect(source.match(/\b(label|answer|wineDefinition|bottle|entries|note|guess)\b/g)).toBeNull();
});
