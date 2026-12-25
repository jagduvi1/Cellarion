/**
 * utils/labelPhotoAddress — the address a label photo opens to.
 *
 * WHY THIS TEST EXISTS:
 * An <img> sends no sign-in, so this address is all that stands between a member's
 * label photo and anybody. It must open one photo, for a day or two, and nothing else
 * may stand in for it. That the folder asks for it is middleware/uploadsStatic.test.js.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'label-photo-suite';
const { labelPhotoAddress, opensLabelPhoto } = require('./labelPhotoAddress');

const DAY = 24 * 60 * 60 * 1000;
const NOON = Date.parse('2026-12-25T12:00:00Z');
const URL_OF = (file) => `/api/uploads/scans/${file}`;
const asked = (address) => {
  const url = new URL(address, 'http://cellarion.test');
  return [url.pathname.replace('/api/uploads/scans/', ''), Object.fromEntries(url.searchParams)];
};

test('it opens its photo for at least a day and at most two, and is the same all day', () => {
  const address = labelPhotoAddress(URL_OF('a.webp'), NOON);
  const [file, query] = asked(address);
  expect(file).toBe('a.webp');
  for (const at of [NOON, NOON + DAY]) expect(opensLabelPhoto(file, query, at)).toBe(true);
  expect(opensLabelPhoto(file, query, NOON + 2 * DAY)).toBe(false);

  expect(labelPhotoAddress(URL_OF('a.webp'), NOON + 11 * 3600 * 1000)).toBe(address);
  expect(labelPhotoAddress(URL_OF('a.webp'), NOON + DAY)).not.toBe(address);
});

test('nothing else stands in for it: another photo, a later end, a part of it, or anything that is no text', () => {
  const [file, query] = asked(labelPhotoAddress(URL_OF('a.webp'), NOON));
  const refused = [
    ['b.webp', query],
    [file, { ...query, until: String(Number(query.until) + DAY) }],
    [file, { ...query, sig: query.sig.slice(0, -1) }],
    [file, { ...query, sig: `${query.sig.slice(0, -1)}${query.sig.endsWith('0') ? '1' : '0'}` }],
    [file, { ...query, sig: '' }],
    [file, { ...query, sig: [query.sig] }],
    [file, { ...query, until: [query.until] }],
    [file, { sig: query.sig }],
    [file, { until: query.until }],
    [file, {}],
    [file, undefined],
  ];
  for (const [name, given] of refused) expect([name, given, opensLabelPhoto(name, given, NOON)]).toEqual([name, given, false]);
});

test('any other address comes back as it is', () => {
  for (const url of ['/api/uploads/originals/a.webp', '/api/uploads/processed/a.webp', 'https://example.com/a.jpg', null, undefined]) {
    expect(labelPhotoAddress(url, NOON)).toBe(url);
  }
});
