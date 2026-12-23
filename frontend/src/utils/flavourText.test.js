/**
 * A flavour word on the screen is a flavour word on the server.
 *
 * WHY THIS TEST EXISTS:
 * The field at the table takes a word only if it is one, and the server refuses
 * what is none (backend/src/utils/flavourText.js). A word the phone takes and the
 * server refuses would be lost at a table, and two that are one word on one side
 * alone would never count as sent. So both files are run over the same words.
 */
import backend from '../../../backend/src/utils/flavourText.js';
import * as here from './flavourText';

const TYPED = [
  'cherry', 'Cherries', ' dark   cherry ', 'våt ull', 'Crème brûlée', 'cre\u0300me', "fleur d'oranger", 'hallon’s', 'after-eight', 'red fruits', 'red fruit', 'épices', 'grass', 'gas', 'ros', 'soy', 'soys',
  'Bjørnebær', 'Süßholz', 'æble', 'вишня', 'слива', 'ёжевика', 'さくら', 'พริก', 'İncir',
  '5 spice', '100% cocoa', 'anna@example.org', '070 123 45 67', 'example.org/x', 'a:b', '<b>tar</b>', 'cherry, tar', '-tar', 'tar-', 'one two three four five', 'one two three four', 'x', '', '  ', '\u0301\u0301', 'x'.repeat(40), 'x'.repeat(41),
  '\u3164\u3164', '\u115f\u1160', 'cherry\u3164', 'cher\u034fry', 'tar\ufe0f',
  7, null, undefined, ['tar'], { name: 'tar' },
];

test('the same words are flavours, spelled the same once they are cleaned', () => {
  expect(here.FLAVOUR_TEXT).toEqual({ ...backend.FLAVOUR_TEXT });
  for (const raw of TYPED) expect([raw, here.cleanFlavour(raw)]).toEqual([raw, backend.cleanFlavour(raw)]);
  expect(TYPED.filter((raw) => here.cleanFlavour(raw).name).length).toBeGreaterThan(20);
});

test('the same two are one word, and the same two are near each other', () => {
  const texts = TYPED.filter((raw) => typeof raw === 'string');
  for (const text of texts) {
    expect([text, here.foldFlavour(text), here.flavourParts(text), here.flavourId({ name: text })]).toEqual([text, backend.foldFlavour(text), backend.flavourParts(text), backend.flavourId({ name: text })]);
    for (const other of texts) expect([text, other, here.overlaps(text, other)]).toEqual([text, other, backend.overlaps(text, other)]);
  }
  expect(here.flavourId({ key: 'cherry', name: 'körsbär' })).toBe(backend.flavourId({ key: 'cherry', name: 'körsbär' }));
  expect(here.flavourId({ name: 'Cherries' })).toBe(here.flavourId({ name: 'cherry' }));
});
