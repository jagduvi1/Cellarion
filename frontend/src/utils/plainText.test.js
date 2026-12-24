import { isSameText } from './plainText';

// The server writes some things down another way than they were typed (backend
// utils/plainText). They are the same text, and a different one is not.

test.each([
  ['A<B<C, and more', 'A < B < C, and more'],
  ['one\r\ntwo\n\n\n\nthree\tfour ', 'one\ntwo\n\nthree four'],
  ['\u202Equiet\u202C \u0007', 'quiet'],
  ['', undefined],
  ['a <3 for it', 'a <3 for it'],
])('%j is kept as it was typed: the server has it as %j', (typed, stored) => {
  expect(isSameText(typed, stored)).toBe(true);
});

test.each([
  ['a <b>fine</b> wine', 'a fine wine'],
  ['tar and roses', 'tar'],
  ['A<B', 'A>B'],
  ['tar', ''],
])('%j is not what the server has as %j', (typed, stored) => {
  expect(isSameText(typed, stored)).toBe(false);
});
