import { structureLabels } from './structureLabels';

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

test('every key the helper asks for exists in the English source', async () => {
  const en = (await import('../locales/en/translation.json')).default;
  const keys = [];
  for (const level of ['light', 'medium', 'full']) structureLabels({ body: level }, (k) => keys.push(k));
  for (const level of ['low', 'medium', 'high']) structureLabels({ tannin: level, acidity: level }, (k) => keys.push(k));
  for (const s of ['dry', 'off-dry', 'sweet']) structureLabels({ sweetness: s }, (k) => keys.push(k));
  for (const key of keys) {
    const value = key.split('.').reduce((o, part) => (o ? o[part] : undefined), en);
    expect(typeof value, key).toBe('string');
  }
});
