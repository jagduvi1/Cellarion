/**
 * The note a line of a wine list shows: which of its bottles' notes, and how
 * much of it.
 */
const { MAX_NOTE_LENGTH, shortNote, noNotesYet, countNote, noteToShow } = require('./wineListNote');

const at = (day, id = 'a') => ({ at: new Date(Date.UTC(2020, 0, day)), id: id.repeat(24) });
/** Counts bottles, { note, at, id } each, into one line, in the order given. */
const count = (bottles) => {
  const line = noNotesYet();
  for (const bottle of bottles) countNote(line, bottle);
  return line;
};
/** The note of a line that has each [text, number of bottles, added last]; the order the bottles arrive in must not matter. */
const lineOf = (...stored) => {
  const bottles = stored.flatMap(([note, n, last]) => [
    ...Array.from({ length: n - 1 }, () => ({ note, id: '0'.repeat(24) })), { note, ...last },
  ]);
  const shown = noteToShow(count(bottles));
  expect(noteToShow(count([...bottles].reverse()))).toBe(shown);
  return shown;
};

describe('which note', () => {
  test('the one most bottles have, not the newest', () => {
    expect(lineOf(['Lamb', 3, at(1)], ['Duck', 1, at(9)], ['Fish', 2, at(8)])).toBe('Lamb');
  });

  test('of two as common, the one on the bottle added last; of the same moment, the higher id', () => {
    expect(lineOf(['Lamb', 2, at(1)], ['Duck', 2, at(9)], ['Fish', 1, at(20)])).toBe('Duck');
    expect(lineOf(['Lamb', 1, at(5, 'b')], ['Duck', 1, at(5, 'a')])).toBe('Lamb');
    // A bottle without a date counts as the oldest.
    for (const never of [null, undefined]) {
      expect(lineOf(['Lamb', 1, { at: never, id: 'f'.repeat(24) }], ['Duck', 1, at(1)])).toBe('Duck');
    }
  });

  test('notes that print the same are one note, with all its bottles and the newest of them', () => {
    expect(lineOf(['Caf\u00e9  lamb', 1, at(1)], [' Cafe\u0301\r\nlamb ', 1, at(2)], ['Duck', 1, at(9)])).toBe('Caf\u00e9 lamb');
    expect(lineOf(['Lamb', 1, at(1)], ['Lamb\n', 1, at(9)], ['Duck', 2, at(5)])).toBe('Lamb');
  });

  test('a note of white space is none, whatever the number of bottles with it', () => {
    expect(lineOf([' \n\t\u00a0', 9, at(9)], ['Lamb', 1, at(1)])).toBe('Lamb');
    expect(lineOf([' \n', 1, at(1)])).toBe('');
    expect(lineOf()).toBe('');
  });

  test('two that begin alike are two notes, also when what is shown of them is the same', () => {
    const start = 'word '.repeat(120);
    expect(lineOf([`${start}one`, 1, at(8)], [`${start}two`, 1, at(9)], ['Duck', 2, at(1)])).toBe('Duck');
  });
});

describe('counted one bottle at a time', () => {
  test('gives the same note as sorting them all at the end, for any bottles in any order', () => {
    let seed = 7;
    const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let round = 0; round < 400; round++) {
      const bottles = Array.from({ length: 1 + random(9) }, (_, i) => ({
        note: ['Lamb', 'Duck', ' Lamb\n', 'Fish', ''][random(5)],
        at: random(4) ? new Date(Date.UTC(2020, 0, 1 + random(3))) : undefined,
        id: String(i).padStart(24, '0'),
      })).sort(() => random(3) - 1);

      const byNote = new Map();
      for (const b of bottles) if (b.note.trim()) byNote.set(b.note.trim(), [...(byNote.get(b.note.trim()) || []), b]);
      const newest = (held) => Math.max(...held.map((b) => Number(b.at || 0) * 100 + Number(b.id)));
      const [best] = [...byNote].sort(([, a], [, b]) => b.length - a.length || newest(b) - newest(a));
      expect(noteToShow(count(bottles))).toBe(best ? best[0] : '');
    }
  });

  test('keeps the text of the leading note only: a line can have thousands of long ones', () => {
    const long = (i) => `${i} ${'word '.repeat(900)}`.trim();
    const line = count(Array.from({ length: 50 }, (_, i) => ({ note: long(i), ...at(i + 1) })));
    expect(noteToShow(line)).toBe(shortNote(long(49)));
    expect(line.counted.size).toBe(50);
    expect(JSON.stringify([...line.counted, line.leader]).length).toBeLessThan(50 * 200);
  });
});

describe('how much of it', () => {
  test('a note of the full length is shown whole', () => {
    const full = `${'abcd '.repeat(99)}abcde`;
    expect(full).toHaveLength(MAX_NOTE_LENGTH);
    expect(shortNote(full)).toBe(full);
  });

  test('a longer one ends after the last whole word that fits, with "…" inside the limit', () => {
    const words = 'abcd '.repeat(200).trim(); // a word ends at 499, the last place before the "…"
    expect(shortNote(words)).toBe(`${words.slice(0, 499)}…`);
    expect(shortNote(words)).toHaveLength(MAX_NOTE_LENGTH);
    expect(shortNote(`x${words}`)).toBe(`x${words.slice(0, 494)}…`);
    expect(shortNote(`Short ${'x'.repeat(600)}`)).toBe('Short…');
  });

  test('one word longer than all the room is cut where the room ends, never inside a sign', () => {
    expect(shortNote('x'.repeat(501))).toBe(`${'x'.repeat(499)}…`);
    const cups = shortNote('🍷'.repeat(300)); // each is two units: the 499th is the first half of one
    expect(cups).toBe(`${'🍷'.repeat(249)}…`);
  });
});
