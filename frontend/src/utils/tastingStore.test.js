import { memoryStorage, blockedStorage } from '../components/tastings/__fixtures__/tasting';
import {
  readGuestKey, writeGuestKey, readJoinedTasting, writeJoinedTasting, forgetGuestSeat, readDrafts, writeDrafts, readUnsentForms, keepUnsent, forgetUnsent, countUnsent,
} from './tastingStore';

// What a tasting keeps on the device: a guest's seat (the key, and where the
// join link led), and the entries not sent yet.

const KEY = `ctg_${'b'.repeat(64)}`;

afterEach(() => vi.unstubAllGlobals());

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

  test('drafts are kept per tasting and taster, and an empty set leaves nothing behind', () => {
    writeDrafts('t1', 'me', { C: { score: 90, at: 1 } });
    expect(readDrafts('t1', 'me')).toEqual({ C: { score: 90, at: 1 } });
    expect(readDrafts('t1', 'other')).toEqual({});
    writeDrafts('t1', 'me', {});
    expect(window.localStorage.size).toBe(0);
  });

  test('what a form saved is kept by its name until it is forgotten, and the last one leaves nothing behind', () => {
    keepUnsent('t1', 'setting.name', 'Barolo night');
    keepUnsent('t1', 'answer.w1', { price: 45 });
    expect(readUnsentForms('t1')).toEqual({ 'setting.name': 'Barolo night', 'answer.w1': { price: 45 } });
    expect(readUnsentForms('t2')).toEqual({});
    keepUnsent('t1', 'setting.name', undefined);
    keepUnsent('t1', 'never.kept', undefined);
    expect(readUnsentForms('t1')).toEqual({ 'answer.w1': { price: 45 } });
    keepUnsent('t1', 'answer.w1', undefined);
    expect(window.localStorage.size).toBe(0);
  });

  test('what was not sent is counted, and forgotten for one tasting or for all of them; a seat is no draft', () => {
    writeDrafts('t1', 'me', { C: { score: 90, at: 1 }, D: { note: 'tar', at: 2 } });
    writeDrafts('t1', 'paper', { 'olga/C': { note: 'her words', at: 3 } });
    keepUnsent('t1', 'setting.name', 'Barolo night');
    writeDrafts('t10', 'me', { A: { score: 80, at: 4 } });
    writeGuestKey('t1', KEY);
    window.localStorage.setItem('theme', 'dark');
    expect(countUnsent()).toBe(5);

    // Not the tasting whose id only begins the same.
    forgetUnsent('t1');
    expect(countUnsent()).toBe(1);
    expect(readDrafts('t10', 'me')).toEqual({ A: { score: 80, at: 4 } });
    forgetUnsent();
    expect(countUnsent()).toBe(0);
    expect(readGuestKey('t1')).toBe(KEY);
    expect(window.localStorage.getItem('theme')).toBe('dark');
  });

  test('what another page stored is read, not an older copy of this page\'s own', () => {
    writeDrafts('t1', 'me', { C: { score: 90, at: 1 } });
    // Another tab sent it and cleared the stored drafts.
    window.localStorage.clear();
    expect(readDrafts('t1', 'me')).toEqual({});
  });
});

describe('with storage blocked', () => {
  beforeEach(() => vi.stubGlobal('localStorage', blockedStorage()));
  afterEach(() => { forgetGuestSeat('t9'); writeDrafts('t9', 'me', {}); });

  test('the seat and the drafts are held for as long as the page is open', () => {
    writeGuestKey('t9', KEY);
    writeJoinedTasting('CODE9', 't9');
    writeDrafts('t9', 'me', { C: { score: 88, at: 1 } });
    expect(readGuestKey('t9')).toBe(KEY);
    expect(readJoinedTasting('CODE9')).toBe('t9');
    expect(readDrafts('t9', 'me')).toEqual({ C: { score: 88, at: 1 } });
  });

  test('and forgotten like any other', () => {
    writeGuestKey('t9', KEY);
    writeJoinedTasting('CODE9', 't9');
    forgetGuestSeat('t9');
    expect(readGuestKey('t9')).toBeNull();
    expect(readJoinedTasting('CODE9')).toBeNull();
  });
});
