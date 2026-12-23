import { memoryStorage, blockedStorage } from '../components/tastings/__fixtures__/tasting';
import {
  GUEST, readGuestKey, writeGuestKey, readJoinedTasting, writeJoinedTasting, forgetGuestSeat, readMove, writeMove,
  readUnsent, keepUnsent, forgetUnsent, forgetAccountsUnsent, countUnsent, sweepUnsent, handOverUnsent,
} from './tastingStore';

// What a tasting keeps on the device: a guest's seat (the key, and where the
// join link led), and the entries not sent yet, each under the name of whoever
// entered it.

const KEY = `ctg_${'b'.repeat(64)}`;
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('with storage that works', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));

  test('a seat is the key and the note of where the link led', () => {
    writeGuestKey('t1', KEY);
    writeJoinedTasting('CODE1', 't1');
    expect(readGuestKey('t1')).toBe(KEY);
    expect(readJoinedTasting('CODE1')).toBe('t1');
  });

  test('a seat that is gone is forgotten whole, found from the tasting alone', () => {
    writeGuestKey('t1', KEY);
    writeJoinedTasting('CODE1', 't1');
    writeGuestKey('t2', KEY);
    writeJoinedTasting('CODE2', 't2');
    forgetGuestSeat('t1');
    expect(readGuestKey('t1')).toBeNull();
    expect(readJoinedTasting('CODE1')).toBeNull();
    expect(window.localStorage.size).toBe(3);
    // Another tasting's seat is not touched.
    expect(readGuestKey('t2')).toBe(KEY);
    expect(readJoinedTasting('CODE2')).toBe('t2');
  });

  test('drafts are kept per person, tasting and set, one at a time, and an empty set leaves nothing behind', () => {
    keepUnsent('u1', 't1', 'me', 'C', { score: 90, at: 1 });
    keepUnsent('u1', 't1', 'me', 'D', { note: 'tar', at: 2 });
    expect(readUnsent('u1', 't1', 'me')).toEqual({ C: { score: 90, at: 1 }, D: { note: 'tar', at: 2 } });
    for (const other of [['u2', 't1', 'me'], ['u1', 't2', 'me'], ['u1', 't1', 'paper'], [GUEST, 't1', 'me']]) expect(readUnsent(...other)).toEqual({});
    keepUnsent('u1', 't1', 'me', 'C', undefined);
    keepUnsent('u1', 't1', 'me', 'never.kept', undefined);
    expect(readUnsent('u1', 't1', 'me')).toEqual({ D: { note: 'tar', at: 2 } });
    keepUnsent('u1', 't1', 'me', 'D', undefined);
    expect(window.localStorage.size).toBe(0);
  });

  test('of one tasting only the person whose seat is gone loses what they entered', () => {
    keepUnsent('u1', 't1', 'me', 'C', { score: 90, at: 1 });
    keepUnsent('u1', 't1', 'paper', 'olga/C', { note: 'her words', at: 3 });
    keepUnsent('u1', 't1', 'forms', 'setting.name', 'Barolo night');
    // Not the tasting whose id only begins the same, nor anybody else who uses this device.
    keepUnsent('u1', 't10', 'me', 'A', { score: 80, at: 4 });
    keepUnsent('u2', 't1', 'me', 'A', { score: 70, at: 5 });
    keepUnsent(GUEST, 't1', 'me', 'A', { score: 60, at: 6 });
    forgetUnsent('u1', 't1');
    for (const set of ['me', 'paper', 'forms']) expect(readUnsent('u1', 't1', set)).toEqual({});
    expect([readUnsent('u1', 't10', 'me'), readUnsent('u2', 't1', 'me'), readUnsent(GUEST, 't1', 'me')]).toEqual([
      { A: { score: 80, at: 4 } }, { A: { score: 70, at: 5 } }, { A: { score: 60, at: 6 } },
    ]);
  });

  test('at sign-out every account\'s goes, which is what is counted before it; a guest\'s stays with its seat', () => {
    keepUnsent('u1', 't1', 'me', 'C', { score: 90, at: 1 });
    keepUnsent('u1', 't1', 'me', 'D', { note: 'tar', at: 2 });
    keepUnsent('u1', 't2', 'forms', 'setting.name', 'Barolo night');
    keepUnsent('u2', 't1', 'paper', 'olga/C', { note: 'her words', at: 3 });
    writeGuestKey('t3', KEY);
    keepUnsent(GUEST, 't3', 'me', 'A', { score: 60, at: 6 });
    writeMove('t3', 'u1');
    window.localStorage.setItem('theme', 'dark');
    expect(countUnsent()).toBe(4);
    forgetAccountsUnsent();
    expect(countUnsent()).toBe(0);
    expect(readMove('t3')).toBeNull();
    expect(window.localStorage.size).toBe(3);
    expect(readGuestKey('t3')).toBe(KEY);
    expect(readUnsent(GUEST, 't3', 'me')).toEqual({ A: { score: 60, at: 6 } });
    expect(window.localStorage.getItem('theme')).toBe('dark');
  });

  test('what another page stored is read, not an older copy of this page\'s own', () => {
    keepUnsent('u1', 't1', 'me', 'C', { score: 90, at: 1 });
    // Another tab sent it and cleared the stored drafts.
    window.localStorage.clear();
    expect(readUnsent('u1', 't1', 'me')).toEqual({});
  });

  describe('a guest\'s seat that went to an account', () => {
    beforeEach(() => {
      writeGuestKey('t1', KEY);
      keepUnsent(GUEST, 't1', 'me', 'C', { score: 90, at: 5 });
      keepUnsent(GUEST, 't1', 'forms', 'answer.w1', { price: 45 });
      keepUnsent(GUEST, 't2', 'me', 'C', { score: 50, at: 5 });
    });

    test('takes along what was not sent, over an older entry of the account and not over a newer one', () => {
      keepUnsent('u1', 't1', 'me', 'B', { score: 70, at: 1 });
      keepUnsent('u1', 't1', 'me', 'C', { score: 80, at: 4 });
      keepUnsent('u1', 't1', 'me', 'D', { score: 81, at: 9 });
      keepUnsent(GUEST, 't1', 'me', 'D', { score: 91, at: 8 });
      writeMove('t1', 'u1');
      expect(handOverUnsent('t1')).toBe('u1');
      expect(readUnsent('u1', 't1', 'me')).toEqual({ B: { score: 70, at: 1 }, C: { score: 90, at: 5 }, D: { score: 81, at: 9 } });
      expect(readUnsent('u1', 't1', 'forms')).toEqual({ 'answer.w1': { price: 45 } });
      expect([readUnsent(GUEST, 't1', 'me'), readUnsent(GUEST, 't1', 'forms')]).toEqual([{}, {}]);
      // Another tasting's seat is still the guest's.
      expect(readUnsent(GUEST, 't2', 'me')).toEqual({ C: { score: 50, at: 5 } });
    });

    test('one that went to no account hands over nothing, and a new seat in the same tasting has gone nowhere', () => {
      expect(handOverUnsent('t1')).toBeNull();
      writeMove('t1', 'u1');
      writeMove('t1', null);
      expect(handOverUnsent('t1')).toBeNull();
      writeMove('t1', 'u1');
      writeGuestKey('t1', `ctg_${'c'.repeat(64)}`);
      expect(readMove('t1')).toBeNull();
      expect(readUnsent(GUEST, 't1', 'me')).toEqual({ C: { score: 90, at: 5 } });
    });
  });

  test('what nobody came back for is swept: another\'s after a month while somebody is signed in, anyone\'s after three', () => {
    const now = Date.parse('2027-06-01T12:00:00Z');
    vi.useFakeTimers();
    const leave = (by, daysAgo) => { vi.setSystemTime(now - daysAgo * DAY); keepUnsent(by, `t${daysAgo}`, 'me', 'C', { score: 90, at: 1 }); };
    const left = () => ['u1', 'u2', GUEST].flatMap((by) => [29, 31, 89, 91].filter((days) => Object.keys(readUnsent(by, `t${days}`, 'me')).length).map((days) => `${by} ${days}`));
    const leaveAll = () => ['u1', 'u2', GUEST].forEach((by) => [29, 31, 89, 91].forEach((days) => leave(by, days)));
    leaveAll();
    // From a time when a set did not say how old it is: nobody can tell, so it goes.
    window.localStorage.setItem('cellarion.tasting.drafts.t1.me', JSON.stringify({ C: { score: 1, at: 1 } }));
    vi.setSystemTime(now);
    sweepUnsent(null);
    expect(left()).toEqual(['u1 29', 'u1 31', 'u1 89', 'u2 29', 'u2 31', 'u2 89', `${GUEST} 29`, `${GUEST} 31`, `${GUEST} 89`]);
    expect(window.localStorage.getItem('cellarion.tasting.drafts.t1.me')).toBeNull();
    sweepUnsent('u1');
    expect(left()).toEqual(['u1 29', 'u1 31', 'u1 89', 'u2 29', `${GUEST} 29`]);
  });
});

describe('with storage blocked', () => {
  beforeEach(() => vi.stubGlobal('localStorage', blockedStorage()));
  afterEach(() => { forgetGuestSeat('t9'); forgetUnsent('u1', 't9'); });

  test('the seat and the drafts are held for as long as the page is open', () => {
    writeGuestKey('t9', KEY);
    writeJoinedTasting('CODE9', 't9');
    keepUnsent('u1', 't9', 'me', 'C', { score: 88, at: 1 });
    expect(readGuestKey('t9')).toBe(KEY);
    expect(readJoinedTasting('CODE9')).toBe('t9');
    expect(readUnsent('u1', 't9', 'me')).toEqual({ C: { score: 88, at: 1 } });
    expect(countUnsent()).toBe(1);
  });

  test('and forgotten like any other', () => {
    writeGuestKey('t9', KEY);
    writeJoinedTasting('CODE9', 't9');
    forgetGuestSeat('t9');
    expect(readGuestKey('t9')).toBeNull();
    expect(readJoinedTasting('CODE9')).toBeNull();
  });
});
