/**
 * The list owner's own data fields in the editor's preview: the headings, the
 * sort and the texts on each wine (utils/wineListFields through
 * utils/wineListSections).
 *
 * The cases are the backend's fixture, which backend/src/services/
 * wineListFields.test.js asserts against the public menu and the PDF: the
 * preview and the printed list must agree.
 */
import { describe, test, expect } from 'vitest';
import fixture from '../../../backend/src/services/wineListSections.fixture.json';
import { buildSections, groupingLevels, ownFieldHeadings, sortInForce } from './wineListSections';
import { fieldRef } from './wineListFields';

const ownKeys = new Map(fixture.keys.map((k) => [fieldRef(k._id), k]));
const byKey = (lines) => new Map(lines.map((l) => [`${l.wine._id}|${l.vintage}|${l.bottleSize}`, l]));
const lines = byKey(fixture.lines);
/** The lines of a case: the shared ones, with its own added or in their place. */
const linesOf = ({ lines: own = [] }) => [...fixture.lines, ...own];
const ref = (name) => fieldRef(fixture.keys.find((k) => k.name === name)._id);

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
    expect(outline(buildSections(c.list, byKey(linesOf(c)), ownKeys))).toEqual(c.expected);
  });

  test('the order in which the values of a line arrive changes nothing', () => {
    for (const c of fixture.cases) {
      const reversed = byKey(linesOf(c).map((l) => (l.fieldValues
        ? { ...l, fieldValues: Object.fromEntries(Object.entries(l.fieldValues).map(([id, held]) => [id, [...held].reverse()])) }
        : l)));
      expect(outline(buildSections(c.list, reversed, ownKeys))).toEqual(c.expected);
    }
  });
});

test('a date is the day that was entered, also west of Greenwich', async () => {
  vi.stubEnv('TZ', 'America/Los_Angeles');
  vi.resetModules(); // the formatters are made once
  try {
    expect(new Date('2026-12-24T00:00:00Z').getDate()).toBe(23);
    const { shownFields } = await import('./wineListFields');
    const values = { [ref('Last tasted').slice('personal.'.length)]: [{ value: '2026-12-24', count: 1 }] };
    expect(shownFields([{ field: ref('Last tasted'), place: 'below' }], ownKeys, values, 'en'))
      .toEqual({ fieldsBelow: ['Last tasted: Dec 24, 2026'] });
  } finally {
    vi.unstubAllEnvs();
  }
});

const entries = fixture.lines.map((l) => ({ wine: l.wine._id, vintage: l.vintage, bottleSize: l.bottleSize }));
const listOf = (autoGrouping, over = {}) => ({ structureMode: 'auto', language: 'en', autoGrouping, autoGroupEntries: entries, layout: {}, ...over });

describe('a list without the owner’s keys', () => {
  test('leaves an own field out of the levels, the sort and the wines', () => {
    const list = listOf({ levels: [ref('Shelf')], withinGroup: ref('Bin') }, { layout: { wineFields: [{ field: ref('ABV'), place: 'below' }] } });
    expect(groupingLevels(list.autoGrouping)).toEqual(['type']);
    expect(sortInForce(list.autoGrouping)).toBe('country-region-name');
    expect(buildSections(list, lines).flatMap((s) => s.wines).some((w) => 'fieldsBelow' in w)).toBe(false);
  });
});

describe('ownFieldHeadings', () => {
  const titles = (list) => ownFieldHeadings(list, lines, ownKeys).map(({ field, headings }) => [
    ownKeys.get(field).name, headings.map((h) => `${h.title} (${h.count})`),
  ]);

  test('gives the headings of each own level over the whole list, as they are printed', () => {
    expect(titles(listOf({ levels: ['type', ref('Shelf'), ref('Organic')] }))).toEqual([
      ['Shelf', ['Shelf 2 (1)', 'Shelf 10 (3)', 'Other (3)']],
      ['Organic', ['Organic: yes (2)', 'Organic: no (2)', 'Other (3)']],
    ]);
    expect(titles(listOf({ levels: [ref('Shelf')], headingOrder: [{ field: ref('Shelf'), values: ['Shelf 10'] }] }))[0][1])
      .toEqual(['Shelf 10 (3)', 'Shelf 2 (1)', 'Other (3)']);
    expect(titles(listOf({ levels: ['type', 'country'] }))).toEqual([]);
  });

  test('names a heading by the stored value, and by nothing when it only holds wines without one', () => {
    const values = (levels, wines = entries) =>
      ownFieldHeadings(listOf({ levels }, { language: 'sv', autoGroupEntries: wines }), lines, ownKeys)[0].headings.map((h) => h.value);
    expect(values([ref('Organic')])).toEqual(['true', 'false', null]);
    // One wine says "Other" itself: on a Swedish list that is a heading beside Övrigt.
    expect(values([ref('Shelf')])).toEqual(['Other', 'Shelf 2', 'Shelf 10', null]);
  });

  test('leaves out a wine the list hides because it is out of stock', () => {
    expect(titles(listOf({ levels: [ref('Shelf')] }, { layout: { hideOutOfStock: true } }))[0][1])
      .toEqual(['Shelf 10 (3)', 'Other (3)']);
  });
});
