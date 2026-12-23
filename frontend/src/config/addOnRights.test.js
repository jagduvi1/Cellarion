import { createRequire } from 'node:module';
import en from '../locales/en/translation.json';
import { ADD_ON_RIGHTS, BASE_RIGHT, addOnRightText } from './addOnRights';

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

test('a right this build does not know shows its bare name', () => {
  expect(addOnRightText(t, 'something_new')).toEqual({ label: 'something_new', hint: '' });
});
