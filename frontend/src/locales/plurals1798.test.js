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
