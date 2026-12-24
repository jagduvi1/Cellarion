import { createRequire } from 'node:module';
import de from '../locales/de/translation.json';
import en from '../locales/en/translation.json';
import fr from '../locales/fr/translation.json';
import { ADD_ON_RIGHTS, BASE_RIGHT, addOnFieldLabel, addOnRightText, hostOf } from './addOnRights';

// createRequire loads the backend's CommonJS outside Vite's transform pipeline.
const backend = createRequire(import.meta.url)('../../../backend/src/config/addOnRights.js');
const t = (key) => key.split('.').reduce((node, part) => node?.[part], en);

test('the rights a builder can choose are the ones the server registers', () => {
  expect(BASE_RIGHT).toBe(backend.ADDON_BASE_SCOPE);
  expect(ADD_ON_RIGHTS).toEqual([backend.ADDON_BASE_SCOPE, ...backend.REGISTRABLE_SCOPES]);
});

test.each(ADD_ON_RIGHTS)('%s says in the English file what it allows and what it does not', (right) => {
  const { label, hint } = addOnRightText(t, right);
  expect({ label, hint }).toEqual(en.addOns.rights[right]);
  expect(label).toMatch(/\S/);
  expect(hint).toMatch(/\S/);
});

// A check tells it (backend services/wineCheck), so the member has to read it before they allow the right.
test.each([['en', en, /whether it is on your wishlist/], ['fr', fr, /liste d'envies/], ['de', de, /Wunschliste/]])(
  'asking about one wine names the wishlist in %s', (_language, texts, words) => {
    expect(texts.addOns.rights.wine_match.label).toMatch(words);
  },
);

test('a right this build does not know shows its bare name', () => {
  expect(addOnRightText(t, 'something_new')).toEqual({ label: 'something_new', hint: '' });
});

test('every field of an add-on has its label in the English file, and one this build does not know shows its bare name', () => {
  const fields = ['name', 'purpose', 'operator', 'website', 'privacyUrl', 'contactEmail', 'cost', 'runsOn', 'rights', 'redirectUris'];
  const labels = fields.map((field) => addOnFieldLabel(t, field));
  for (const label of labels) expect(label).toMatch(/\S/);
  expect(new Set(labels).size).toBe(fields.length);
  expect(addOnFieldLabel(t, 'something_new')).toBe('something_new');
});

test.each([
  ['https://labels.example/about?a=1#top', 'labels.example'],
  ['https://labels.example:8443/', 'labels.example:8443'],
  // What stands before an @ is not where the link goes, and letters that only
  // look Latin are written out.
  ['https://cellarion.app@evil.example/', 'evil.example'],
  ['https://\u0430pple.example/', 'xn--pple-43d.example'],
  ['no address', 'no address'],
])('%s is shown as %s', (address, shown) => {
  expect(hostOf(address)).toBe(shown);
});
