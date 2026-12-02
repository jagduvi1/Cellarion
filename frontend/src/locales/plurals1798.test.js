/**
 * Keys from #1798 item 12: a noun follows the number, so each has a
 * singular and a plural form, and the number goes in `count`.
 */
import i18next from 'i18next';
import en from './en/translation.json';

const i18n = i18next.createInstance();
await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
const t = i18n.t.bind(i18n);

describe('plural forms where a noun follows the number (#1798, item 12)', () => {
  it.each([
    ['racks.casePlaceBtn', {}, 'Place 1 bottle', 'Place 2 bottles'],
    ['discussions.participants', {}, '1 person in this thread', '2 people in this thread'],
    ['reviewFeed.reviewCount', {}, '1 review', '2 reviews'],
    ['bottles.summary', { shown: 1 }, '1 of 1 bottle', '1 of 2 bottles'],
    ['cellarAudit.bulkMoveDetail', { moved: 1 }, '1 of 1 bottle moved', '1 of 2 bottles moved'],
    ['audit.summary', { ok: 3, skipped: 0, total: 4 }, '3 correct · 1 mismatch · 0 skipped (of 4)', '3 correct · 2 mismatches · 0 skipped (of 4)'],
    ['importBottles.aiBudget.usage', { used: 0 }, '0 of 1 AI look-up used today.', '0 of 2 AI look-ups used today.'],
    ['importBottles.warnings.plocUnmatchedHistory', {}, '1 history entry refers to a wine that is not in the wines file, and was skipped.', '2 history entries refer to wines that are not in the wines file, and were skipped.'],
  ])('%s', (key, vars, one, other) => {
    expect(t(key, { ...vars, count: 1 })).toBe(one);
    expect(t(key, { ...vars, count: 2 })).toBe(other);
  });
});

describe('strings with more than one counted noun: each number fills its own counted key', () => {
  it('import result: bottles and racks', () => {
    const line = (b, r) => t('importCellar.resultBottlesRacks', { bottles: t('importCellar.bottles', { count: b }), racks: t('importCellar.racks', { count: r }) });
    expect(line(1, 1)).toBe('1 bottle, 1 rack');
    expect(line(12, 2)).toBe('12 bottles, 2 racks');
  });

  it('export summary: cellars, bottles and racks', () => {
    const line = (c, b, r) => t('exportCellar.summaryLine1', {
      cellars: t('exportCellar.cellars', { count: c }), bottles: t('exportCellar.bottles', { count: b }), racks: t('exportCellar.racks', { count: r }),
    });
    expect(line(1, 1, 3)).toBe('1 cellar · 1 bottle · 3 racks');
  });

  it('rearrange summary: the verb follows the bottles', () => {
    const line = (n) => t('arrange.summary', { count: n, bottles: t('arrange.bottles', { count: n }), moves: t('arrange.moves', { count: n }) });
    expect(line(1)).toBe('1 bottle changes place (1 move):');
    expect(line(4)).toBe('4 bottles change place (4 moves):');
  });

  it('detected rack size: rows, columns and bin codes', () => {
    expect(t('importBottles.rackAutoMap.detectedDims', {
      rows: t('importBottles.rackAutoMap.rows', { count: 1 }), cols: t('importBottles.rackAutoMap.columns', { count: 6 }), count: 1,
    })).toBe('1 row × 6 columns detected from 1 bin code');
  });
});
