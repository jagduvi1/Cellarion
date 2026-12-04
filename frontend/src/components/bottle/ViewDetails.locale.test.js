import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from 'i18next';
import ViewDetails from './ViewDetails';

// The purchase date and the prices follow the language chosen in the app, not
// the browser's: Bokmål in an English (US) browser writes 14.3.2024 and
// 1 234,50, as the vintage page does for the same bottle.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, a) => (typeof a === 'string' ? a : key),
  }),
}));
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', roles: [], preferences: {} }, apiFetch: vi.fn() }) }));
vi.mock('../../api/wines', () => ({ markNotWine: vi.fn() }));
vi.mock('./WineRecordSection', () => ({ default: () => null }));
vi.mock('./ContributePrompt', () => ({ default: () => null }));
vi.mock('./DraftWineBanner', () => ({ default: () => null }));
vi.mock('./PriceHistoryTimeline', () => ({ default: () => null }));
vi.mock('./PriceTrackingToggle', () => ({ default: () => null }));
vi.mock('../CollapsibleBlock', () => ({ default: ({ children }) => <div>{children}</div> }));

const bottle = {
  _id: 'b1',
  vintage: '2018',
  status: 'active',
  quantity: 1,
  purchaseDate: '2024-03-14T12:00:00Z',
  wineDefinition: { _id: 'w1', name: 'Barolo Bussia', producer: 'Prunotto', type: 'red', grapes: [], aiProfile: {} },
};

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

test('the purchase date and the current release price are written in the app language', () => {
  render(
    <MemoryRouter>
      <ViewDetails
        bottle={bottle} rackInfo={null} cellarHasRacks={false} cellarId="c1" vintageProfile={null} priceHistory={[]}
        currentRelease={{ medianPrice: 1234.5, currency: 'NOK' }}
        rates={{}} userCurrency="NOK" canEdit={false} hasImage={false} onEdit={vi.fn()} onRemove={vi.fn()} onReportWine={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText('14.3.2024')).toBeInTheDocument();
  // Intl separates groups with a no-break space.
  expect(screen.getByText((_, el) => el.tagName === 'SPAN' && /^1\s234,50 NOK/.test(el.textContent))).toBeInTheDocument();
});

test('the price paid is written in the app language too', () => {
  render(
    <MemoryRouter>
      <ViewDetails
        bottle={{ ...bottle, price: 1234.5, currency: 'NOK' }} rackInfo={null} cellarHasRacks={false} cellarId="c1" vintageProfile={null} priceHistory={[]}
        currentRelease={null}
        rates={{}} userCurrency="NOK" canEdit={false} hasImage={false} onEdit={vi.fn()} onRemove={vi.fn()} onReportWine={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText((_, el) => el.classList?.contains('bd-detail-value') && /^1\s234,50 NOK/.test(el.textContent))).toBeInTheDocument();
});

// West of Greenwich for the whole file: the formatters are cached per locale
// and options, as a browser's time zone does not change mid-session.
let tz;
beforeAll(() => { tz = process.env.TZ; process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });

test('a purchase date stored as UTC midnight shows the day picked, west of Greenwich too', () => {
  render(
    <MemoryRouter>
      <ViewDetails
        bottle={{ ...bottle, purchaseDate: '2024-03-14T00:00:00.000Z' }} rackInfo={null} cellarHasRacks={false} cellarId="c1" vintageProfile={null} priceHistory={[]}
        currentRelease={null}
        rates={{}} userCurrency="NOK" canEdit={false} hasImage={false} onEdit={vi.fn()} onRemove={vi.fn()} onReportWine={vi.fn()}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText('14.3.2024')).toBeInTheDocument();
});
