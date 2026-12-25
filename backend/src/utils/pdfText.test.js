/** What the PDF's built-in fonts can print, and what stands in for the rest. */
const { pdfText } = require('./pdfText');

test('what the fonts have stays as it is, the signs beyond Latin-1 included', () => {
  const text = 'Rosé 13,5 % — “Côte” … 12 € ½ Žižka Œuf';
  expect(pdfText(text)).toBe(text);
  expect(pdfText('')).toBe('');
});

test('a letter loses an accent the fonts do not have, however it was typed', () => {
  expect(pdfText('Tőke, Grüner, Mačka')).toBe('Toke, Grüner, Macka');
  expect(pdfText('Cafe\u0301 Mac\u030cka')).toBe('Café Macka');
});

test('any other sign is a question mark, never an unrelated character', () => {
  expect(pdfText('★★★')).toBe('???');
  expect(pdfText('≥ 5, ≠ 3 ✓')).toBe('? 5, ? 3 ?');
  expect(pdfText('Σαντορίνη')).toBe('?????????');
  // An emoji is one sign; its joiners, selectors and control characters are none.
  expect(pdfText('🍷\ufe0f good\u0007')).toBe('? good');
});
