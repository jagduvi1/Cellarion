import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from 'i18next';
import BottleFacts from './BottleFacts';

// The short bottle page's card. Dates and prices follow the language chosen in
// the app, not the browser's: Bokmål in an English (US) browser writes 14.3.2024
// and 1 234,50, as the vintage page does for the same bottle. The serving line is
// the sommelier's trait (or the style's default) read against the phase the
// bottle is in today.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, a, b) => {
      const opts = (a && typeof a === 'object') ? a : (b || {});
      const text = {
        'serving.temperature': `Serve at ${opts.range}`,
        'serving.air.decant_long': 'decant one to two hours before serving',
      }[key];
      return text || (typeof a === 'string' ? a : key);
    },
  }),
}));
let unit = 'C';
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', preferences: { temperatureUnit: unit } } }) }));

const BOTTLE = {
  _id: 'b1', vintage: '2018', status: 'active',
  wineDefinition: { _id: 'w1', name: 'Barolo Bussia', producer: 'Prunotto', type: 'red', aiProfile: {} },
};
const show = (bottle, props = {}) => render(
  <MemoryRouter>
    <BottleFacts bottle={{ ...BOTTLE, ...bottle }} currentRelease={null} rates={{}} userCurrency="NOK" phase={null} vintageHref={null} {...props} />
  </MemoryRouter>,
);
const value = (label) => screen.getByText(label).nextElementSibling;

describe('in the app\'s language', () => {
  // West of Greenwich for the whole block: the formatters are cached per locale
  // and options, as a browser's time zone does not change mid-session.
  let language;
  let tz;
  beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
  afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  beforeEach(() => {
    language = i18n.language;
    i18n.language = 'nb';
    vi.stubGlobal('navigator', { ...navigator, language: 'en-US' });
  });
  afterEach(() => {
    i18n.language = language;
    vi.unstubAllGlobals();
  });

  test('a purchase date stored as UTC midnight shows the day picked, west of Greenwich too', () => {
    show({ purchaseDate: '2024-03-14T00:00:00.000Z' });
    expect(value('Bought').textContent).toBe('14.3.2024');
  });

  test('the price paid and the current release', () => {
    show({ price: 1234.5, currency: 'NOK' }, { currentRelease: { medianPrice: 2345.5, currency: 'NOK' } });
    // Intl separates groups with a no-break space.
    expect(value('bottleDetail.pricePaid').textContent).toMatch(/^1\s234,50 NOK/);
    expect(value('Current release').textContent).toMatch(/^2\s345,50 NOK/);
  });
});

describe('how to serve it today', () => {
  const line = () => document.querySelector('.bd-serving');
  const wine = (over) => ({ wineDefinition: { _id: 'w2', name: 'Cru', type: 'red', ...over } });

  test('a young wine that needs air: the sommelier\'s temperature and "decant", from the phase it is in', () => {
    show(wine({ aiProfile: { body: 'full', needsAir: 'long' } }), { phase: 'early' });
    expect(line().textContent).toBe('Serve at 16–18 °C; decant one to two hours before serving.');
  });

  test('with no window yet: the style\'s temperature and no guess about the wine\'s age', () => {
    show(wine({ aiProfile: { body: 'light' } }));
    expect(line().textContent).toBe('Serve at 13–15 °C.');
  });

  test('a member who reads Fahrenheit sees the same advice in °F', () => {
    unit = 'F';
    try {
      show(wine({ aiProfile: { body: 'full' } }));
      expect(line().textContent).toBe('Serve at 61–64 °F.');
    } finally {
      unit = 'C';
    }
  });

  test('a bottle of unknown vintage still gets the style\'s temperature', () => {
    show({ vintage: 'Unknown', ...wine({ type: 'white', aiProfile: { body: 'light' } }) });
    expect(line().textContent).toBe('Serve at 8–10 °C.');
  });

  test('a drink that is not wine has no serving line', () => {
    show(wine({ type: null, nonWine: true, aiProfile: {} }));
    expect(line()).toBeNull();
  });
});
