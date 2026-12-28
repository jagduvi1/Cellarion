import { structureLabels, styleLabel } from './structureLabels';
import en from '../locales/en/translation.json';
import sv from '../locales/sv/translation.json';
import { AXES, LEVEL_AXES, wordOfLevel } from './profileLevels';

// Each level is a key of its own, so a language can agree the adjective with
// its noun ("høyt garvestoff", "høy syre") instead of filling one template.
const t = (k) => `[${k}]`;

test('body, tannin, acidity and sweetness each read through their own key', () => {
  expect(structureLabels({ body: 'full', tannin: 'high', acidity: 'medium', sweetness: 'off-dry' }, t)).toEqual([
    '[somm.profile.structure.body.full]',
    '[somm.profile.structure.tannin.high]',
    '[somm.profile.structure.acidity.medium]',
    '[somm.profile.value.offdry]',
  ]);
});

test('only the fields that are set, in a fixed order', () => {
  expect(structureLabels({ sweetness: 'dry', acidity: 'high' }, t)).toEqual([
    '[somm.profile.structure.acidity.high]',
    '[somm.profile.value.dry]',
  ]);
  expect(structureLabels(null, t)).toEqual([]);
});

test('stored case and spacing do not matter', () => {
  expect(structureLabels({ tannin: ' High ' }, t)).toEqual(['[somm.profile.structure.tannin.high]']);
});

test('a value outside the scale keeps the English phrase rather than going blank', () => {
  expect(structureLabels({ body: 'heavy', tannin: 'firm', acidity: 'bright', sweetness: 'medium-sweet' }, t)).toEqual([
    'heavy-bodied',
    'firm tannin',
    'bright acidity',
    'medium-sweet',
  ]);
});

test('a wine assessed on five steps reads as its step, where the word alone would say less', () => {
  expect(structureLabels({
    body: 'medium', bodyLevel: 4, tannin: 'medium', tanninLevel: 2, acidity: 'high', acidityLevel: 5, sweetness: 'sweet', sweetnessLevel: 4,
  }, t)).toEqual([
    '[somm.profile.structure.body.mediumPlus]',
    '[somm.profile.structure.tannin.mediumMinus]',
    '[somm.profile.structure.acidity.high]',
    '[somm.profile.value.mediumsweet]',
  ]);
  expect(structureLabels({ sweetness: 'off-dry', sweetnessLevel: 3 }, t)).toEqual(['[somm.profile.value.mediumdry]']);
});

test('a step two words share reads as that step under either word', () => {
  expect(structureLabels({ body: 'full', bodyLevel: 4, tannin: 'low', tanninLevel: 2, acidity: 'high', acidityLevel: 4 }, t)).toEqual([
    '[somm.profile.structure.body.mediumPlus]',
    '[somm.profile.structure.tannin.mediumMinus]',
    '[somm.profile.structure.acidity.mediumPlus]',
  ]);
});

test('a level that does not fit the word beside it is ignored: the word stands', () => {
  expect(structureLabels({ tannin: 'high', tanninLevel: 3, body: 'full', bodyLevel: 9, sweetness: 'dry', sweetnessLevel: 2 }, t)).toEqual([
    '[somm.profile.structure.body.full]',
    '[somm.profile.structure.tannin.high]',
    '[somm.profile.value.dry]',
  ]);
});

test('every key the helper asks for exists in the English source', async () => {
  const en = (await import('../locales/en/translation.json')).default;
  const keys = [];
  for (const level of ['light', 'medium', 'full']) structureLabels({ body: level }, (k) => keys.push(k));
  for (const level of ['low', 'medium', 'high']) structureLabels({ tannin: level, acidity: level }, (k) => keys.push(k));
  for (const s of ['dry', 'off-dry', 'sweet']) structureLabels({ sweetness: s }, (k) => keys.push(k));
  // Every step of every axis, as a wine assessed on five steps shows it.
  for (const axis of LEVEL_AXES) {
    for (let level = 1; level <= 5; level += 1) {
      structureLabels({ [axis]: wordOfLevel(axis, level), [AXES[axis].field]: level }, (k) => keys.push(k));
    }
  }
  expect(keys).toHaveLength(32);
  for (const key of keys) {
    const value = key.split('.').reduce((o, part) => (o ? o[part] : undefined), en);
    expect(typeof value, key).toBe('string');
  }
});

describe('the one line a visitor gets', () => {
  const wordsOf = (locale) => (key) => key.split('.').reduce((o, k) => o[k], locale);

  test('reads in the language of the reader, as one line', () => {
    expect(styleLabel('full-bodied, high tannin, high acidity, dry', wordsOf(sv))).toBe('Fyllig, hög tanninhalt, hög syra, torr');
    expect(styleLabel('light-bodied, medium acidity, off-dry', wordsOf(sv))).toBe('Lätt, medelhög syra, halvtorr');
  });

  test('says the same in English as the line that was sent', () => {
    for (const line of ['full-bodied, high tannin, high acidity, dry', 'medium-bodied, low tannin, medium acidity, off-dry', 'high acidity, sweet', 'dry']) {
      expect(styleLabel(line, wordsOf(en))).toBe(line.charAt(0).toUpperCase() + line.slice(1));
    }
  });

  test('a line with a part that is not known stays the English it is', () => {
    expect(styleLabel('full-bodied, firm tannin, dry', wordsOf(sv))).toBe('Full-bodied, firm tannin, dry');
    expect(styleLabel('full-bodied, dry, dry', wordsOf(sv))).toBe('Full-bodied, dry, dry');
  });
});
