const { editDistance } = require('./textDistance');

test('counts a swap as one, and measures a prefix for the last word', () => {
  const chars = (s) => Array.from(s);
  expect(editDistance(chars('chardonany'), chars('chardonnay'), 2, false)).toBe(1);
  expect(editDistance(chars('margo'), chars('margaux'), 1, true)).toBe(1);
  expect(editDistance(chars('margo'), chars('margaux'), 1, false)).toBe(2);
});

test('two strings are measured like two lists of characters', () => {
  expect(editDistance('chardonany', 'chardonnay', 2)).toBe(1);
  expect(editDistance('', 'abc', 3)).toBe(3);
  expect(editDistance('margaux', 'margaux', 0)).toBe(0);
});

test('past the most that counts it says one more than that, however far the two are', () => {
  expect(editDistance('pauillac', 'margaux', 2)).toBe(3);
  expect(editDistance('a', 'abcdefgh', 1)).toBe(2);
});

// The function leaves out the cells far from the diagonal; this is the whole table.
test('up to `max` the distance is the one the whole table gives', () => {
  const whole = (a, b, prefix) => {
    const table = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (__, j) => (i === 0 ? j : j === 0 ? i : 0)));
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        table[i][j] = Math.min(table[i - 1][j] + 1, table[i][j - 1] + 1, table[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) table[i][j] = Math.min(table[i][j], table[i - 2][j - 2] + 1);
      }
    }
    return prefix ? Math.min(...table[a.length]) : table[a.length][b.length];
  };
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const word = () => Array.from({ length: random(10) }, () => 'abc'[random(3)]).join('');
  const wrong = [];
  for (let n = 0; n < 20000; n++) {
    const [a, b, max, prefix] = [word(), word(), random(4), random(2) === 1];
    const [is, expected] = [editDistance(a, b, max, prefix), whole(a, b, prefix)];
    if (expected <= max ? is !== expected : is <= max) wrong.push({ a, b, max, prefix, is, expected });
  }
  expect(wrong).toEqual([]);
});
