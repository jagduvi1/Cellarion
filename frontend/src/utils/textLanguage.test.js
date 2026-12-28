import i18n from 'i18next';
import { textLanguageQuery } from './textLanguage';

const before = i18n.language;
afterEach(() => { i18n.language = before; });

test.each([
  ['fr', '?lang=fr'],
  ['pt-BR', '?lang=pt'],
  ['en', ''],
  ['en-GB', ''],
  [undefined, ''],
])('an app in %s asks with "%s"', (language, query) => {
  i18n.language = language;
  expect(textLanguageQuery()).toBe(query);
});

test('it can follow other questions in the address', () => {
  i18n.language = 'de';
  expect(textLanguageQuery('&')).toBe('&lang=de');
});
