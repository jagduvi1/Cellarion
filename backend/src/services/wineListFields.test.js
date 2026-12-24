/**
 * The list owner's own data fields on a rendered wine list: the headings, the
 * sort and the texts on each wine (utils/wineListFields through
 * services/wineListPdf.buildSections), and how the PDF lays those texts out.
 *
 * The sections come from wineListSections.fixture.json, which the frontend
 * asserts against its own copy of these rules (utils/wineListFields.test.js
 * there): the editor's preview and the printed list must agree.
 */
const { execFileSync } = require('child_process');
const path = require('path');
const PDFDocument = require('pdfkit');
const fixture = require('./wineListSections.fixture.json');
const { buildSections, resolveEntry, groupingLevels, generateWineListPdf } = require('./wineListPdf');
const { entryKey } = require('./wineListData');
const { fieldRef } = require('../utils/wineListFields');

const lineKey = (line) => entryKey({ wine: line.wine._id, vintage: line.vintage, bottleSize: line.bottleSize });
const wineMap = new Map(fixture.lines.map((l) => [lineKey(l), { wine: l.wine, stock: l.stock, avgPrice: l.avgPrice }]));
const ownFields = {
  keys: new Map(fixture.keys.map((k) => [fieldRef(k._id), k])),
  values: new Map(fixture.lines.filter((l) => l.fieldValues).map((l) => [lineKey(l), l.fieldValues])),
};

const outline = (sections) => sections.map((s) => ({
  title: s.title,
  level: s.level,
  wines: s.wines.map((w) => ({
    name: w.name,
    ...(w.fieldsBefore ? { fieldsBefore: w.fieldsBefore } : {}),
    ...(w.fieldsBelow ? { fieldsBelow: w.fieldsBelow } : {}),
  })),
}));

describe('the sections both renderers must give', () => {
  test.each(fixture.cases.map((c) => [c.name, c]))('%s', (_name, { list, expected }) => {
    expect(outline(buildSections(list, wineMap, ownFields))).toEqual(expected);
  });

  test('the order in which the values of a line arrive changes nothing', () => {
    const reversed = new Map([...ownFields.values].map(([line, values]) => [
      line, Object.fromEntries(Object.entries(values).map(([id, held]) => [id, [...held].reverse()])),
    ]));
    for (const { list, expected } of fixture.cases) {
      expect(outline(buildSections(list, wineMap, { ...ownFields, values: reversed }))).toEqual(expected);
    }
  });
});

describe('a list rendered without the own fields loaded', () => {
  test('falls back as for a field that is gone: no level, no sort, no text', () => {
    const { list } = fixture.cases[0];
    const sections = buildSections({ ...list, layout: { wineFields: [{ field: list.autoGrouping.levels[0], place: 'below' }] } }, wineMap);
    expect(sections.map((s) => s.title)).toEqual(['White Wines', 'Rosé Wines', 'Red Wines']);
    expect(sections.flatMap((s) => s.wines).some((w) => 'fieldsBelow' in w || 'fieldValues' in w)).toBe(false);
  });

  test('an entry of a list without own fields has the shape it always had', () => {
    const entry = { wine: fixture.lines[0].wine._id, vintage: '2021', bottleSize: '750ml' };
    expect(Object.keys(resolveEntry(entry, wineMap)).filter((k) => k.startsWith('field'))).toEqual([]);
  });

  test('groupingLevels keeps an own field only when it is told the field is there and can be a heading', () => {
    const [shelf, bin] = fixture.keys.map((k) => fieldRef(k._id));
    expect(groupingLevels({ levels: [shelf, 'country'] })).toEqual(['country']);
    expect(groupingLevels({ levels: [shelf, bin, 'country'] }, ownFields.keys)).toEqual([shelf, 'country']);
  });
});

describe('numbers and texts as printed', () => {
  const [{ wine, vintage, bottleSize }] = fixture.lines;
  const printed = (key, value, place = 'below', lang = 'en') => {
    const ref = 'personal.c00000000000000000000001';
    const own = { keys: new Map([[ref, key]]), values: new Map([[lineKey(fixture.lines[0]), { c00000000000000000000001: [{ value, count: 1 }] }]]) };
    const entry = { wine: wine._id, vintage, bottleSize };
    const r = resolveEntry(entry, wineMap, { wineFields: [{ field: ref, place }] }, lang, own);
    return (r.fieldsBefore || r.fieldsBelow)[0];
  };

  test('a number keeps every digit it was entered with and gets no thousands separator in any language', () => {
    for (const lang of ['en', 'sv', 'fr', 'de', 'es', 'it']) {
      expect(printed({ name: 'Bin', type: 'integer' }, 1234567, 'before', lang)).toBe('1234567');
    }
    expect(printed({ name: 'pH', type: 'decimal' }, 3.41525)).toBe('pH: 3.41525');
  });

  test('a minus sign is one the PDF can print, in Swedish too', () => {
    expect(printed({ name: 'Cellar temp', type: 'decimal', unit: '°C' }, -2.5, 'below', 'sv')).toBe('Cellar temp: -2,5 °C');
  });

  test('a date is the day that was entered, also west of Greenwich', () => {
    // A process of its own: a time zone is read when Node starts.
    const script = `
      const { shownFields } = require('./src/utils/wineListFields');
      const ref = 'personal.c00000000000000000000001';
      const keys = new Map([[ref, { name: 'Last tasted', type: 'date' }]]);
      const values = { c00000000000000000000001: [{ value: '2026-12-24', count: 1 }] };
      console.log(new Date('2026-12-24T00:00:00Z').getDate(), shownFields([{ field: ref, place: 'below' }], keys, values, 'en').fieldsBelow[0]);`;
    const out = execFileSync(process.execPath, ['-e', script], {
      cwd: path.join(__dirname, '../..'), env: { ...process.env, TZ: 'America/Los_Angeles' }, encoding: 'utf8',
    });
    expect(out.trim()).toBe('23 Last tasted: Dec 24, 2026');
  });

  test('a line break in a text is a space: a menu line is one line until it wraps', () => {
    expect(printed({ name: 'Note', type: 'text' }, 'Dark fruit\r\nand  smoke')).toBe('Dark fruit and smoke');
  });
});

// --- The PDF --------------------------------------------------------------------

/**
 * Render a list and record where every string went: { page, x, y, text }, and
 * for a wrapped text one record per printed line. pdfkit compresses the
 * content streams, so the strings are caught where it writes them.
 */
async function render(list, map, own) {
  const lines = [];
  let page = 0;
  const { addPage, _fragment: fragment } = PDFDocument.prototype;
  const spies = [
    jest.spyOn(PDFDocument.prototype, 'addPage').mockImplementation(function (...args) { page++; return addPage.apply(this, args); }),
    jest.spyOn(PDFDocument.prototype, '_fragment').mockImplementation(function (text, x, y, options) {
      const height = this.currentLineHeight(true);
      if (text !== '.') lines.push({ page, x, top: y, bottom: y + height, text: String(text).trim(), color: this._fillColor?.[0] });
      return fragment.call(this, text, x, y, options);
    }),
  ];
  try {
    const doc = await generateWineListPdf(list, map, { ownFields: own });
    await new Promise((resolve, reject) => { doc.on('data', () => {}); doc.on('end', resolve); doc.on('error', reject); });
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
  const numbered = lines.filter((l) => /^\d+ \/ \d+$/.test(l.text)).length;
  return { lines: lines.filter((l) => !/^\d+ \/ \d+$/.test(l.text)), pages: numbered };
}

const NOTE = 'd00000000000000000000001';
const BIN = 'd00000000000000000000002';
const noteKey = { _id: NOTE, name: 'Note', type: 'text' };
const binKey = { _id: BIN, name: 'Bin', type: 'integer' };
const SENTENCE = 'Slow roast shoulder of lamb with white beans, rosemary and a spoon of the pan juices is what this one was made for. ';
const BOTTOM = 841.89 - 50;

/** `count` made-up reds, each with a note and a bin number; `noteOf(i)` gives the note. */
function redList(count, noteOf, wineFields, extra = {}) {
  const wines = Array.from({ length: count }, (_, i) => ({
    _id: `e${String(i).padStart(23, '0')}`, name: `Wine ${String(i).padStart(3, '0')}`, producer: `Producer ${i}`, type: 'red',
    country: { name: 'Italy' }, region: { name: i % 2 ? 'Piedmont' : 'Tuscany' }, grapes: [],
  }));
  const keyOf = (w) => `${w._id}|NV|750ml`;
  return [
    {
      name: 'T', structureMode: 'auto', language: 'en', branding: {},
      autoGrouping: { levels: ['type', 'region'], collapseSingle: true, withinGroup: 'name' },
      autoGroupEntries: wines.map((w) => ({ wine: w._id, vintage: 'NV', bottleSize: '750ml', listPrice: 40 })),
      layout: { wineFields }, ...extra,
    },
    new Map(wines.map((w) => [keyOf(w), { wine: w, stock: 2, avgPrice: null }])),
    {
      keys: new Map([[fieldRef(NOTE), noteKey], [fieldRef(BIN), binKey]]),
      values: new Map(wines.map((w, i) => [keyOf(w), {
        [NOTE]: [].concat(noteOf(i)).map((value) => ({ value, count: 1 })), [BIN]: [{ value: 1000 + i, count: 1 }],
      }])),
    },
  ];
}

/** The printed lines of each wine: from its name to the next name or heading. */
function entriesOf(lines) {
  const entries = [];
  for (const line of lines) {
    if (/^Wine \d{3}, NV$/.test(line.text)) entries.push([line]);
    else if (/^(RED WINES|Piedmont|Tuscany)/.test(line.text)) entries.push(null);
    else if (entries.length && entries.at(-1)) entries.at(-1).push(line);
  }
  return entries.filter(Boolean);
}

describe('the PDF', () => {
  test('a long text under the wine wraps below the producer line; no entry is split, nothing overlaps, no page is added by overflow', async () => {
    const note = (i) => SENTENCE.repeat(1 + (i % 4)).trim(); // up to about 460 characters
    const { lines, pages } = await render(...redList(60, note, [{ field: fieldRef(NOTE), place: 'below' }]));

    const entries = entriesOf(lines);
    expect(entries).toHaveLength(60);
    entries.forEach((entry) => {
      const i = Number(entry[0].text.slice(5, 8));
      expect(new Set(entry.map((l) => l.page)).size).toBe(1);
      const below = entry.filter((l) => !l.text.startsWith('Wine') && !l.text.startsWith('$'));
      expect(below[0].text).toMatch(/^Producer \d+ — /);
      expect(below.slice(1).map((l) => l.text).join(' ')).toBe(note(i));
      if (i % 4 === 3) expect(below.length).toBeGreaterThan(3);
      // One line under the other, and none of them into the next.
      const column = [entry[0], ...below];
      column.slice(1).forEach((l, n) => expect(l.top).toBeGreaterThanOrEqual(column[n].bottom - 0.01));
    });
    // Entry after entry down each page, inside the bottom margin.
    for (let n = 1; n < entries.length; n++) {
      if (entries[n][0].page === entries[n - 1][0].page) {
        expect(entries[n][0].top).toBeGreaterThan(Math.max(...entries[n - 1].map((l) => l.bottom)));
      }
    }
    expect(Math.max(...lines.map((l) => l.bottom))).toBeLessThanOrEqual(BOTTOM);
    // Every page carries wines, and they fill it.
    expect(new Set(entries.map((e) => e[0].page)).size).toBe(pages);
    const lowest = (p) => Math.max(...lines.filter((l) => l.page === p).map((l) => l.bottom));
    for (let p = 1; p < pages; p++) expect(lowest(p)).toBeGreaterThan(BOTTOM - 130);
  });

  test('a number stands in front of the name, on its line, in the accent colour; the price stays where it is', async () => {
    const [list, map, own] = redList(3, () => 'x', [{ field: fieldRef(BIN), place: 'before' }]);
    const { lines } = await render(list, map, own);
    const plain = (await render({ ...list, layout: {} }, map, own)).lines;
    const find = (from, text) => from.find((l) => l.text === text);
    const [bin, name] = [find(lines, '1001'), find(lines, 'Wine 001, NV')];
    expect(bin.top).toBe(name.top);
    expect(bin.x).toBe(find(plain, 'Wine 001, NV').x);
    expect(name.x).toBeGreaterThan(bin.x + 20);
    expect(bin.color).toBe('#8b0000');
    expect(name.color).toBe('#333333');
    const prices = (from) => from.filter((l) => l.text === '$40').map((l) => l.x);
    expect(prices(lines)).toEqual(prices(plain));
    expect(lines.filter((l) => l.text === '$40').map((l) => l.top)).toContain(name.top);
  });

  test('a text too long to stand beside the name is printed above it, wrapped, with the price on the line of the name', async () => {
    const { lines } = await render(...redList(1, () => SENTENCE.trim(), [{ field: fieldRef(NOTE), place: 'before' }]));
    const name = lines.find((l) => l.text === 'Wine 000, NV');
    const above = lines.filter((l) => l.color === '#8b0000' && l.text !== 'RED WINES');
    expect(above.map((l) => l.text).join(' ')).toBe(SENTENCE.trim());
    expect(above.length).toBeGreaterThan(1);
    above.forEach((l) => expect(l.bottom).toBeLessThanOrEqual(name.top + 0.01));
    expect(lines.find((l) => l.text === '$40').top).toBe(name.top);
  });

  test('a wide text of the longest length a field holds prints whole; several of them joined end in "…" and still fit on one page', async () => {
    const wide = 'W'.repeat(500);
    const one = await render(...redList(1, () => wide, [{ field: fieldRef(NOTE), place: 'below' }]));
    expect(one.lines.filter((l) => /^W+$/.test(l.text)).map((l) => l.text).join('')).toBe(wide);

    const fields = [{ field: fieldRef(NOTE), place: 'below' }, { field: fieldRef(NOTE), place: 'before' }];
    const many = await render(...redList(6, () => [wide, `${wide.slice(1)}X`, `${wide.slice(1)}Y`], fields));
    const entries = entriesOf(many.lines);
    expect(entries).toHaveLength(6);
    expect(many.lines.filter((l) => l.text.endsWith('…'))).toHaveLength(12);
    expect(Math.max(...many.lines.map((l) => l.bottom))).toBeLessThanOrEqual(BOTTOM);
    expect(new Set(entries.map((e) => e[0].page)).size).toBe(many.pages);
  });

  test('headings of the longest length a field holds, over long texts, still leave no page empty', async () => {
    const heading = (i) => `${'M'.repeat(490)} ${i % 3}`;
    const [list, map, own] = redList(12, heading, [{ field: fieldRef(NOTE), place: 'below' }]);
    const { lines, pages } = await render({ ...list, autoGrouping: { ...list.autoGrouping, levels: ['type', fieldRef(NOTE)] } }, map, own);
    const names = lines.filter((l) => /^Wine \d{3}, NV$/.test(l.text));
    expect(names).toHaveLength(12);
    expect(new Set(names.map((l) => l.page)).size).toBe(pages);
    expect(Math.max(...lines.map((l) => l.bottom))).toBeLessThanOrEqual(BOTTOM);
  });

  test('a sort by a field that is gone keeps the run-in country and region lines of the default sort', async () => {
    const [list, map] = redList(2, () => 'x', []);
    const gone = { ...list, autoGrouping: { levels: ['type'], withinGroup: fieldRef('f'.repeat(24)) } };
    expect((await render(gone, map)).lines.map((l) => l.text)).toContain('Italy — Piedmont');
  });
});
