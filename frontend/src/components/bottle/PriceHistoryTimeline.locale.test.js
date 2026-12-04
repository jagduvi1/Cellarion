import { render, screen } from '@testing-library/react';
import i18n from 'i18next';
import PriceHistoryTimeline from './PriceHistoryTimeline';

// The change since the previous price follows the language chosen in the app,
// as the price beside it does: Bokmål writes ↑ 12,50 (+5,3%), not 12.50 (+5.3%).

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, a) => (typeof a === 'string' ? a : key) }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

let language;
beforeEach(() => {
  language = i18n.language;
  i18n.language = 'nb';
  vi.stubGlobal('navigator', { ...navigator, language: 'en-US' });
});
afterEach(() => {
  i18n.language = language;
  vi.unstubAllGlobals();
});

test('the price change is written in the app language', () => {
  const history = [
    { _id: 'p2', price: 249.5, currency: 'NOK', setAt: '2026-11-01T12:00:00Z' },
    { _id: 'p1', price: 237, currency: 'NOK', setAt: '2026-01-01T12:00:00Z' },
  ];
  render(<PriceHistoryTimeline history={history} rates={{}} userCurrency="NOK" />);
  const change = document.querySelector('.bd-price-change');
  expect(change.textContent).toBe('↑ 12,50 (+5,3%)');
  expect(screen.getByText((_, el) => el.classList?.contains('bd-price-latest__amount') && /^249,50 NOK$/.test(el.textContent))).toBeInTheDocument();
});
