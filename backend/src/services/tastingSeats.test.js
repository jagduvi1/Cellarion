/**
 * The rules of the seats and the waiting list on a tasting in hand
 * (services/tastingSeats): who counts as seated, the order of the line, and
 * what a yes gets. What the guarded writes make of them is in
 * services/tastingSeats.mongo.test.js.
 */
jest.mock('../models/Tasting', () => ({}));
jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('./tastingNotify', () => ({ notifySeated: jest.fn() }));

const { peopleIn, seatedIn, waitingIn, placeOf, seatFreeIn, seatOpenIn, offerIn, seatedBy, noPlaceRefusal } = require('./tastingSeats');
const { LIMITS } = require('../config/tastings');

const at = (minute) => new Date(Date.UTC(2027, 0, 15, 18, minute));
let rows = 0;
const row = (state, extra = {}) => ({ _id: `row${++rows}`, user: `user${rows}`, role: 'taster', state, ...extra });
const some = (count, state) => Array.from({ length: count }, () => row(state));
const tasting = (seats, tasters, extra = {}) => ({ seats, tasters, status: 'planned', entries: [], ...extra });

test('the host, a helper, a guest and a taster on paper each take a seat; somebody invited, waiting or who said no takes none', () => {
  const table = tasting(4, [
    row('joined', { role: 'host' }), row('joined', { role: 'helper' }), row('joined', { user: null, guestName: 'Carla' }), row('joined', { user: null, paper: true }),
    row('invited'), row('waiting'), row('declined'),
  ]);
  expect(seatedIn(table)).toBe(4);
  expect(seatFreeIn(table)).toBe(false);
  // Among the people the tasting holds at most, only the no does not count.
  expect(peopleIn(table)).toBe(6);
});

test('the line is in the order of the yes, whatever order the rows stand in; two in the same moment stand as they came', () => {
  const [late, first, sameA, sameB] = [row('waiting', { waitingSince: at(30) }), row('waiting', { waitingSince: at(1) }),
    row('waiting', { waitingSince: at(5) }), row('waiting', { waitingSince: at(5) })];
  const table = tasting(1, [row('joined', { role: 'host' }), late, sameA, sameB, first]);
  expect(waitingIn(table)).toEqual([first, sameA, sameB, late]);
  expect([first, sameA, sameB, late].map((one) => placeOf(table, one))).toEqual([1, 2, 3, 4]);
  // Somebody seated from the line keeps the mark of it, and no place.
  expect(placeOf(tasting(9, [row('joined', { waitingSince: at(1) })]), { _id: `row${rows}` })).toBeNull();
});

test('a free seat is for the first in line, and open to a newcomer only where nobody waits', () => {
  const line = [row('joined', { role: 'host' }), row('waiting', { waitingSince: at(1) })];
  expect([seatFreeIn(tasting(2, line)), seatOpenIn(tasting(2, line))]).toEqual([true, false]);
  expect(seatOpenIn(tasting(2, line.slice(0, 1)))).toBe(true);
  // No limit, set to null or never set: a seat for everyone.
  expect([seatOpenIn(tasting(null, line)), seatOpenIn(tasting(undefined, line))]).toEqual([true, true]);
});

test('another number of seats gives one to the first in line, as many as it leaves free, and only where it is more than there were', () => {
  const [ben, carla, carl] = [1, 2, 3].map((minute) => row('waiting', { waitingSince: at(minute) }));
  const table = (seats, ...seated) => tasting(seats, [carl, row('joined', { role: 'host' }), ...seated, carla, ben]);
  const full = table(2, row('joined'));
  expect(seatedBy(full, 3)).toEqual([ben]);
  expect(seatedBy(full, 4)).toEqual([ben, carla]);
  expect(seatedBy(full, null)).toEqual([ben, carla, carl]);
  for (const seats of [2, 1]) expect(seatedBy(full, seats)).toEqual([]);
  // A seat that is free while people wait is the host's to give: fewer seats give it to nobody.
  expect([seatedBy(table(4, row('joined')), 3), seatedBy(table(4, row('joined')), 5)]).toEqual([[], [ben, carla, carl]]);
  // More seats, and still no more than there are people at the table.
  expect(seatedBy(table(1, row('joined'), row('joined')), 3)).toEqual([]);
});

describe('what a yes gets', () => {
  const host = () => row('joined', { role: 'host' });
  const offers = (table) => [offerIn(table, { newcomer: true }), offerIn(table)];

  test('a seat while one is free, and a place in the line when none is, for a newcomer and somebody invited alike', () => {
    expect(offers(tasting(null, [host()]))).toEqual(['seat', 'seat']);
    expect(offers(tasting(2, [host()]))).toEqual(['seat', 'seat']);
    expect(offers(tasting(1, [host()]))).toEqual(['waiting', 'waiting']);
    expect(offers(tasting(1, [host()], { status: 'running' }))).toEqual(['waiting', 'waiting']);
    // A limit lowered under the people at the table is a full table.
    expect(offers(tasting(1, [host(), row('joined')]))).toEqual(['waiting', 'waiting']);
  });

  test('a full line adds nobody who comes by the link, and still somebody the host invited', () => {
    expect(offers(tasting(1, [host(), ...some(LIMITS.waiting - 1, 'waiting')]))).toEqual(['waiting', 'waiting']);
    expect(offers(tasting(1, [host(), ...some(LIMITS.waiting, 'waiting')]))).toEqual(['none', 'waiting']);
  });

  test('a tasting that holds as many people as it can takes no newcomer, neither to a seat nor to the line', () => {
    const crowd = [host(), ...some(LIMITS.tasters - 1, 'invited')];
    expect(offers(tasting(null, crowd))).toEqual(['none', 'seat']);
    expect(offers(tasting(1, crowd))).toEqual(['none', 'waiting']);
    // A no takes no room.
    expect(offers(tasting(null, [host(), ...some(LIMITS.tasters - 2, 'invited'), ...some(5, 'declined')]))).toEqual(['seat', 'seat']);
  });

  test('nothing once the results are out or the tasting is closed: no line, and no seat either, not even a free one', () => {
    for (const status of ['revealed', 'closed']) {
      for (const seats of [1, 2, null]) expect([status, seats, ...offers(tasting(seats, [host()], { status }))]).toEqual([status, seats, 'none', 'none']);
    }
  });

  test('a yes that found no place is told why: closed, the results are out, full, or that the tasting has moved', () => {
    const code = (...args) => noPlaceRefusal(...args).error.code;
    expect(code(tasting(1, [host()], { status: 'closed' }))).toBe('tasting_closed');
    expect(code(tasting(2, [host()], { status: 'revealed' }))).toBe('tasting_not_running');
    expect(code(tasting(1, [host(), ...some(LIMITS.waiting, 'waiting')]), { newcomer: true })).toBe('tasting_full');
    expect(code(tasting(1, [host()]))).toBe('tasting_changed');
  });
});
