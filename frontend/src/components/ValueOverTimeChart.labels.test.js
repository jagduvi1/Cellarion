import i18n from 'i18next';
import { formatDateLabel } from './ValueOverTimeChart';

// The value chart's x-axis names the month in the app's language, not from a
// fixed English list: "Mar 2024" in English, "mars 2024" in Bokmål.

let language;
beforeEach(() => { language = i18n.language; });
afterEach(() => { i18n.language = language; vi.unstubAllGlobals(); });

test.each([
  ['en', 'en-US', '2024-03', 'Mar 2024'],
  ['nb', 'en-US', '2024-03', 'mars 2024'],
  ['nb', 'en-US', '2024-12-31', 'des. 2024'],
])('%s in a %s browser labels %s as %s', (lang, browser, date, label) => {
  i18n.language = lang;
  vi.stubGlobal('navigator', { ...navigator, language: browser });
  expect(formatDateLabel(date)).toBe(label);
});
