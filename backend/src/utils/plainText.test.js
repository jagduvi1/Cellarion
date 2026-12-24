/**
 * What a person types into a tasting is kept as they typed it (utils/plainText):
 * a comparison of two glasses is no markup, and what is markup, or turns a line
 * around, does not get in.
 */
const { plainText } = require('./plainText');

test.each([
  ['A<B<C, and more', 'A < B < C, and more'],
  ['By score it was A<B.\n\nThen came D.', 'By score it was A < B.\n\nThen came D.'],
  ['A<B and C=D, so B>A', 'A < B and C=D, so B>A'],
  ['a <3 for it, 12 < 13, drink <2030', 'a <3 for it, 12 < 13, drink <2030'],
  ['<Château X', '< Château X'],
])('nothing after a "<" is lost: %j', (raw, kept) => {
  expect(plainText(raw)).toBe(kept);
  // What is stored and sent again is what is stored: an edit does not grow it.
  expect(plainText(kept)).toBe(kept);
});

test('real markup goes, and none is made of what is left', () => {
  expect(plainText('A <b>fine</b> <a href="https://example.com">wine</a><script>alert(1)</script>')).toBe('A fine winealert(1)');
  for (const gone of ['\u0001', '\u0007', '\u202A', '\u202E', '\u2066', '\u0085']) {
    for (const raw of [`<${gone}script>alert(1)<${gone}/script>`, `<${gone}<b>img src=x onerror=alert(1)>`]) expect(plainText(raw)).not.toMatch(/<[a-z/!?]|[\p{Cc}\u202A-\u202E\u2066-\u2069]/iu);
  }
});

test('line breaks stay, a tab is a space, and the marks that turn a line around go', () => {
  expect(plainText(' one\r\ntwo\n\n\n\nthree\tfour \u202Eevil\u202C ')).toBe('one\ntwo\n\nthree four evil');
});

test('a text that is too long is refused whole and never cut', () => {
  expect(plainText('x'.repeat(20), 20)).toHaveLength(20);
  expect(plainText('x'.repeat(21), 20)).toBeNull();
  // Also where what is over the length would have been dropped unread.
  expect(plainText(`${' '.repeat(10000)}the point`)).toBeNull();
  expect(plainText('A<B'.repeat(3000))).toBeNull();
});
