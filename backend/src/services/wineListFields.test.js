/**
 * Own data fields and the notes on the bottles on a rendered wine list: the
 * headings, the sort and the texts on each wine (utils/wineListFields through
 * services/wineListPdf.buildSections), and how the PDF lays those texts out.
 * Which note a wine has is utils/wineListNote.test.js.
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
const { fieldRef, valuesText } = require('../utils/wineListFields');

const lineKey = (line) => entryKey({ wine: line.wine._id, vintage: line.vintage, bottleSize: line.bottleSize });
const mapOf = (lines) => new Map(lines.map((l) => [lineKey(l), { wine: l.wine, stock: l.stock, avgPrice: l.avgPrice, note: l.note }]));
const fieldsOf = (lines) => ({
  keys: new Map(fixture.keys.map((k) => [fieldRef(k._id), k])),
  values: new Map(lines.filter((l) => l.fieldValues).map((l) => [lineKey(l), l.fieldValues])),
});
const wineMap = mapOf(fixture.lines);
const ownFields = fieldsOf(fixture.lines);
/** The lines of a case: the shared ones, with its own added or in their place. */
const linesOf = ({ lines = [] }) => [...fixture.lines, ...lines];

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
  test.each(fixture.cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    expect(outline(buildSections(c.list, mapOf(linesOf(c)), fieldsOf(linesOf(c))))).toEqual(c.expected);
  });

  test('the order in which the values of a line arrive changes nothing', () => {
    for (const c of fixture.cases) {
      const { keys, values } = fieldsOf(linesOf(c));
      const reversed = new Map([...values].map(([line, held]) => [
        line, Object.fromEntries(Object.entries(held).map(([id, each]) => [id, [...each].reverse()])),
      ]));
      expect(outline(buildSections(c.list, mapOf(linesOf(c)), { keys, values: reversed }))).toEqual(c.expected);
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

  test('a line break in a text or in a unit is a space: a menu line is one line until it wraps', () => {
    expect(printed({ name: 'Note', type: 'text' }, 'Dark fruit\r\nand  smoke')).toBe('Dark fruit and smoke');
    expect(valuesText({ name: 'Cost', type: 'integer', unit: 'kr\nper bottle' }, [{ value: 90, count: 1 }], 'en')).toBe('90 kr per bottle');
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

  test('the next wine stands further from the lines under a wine than those lines from each other', async () => {
    const { lines } = await render(...redList(6, () => SENTENCE.repeat(3).trim(), [{ field: fieldRef(NOTE), place: 'below' }]));
    const entries = entriesOf(lines).filter((entry) => entry[0].page === 1);
    const steps = entries.map((entry) => {
      const texts = entry.filter((l) => !l.text.startsWith('$'));
      return { inside: texts.at(-1).top - texts.at(-2).top, last: texts.at(-1).top, first: texts[0].top };
    });
    const gaps = steps.slice(1).map((s, n) => (s.first - steps[n].last) / s.inside).filter((gap) => gap < 4); // not over a heading
    expect(gaps.length).toBeGreaterThan(2);
    gaps.forEach((gap) => expect(gap).toBeGreaterThan(1.7));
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

  test.each(['before', 'below'])('a wide text of the longest length a field holds prints whole %s the name', async (place) => {
    const wide = 'W'.repeat(500);
    const { lines } = await render(...redList(1, () => wide, [{ field: fieldRef(NOTE), place }]));
    expect(lines.filter((l) => /^W+$/.test(l.text)).map((l) => l.text).join('')).toBe(wide);
  });

  test('several long texts joined end in "…" and the entry still fits on one page', async () => {
    const wide = 'W'.repeat(500);
    const fields = [{ field: fieldRef(NOTE), place: 'below' }, { field: fieldRef(NOTE), place: 'before' }];
    const many = await render(...redList(6, () => [wide, `${wide.slice(1)}X`, `${wide.slice(1)}Y`], fields));
    const entries = entriesOf(many.lines);
    expect(entries).toHaveLength(6);
    expect(many.lines.filter((l) => l.text.endsWith('…'))).toHaveLength(12);
    expect(Math.max(...many.lines.map((l) => l.bottom))).toBeLessThanOrEqual(BOTTOM);
    expect(new Set(entries.map((e) => e[0].page)).size).toBe(many.pages);
  });

  const threeNotes = (textsOf) => {
    const [list, map] = redList(6, () => 'x', []);
    const refs = ['1', '2', '3'].map((n) => fieldRef(n.repeat(24)));
    return [
      { ...list, layout: { wineFields: refs.map((field) => ({ field, place: 'below' })) } },
      map,
      {
        keys: new Map(refs.map((ref, n) => [ref, { name: `Note ${n}`, type: 'text' }])),
        values: new Map([...map.keys()].map((line) => [line, Object.fromEntries(refs.map((ref, n) => [ref.slice('personal.'.length), textsOf(n).map((value) => ({ value, count: 1 }))]))])),
      },
    ];
  };
  const belowOf = (entry) => entry.slice(1).map((l) => l.text).filter((text) => !/^(Producer|\$)/.test(text));

  test('three fields with a long text each all print whole', async () => {
    const text = (n) => `${n} ${SENTENCE.repeat(5)}`.slice(0, 498);
    const { lines } = await render(...threeNotes((n) => [text(n)]));
    const entries = entriesOf(lines);
    expect(entries).toHaveLength(6);
    for (const entry of entries) expect(belowOf(entry).join(' ')).toBe([0, 1, 2].map((n) => text(n).trim()).join(' '));
  });

  test('the lines under a wine are bounded for all its fields together, and every field gets one', async () => {
    const text = (n, v) => `${n}${v} ${SENTENCE.repeat(5)}`.slice(0, 498);
    const { lines, pages } = await render(...threeNotes((n) => [text(n, 'a'), text(n, 'b'), text(n, 'c')]));
    const entries = entriesOf(lines);
    expect(entries).toHaveLength(6);
    for (const entry of entries) {
      const below = belowOf(entry);
      expect(below).toHaveLength(15);
      for (const n of [0, 1, 2]) expect(below.some((line) => line.startsWith(`${n}a `))).toBe(true);
      expect(below.at(-1)).toMatch(/…$/);
    }
    expect(new Set(entries.map((e) => e[0].page)).size).toBe(pages);
  });

  test('a sign the fonts do not have prints as "?", in a text and in a heading, never as another sign', async () => {
    const [list, map, own] = redList(2, (i) => ['★★★', '≥ 5 years'][i], [{ field: fieldRef(NOTE), place: 'below' }]);
    const { lines } = await render({ ...list, autoGrouping: { levels: [fieldRef(NOTE)] } }, map, own);
    const texts = lines.map((l) => l.text);
    expect(texts.filter((text) => text === '???')).toHaveLength(2);
    expect(texts).toEqual(expect.arrayContaining(['? 5 years', '? 5 YEARS']));
    expect(texts.join('')).not.toMatch(/[★≥]/);
  });

  test('a render of a long list lets other work run all the way through', async () => {
    const [list, map, own] = redList(400, () => SENTENCE.repeat(4).trim(), [{ field: fieldRef(NOTE), place: 'below' }]);
    let turns = 0;
    let done = false;
    const other = () => { turns++; if (!done) setImmediate(other); };
    const doc = generateWineListPdf(list, map, { ownFields: own });
    setImmediate(other);
    await doc;
    done = true;
    // One turn every 25 ms of rendering; without them it is one or two in all.
    expect(turns).toBeGreaterThan(5);
  });

  test('renders run one after the other, and a failed one does not hold up the next', async () => {
    const [list, map, own] = redList(1, () => 'x', []);
    const order = [];
    const failed = generateWineListPdf(list, null, { ownFields: own }).catch(() => { order.push('failed'); });
    const next = generateWineListPdf(list, map, { ownFields: own }).then(() => { order.push('next'); });
    await Promise.all([failed, next]);
    expect(order).toEqual(['failed', 'next']);
  });

  test('past twenty waiting renders the next is refused as busy, and one nobody waits for any more is skipped', async () => {
    const [list, map, own] = redList(1, () => 'x', []);
    const first = generateWineListPdf(list, map, { ownFields: own, isGone: () => false });
    const left = generateWineListPdf(list, null, { ownFields: own, isGone: () => true }); // without a map a render would fail
    const others = Array.from({ length: 18 }, () => generateWineListPdf(list, map, { ownFields: own }));
    await expect(generateWineListPdf(list, map, { ownFields: own })).rejects.toMatchObject({ code: 'busy' });
    expect(await first).toBeInstanceOf(PDFDocument);
    expect(await left).toBeNull();
    await Promise.all(others);
    expect(await generateWineListPdf(list, map, { ownFields: own })).toBeInstanceOf(PDFDocument);
  });

  test('no type heading stands alone at the foot of a page above the run-in country line of its first wine', async () => {
    // Several lengths of the first section: with twelve wines the second starts where only its heading and wine fit.
    const alone = [];
    for (let whites = 8; whites <= 18; whites++) {
      const [list, map, own] = redList(whites + 2, (i) => (i < whites ? SENTENCE.repeat(1 + (i % 3)).trim() : 'Slow roast lamb'), [{ field: fieldRef(NOTE), place: 'below' }]);
      [...map.values()].forEach(({ wine }, i) => { if (i < whites) wine.type = 'white'; });
      const { lines } = await render({ ...list, autoGrouping: { levels: ['type'], withinGroup: 'country-region-name' } }, map, own);
      const reds = [whites, whites + 1].map((i) => `Wine ${String(i).padStart(3, '0')}, NV`);
      const firstRed = lines.find((l) => reds.includes(l.text));
      if (lines.find((l) => l.text === 'RED WINES').page !== firstRed.page) alone.push(whites);
    }
    expect(alone).toEqual([]);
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

  describe('with notes', () => {
    /** The made-up reds with a note each and no own field; '' is a wine without one. */
    const notesList = (count, noteOf, over = {}) => {
      const [list, map] = redList(count, () => 'x', []);
      [...map.values()].forEach((info, i) => { if (noteOf(i)) info.note = noteOf(i); });
      return [{ ...list, layout: { showNotes: true }, ...over }, map];
    };
    const LONGEST = `${SENTENCE.repeat(5).slice(0, 498).trimEnd()}…`;

    test('long notes print whole under the producer line; no entry is split, nothing overlaps, no page is empty', async () => {
      const note = (i) => ['', SENTENCE.trim(), LONGEST][i % 3];
      const { lines, pages } = await render(...notesList(45, note));
      const entries = entriesOf(lines);
      expect(entries).toHaveLength(45);
      expect(pages).toBeGreaterThan(2);
      for (const entry of entries) {
        const i = Number(entry[0].text.slice(5, 8));
        expect(new Set(entry.map((l) => l.page)).size).toBe(1);
        const below = entry.filter((l) => !/^(Wine|\$)/.test(l.text));
        expect(below[0].text).toMatch(/^Producer \d+ — /);
        expect(below.slice(1).map((l) => l.text).join(' ')).toBe(note(i));
        const column = [entry[0], ...below];
        column.slice(1).forEach((l, n) => expect(l.top).toBeGreaterThanOrEqual(column[n].bottom - 0.01));
      }
      for (let n = 1; n < entries.length; n++) {
        if (entries[n][0].page === entries[n - 1][0].page) {
          expect(entries[n][0].top).toBeGreaterThan(Math.max(...entries[n - 1].map((l) => l.bottom)) - 0.01);
        }
      }
      expect(Math.max(...lines.map((l) => l.bottom))).toBeLessThanOrEqual(BOTTOM);
      expect(new Set(entries.map((e) => e[0].page)).size).toBe(pages);
    });

    test.each(['notes', 'own fields'])('on a list with %s, a wine without one whose name takes two lines: the name is clear of the producer line and never split over two pages', async (shows) => {
      const longName = 'Cuvée Exemplaire Vieilles Vignes Réserve Particulière du Grand Coteau Méridional Sélection';
      for (const bare of [false, true]) {
        for (let noteLines = 0; noteLines < 12; noteLines++) {
          // The note on the first wine moves the others down a line at a time, so some name lands at the foot of a page.
          const [list, map] = notesList(70, (i) => (i ? '' : 'Lamb '.repeat(1 + noteLines * 25).trim()), { autoGrouping: { levels: ['type'], withinGroup: 'name' } });
          [...map.values()].forEach(({ wine }, i) => {
            if (i % 2) wine.name += ` ${longName}`;
            if (bare) Object.assign(wine, { producer: '', region: null, country: null });
          });
          // The same texts as a field of the owner's.
          const own = {
            keys: new Map([[fieldRef(NOTE), noteKey]]),
            values: new Map([...map].filter(([, { note }]) => note).map(([key, { note }]) => [key, { [NOTE]: [{ value: note, count: 1 }] }])),
          };
          const { lines, pages } = shows === 'notes'
            ? await render(list, map)
            : await render({ ...list, layout: { wineFields: [{ field: fieldRef(NOTE), place: 'below' }] } }, map, own);
          const entries = [];
          for (const line of lines.filter((l) => !/^(\$|RED WINES)/.test(l.text))) {
            if (/^Wine \d{3}/.test(line.text)) entries.push([line]); else entries.at(-1).push(line);
          }
          expect(entries).toHaveLength(70);
          for (const [i, entry] of entries.entries()) {
            expect(new Set(entry.map((l) => l.page)).size).toBe(1);
            entry.slice(1).forEach((l, n) => expect(l.top).toBeGreaterThanOrEqual(entry[n].bottom - 0.01));
            if (i % 2) expect(entry.slice(0, 2).map((l) => l.text).join(' ')).toBe(`Wine ${String(i).padStart(3, '0')} ${longName}, NV`);
          }
          expect(Math.max(...lines.map((l) => l.bottom))).toBeLessThanOrEqual(BOTTOM);
          expect(new Set(entries.map((e) => e[0].page)).size).toBe(pages);
        }
      }
    }, 30000); // 24 menus of 70 wines

    test('a list that does not show them prints as if there were none: the same strings in the same places on the same pages', async () => {
      const typeOnly = { autoGrouping: { levels: ['type'], withinGroup: 'country-region-name' } };
      const byHand = (list) => ({ structureMode: 'custom', sections: [{ title: 'Šárka ★', sortOrder: 0, entries: list.autoGroupEntries }] });
      const [base] = notesList(30, () => '');
      for (const [layout, over] of [[{}, {}], [{ showNotes: false }, typeOnly], [{ showNotes: false }, byHand(base)]]) {
        const [list, noted] = notesList(30, () => LONGEST, over);
        const [, without] = notesList(30, () => '', over);
        const plain = await render({ ...list, layout: {} }, without);
        expect(plain.pages).toBeGreaterThan(1);
        expect(await render({ ...list, layout }, noted)).toEqual(plain);
      }
    });

    test('a sign the fonts do not have prints as "?", in a note and in a heading above it', async () => {
      const [list, map] = notesList(2, (i) => ['★★ with game', 'Őszi lamb'][i]);
      const entries = list.autoGroupEntries;
      const { lines } = await render({ ...list, structureMode: 'custom', sections: [{ title: '★ Tonight', sortOrder: 0, entries }] }, map);
      const texts = lines.map((l) => l.text);
      expect(texts).toEqual(expect.arrayContaining(['? TONIGHT', '?? with game', 'Oszi lamb']));
      expect(texts.join('')).not.toMatch(/[★Ő]/);
    });

    test('no type heading stands alone at the foot of a page above the run-in country line of its first wine', async () => {
      const alone = [];
      for (let whites = 8; whites <= 18; whites++) {
        const [list, map] = notesList(whites + 2, (i) => (i < whites ? SENTENCE.repeat(1 + (i % 3)).trim() : 'Slow roast lamb'),
          { autoGrouping: { levels: ['type'], withinGroup: 'country-region-name' } });
        [...map.values()].forEach(({ wine }, i) => { if (i < whites) wine.type = 'white'; });
        const { lines } = await render(list, map);
        const reds = [whites, whites + 1].map((i) => `Wine ${String(i).padStart(3, '0')}, NV`);
        if (lines.find((l) => l.text === 'RED WINES').page !== lines.find((l) => reds.includes(l.text)).page) alone.push(whites);
      }
      expect(alone).toEqual([]);
    });

    test('a note shares the lines under a wine with its fields: fifteen in all, and the note gets at least one', async () => {
      const long = (n) => `${n} ${SENTENCE.repeat(5)}`.slice(0, 498).trimEnd();
      const [list, map, own] = threeNotes((n) => [long(n)]);
      for (const info of map.values()) info.note = `last ${LONGEST.slice(5)}`;
      const { lines, pages } = await render({ ...list, layout: { ...list.layout, showNotes: true } }, map, own);
      const entries = entriesOf(lines);
      expect(entries).toHaveLength(6);
      for (const entry of entries) {
        const below = belowOf(entry);
        expect(below).toHaveLength(15);
        const starts = ['0 ', '1 ', '2 ', 'last '].map((start) => below.findIndex((line) => line.startsWith(start)));
        expect(starts).not.toContain(-1);
        expect([...starts].sort((a, b) => a - b)).toEqual(starts);
        expect(below.at(-1)).toMatch(/…$/);
      }
      expect(new Set(entries.map((e) => e[0].page)).size).toBe(pages);
    });
  });

  test('a sort by a field that is gone keeps the run-in country and region lines of the default sort', async () => {
    const [list, map] = redList(2, () => 'x', []);
    const gone = { ...list, autoGrouping: { levels: ['type'], withinGroup: fieldRef('f'.repeat(24)) } };
    expect((await render(gone, map)).lines.map((l) => l.text)).toContain('Italy — Piedmont');
  });
});
