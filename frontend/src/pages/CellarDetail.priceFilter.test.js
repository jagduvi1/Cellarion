import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import CellarDetail from './CellarDetail';

// "Price paid" on the cellar page: a range chosen in the filter is sent to the
// server with its currency, shows as one chip, arrives by link, and comes off
// again by its chip, with the bottles without a price. The slider's stops are
// asked for as the filter opens. A cellar without a single price is not offered it.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k, d, o) => (o ? `${k}:${Object.values(o).join('|')}` : k), i18n: { language: 'en' } }),
}));

let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));

const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const CELLAR = { _id: 'c1', name: 'Home', userRole: 'owner', bottleCount: 2 };
const bottle = (n) => ({ _id: `b${n}`, status: 'active', vintage: '2019', cellar: 'c1', wineDefinition: { _id: 'w1', name: 'Wine' } });
let totalValue;
let owned;
// The answer to a request for the slider's stops, by its currency.
let stopsFor;

const api = vi.fn(async (url) => {
  if (url.startsWith('/api/cellars/c1?')) {
    return ok({
      cellar: CELLAR,
      bottles: { items: [{ key: 'w1::2019::750ml', count: 2, bottles: [bottle(1), bottle(2)] }], total: 1, bottleTotal: 2, grouped: true },
      facets: {}, baseFacets: {}, facetMeta: {},
    });
  }
  if (url === '/api/cellars/c1/maturity-counts') return ok({ maturity: {}, total: 2 });
  if (url.startsWith('/api/cellars/c1/statistics')) return ok({ statistics: { totalBottles: 2, uniqueWines: 1, totalValue, convertedTotal: totalValue, convertedAverage: totalValue / 2 } });
  if (url === '/api/cellars') return ok({ cellars: owned });
  if (url.startsWith('/api/cellars/multi/price-stops?')) return stopsFor(new URLSearchParams(url.split('?')[1]).get('priceCurrency'));
  if (url.startsWith('/api/cellars/multi/bottles?')) return ok({ bottles: { items: [], total: 0, bottleTotal: 0, grouped: true }, facets: {}, baseFacets: {}, facetMeta: {} });
  if (url.startsWith('/api/racks')) return ok({ racks: [] });
  if (url.startsWith('/api/climate/')) return ok({ devices: [] });
  return ok({});
});

const cellarCalls = () => api.mock.calls.map(([u]) => u).filter((u) => u.startsWith('/api/cellars/c1?'))
  .map((u) => new URLSearchParams(u.split('?')[1]));
const stopCalls = () => api.mock.calls.filter(([u]) => u.startsWith('/api/cellars/multi/price-stops?'))
  .map(([u]) => Object.fromEntries(new URLSearchParams(u.split('?')[1])));
const lastCall = () => cellarCalls()[cellarCalls().length - 1];
const chips = () => Array.from(document.querySelectorAll('.active-filter-chip')).map((c) => c.textContent.replace('×', ''));

const memoryStorage = () => {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
};

beforeEach(() => {
  api.mockClear();
  totalValue = 60;
  owned = [CELLAR];
  stopsFor = async () => ok({ stops: [10, 20, 50, 90], lowest: 10, highest: 90, unpriced: 4, currency: 'CHF' });
  vi.stubGlobal('sessionStorage', memoryStorage());
  vi.stubGlobal('localStorage', memoryStorage());
  auth = { apiFetch: api, user: { id: 'u1', preferences: { currency: 'CHF' } }, updatePreferences: vi.fn(async () => ({ success: true })) };
});
afterEach(() => vi.unstubAllGlobals());

const renderAt = (url) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes><Route path="/cellars/:id" element={<CellarDetail />} /></Routes>
  </MemoryRouter>,
);

const openFilter = async () => fireEvent.click(await screen.findByLabelText('cellarDetail.toggleFilters'));

test('a range chosen in the filter goes to the server in the member\'s currency, and is one chip', async () => {
  renderAt('/cellars/c1');
  await openFilter();
  await screen.findByText('bottleDetail.pricePaid');
  const [from, to] = ['#bfm-price-min', '#bfm-price-max'].map((id) => document.querySelector(id));
  fireEvent.change(from, { target: { value: '20' } });
  fireEvent.blur(from);
  await waitFor(() => expect(lastCall().get('minPrice')).toBe('20'));
  fireEvent.change(to, { target: { value: '50' } });
  fireEvent.blur(to);
  await waitFor(() => expect(Object.fromEntries(lastCall())).toMatchObject({ minPrice: '20', maxPrice: '50', priceCurrency: 'CHF' }));
  expect(chips()).toEqual(['cellarDetail.ratingChipRange:20 CHF|50 CHF']);

  fireEvent.click(document.querySelector('.active-filter-chip-remove'));
  await waitFor(() => expect(lastCall().get('minPrice')).toBeNull());
  expect(lastCall().get('maxPrice')).toBeNull();
  expect(lastCall().get('priceCurrency')).toBeNull();
  expect(chips()).toEqual([]);
});

test('a link carries a range', async () => {
  renderAt('/cellars/c1?maxPrice=30&priceCurrency=EUR');
  await waitFor(() => expect(cellarCalls().length).toBeGreaterThan(0));
  expect(Object.fromEntries(lastCall())).toMatchObject({ maxPrice: '30', priceCurrency: 'EUR' });
  await waitFor(() => expect(chips()).toEqual(['cellarDetail.ratingChipMax:30 EUR']));
});

test('a cellar without a single price is not offered the filter', async () => {
  totalValue = 0;
  renderAt('/cellars/c1');
  await waitFor(() => expect(api.mock.calls.some(([u]) => u.startsWith('/api/cellars/c1/statistics'))).toBe(true));
  await openFilter();
  await screen.findByText('cellarDetail.filterModalTitle');
  await waitFor(() => expect(screen.queryByText('bottleDetail.pricePaid')).not.toBeInTheDocument());
});

const LOW = 'cellarDetail.priceLowest';
const HIGH = 'cellarDetail.priceHighest';
const handle = (name) => screen.findByRole('slider', { name });
const pill = () => screen.queryByRole('button', { name: /^cellarDetail\.includeUnpriced/ });
/** A handle drawn over these stops with the mouse, and let go. */
const drag = async (name, ...places) => {
  const slider = await handle(name);
  const pointer = (type, clientX) => fireEvent(slider, Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerType: 'mouse' }));
  pointer('pointerdown', 100);
  pointer('pointermove', 130);
  places.forEach((value) => fireEvent.change(slider, { target: { value: String(value) } }));
  const during = cellarCalls().length;
  pointer('pointerup', 130);
  return during;
};

test('the stops are asked for when the filter opens, not before, and again the next time', async () => {
  renderAt('/cellars/c1');
  await waitFor(() => expect(cellarCalls().length).toBeGreaterThan(0));
  expect(stopCalls()).toEqual([]);
  await openFilter();
  await handle(LOW);
  expect(stopCalls()).toEqual([{ cellars: 'c1', priceCurrency: 'CHF' }]);
  fireEvent.click(screen.getByLabelText('common.close'));
  expect(screen.queryByRole('slider')).toBeNull();
  await openFilter();
  await handle(LOW);
  expect(stopCalls()).toHaveLength(2);
});

test('with several cellars in view the stops are of all of them', async () => {
  owned = [CELLAR, { _id: 'c2', name: 'Annex', userRole: 'owner' }];
  renderAt('/cellars/c1?scope=owned');
  await waitFor(() => expect(api.mock.calls.some(([u]) => u.startsWith('/api/cellars/multi/bottles?'))).toBe(true));
  await openFilter();
  await handle(LOW);
  expect(stopCalls()).toEqual([{ cellars: 'c1,c2', priceCurrency: 'CHF' }]);
});

test('a drag fetches the list once, when the handle is let go; back at its end the range is gone', async () => {
  renderAt('/cellars/c1');
  await openFilter();
  await waitFor(() => expect(cellarCalls()).toHaveLength(1));
  expect(await drag(HIGH, 2, 1)).toBe(1);
  await waitFor(() => expect(Object.fromEntries(lastCall())).toMatchObject({ maxPrice: '20', priceCurrency: 'CHF' }));
  expect(cellarCalls()).toHaveLength(2);
  expect(lastCall().get('minPrice')).toBeNull();
  expect(chips()).toEqual(['cellarDetail.ratingChipMax:20 CHF']);
  await drag(HIGH, 3);
  await waitFor(() => expect(lastCall().get('maxPrice')).toBeNull());
  expect(lastCall().get('priceCurrency')).toBeNull();
  expect(chips()).toEqual([]);
});

test('bottles without a price are asked for beside the range, said on its chip, and go away with it', async () => {
  renderAt('/cellars/c1?minPrice=20&priceCurrency=CHF');
  await openFilter();
  await handle(LOW);
  fireEvent.click(pill());
  await waitFor(() => expect(Object.fromEntries(lastCall())).toMatchObject({ minPrice: '20', includeUnpriced: '1' }));
  expect(chips()).toEqual(['cellarDetail.priceChipOrNone:cellarDetail.ratingChipMin:20 CHF']);
  // One filter, not two.
  expect(document.querySelector('.filter-badge').textContent).toBe('1');

  fireEvent.click(document.querySelector('.active-filter-chip-remove'));
  await waitFor(() => expect(lastCall().get('minPrice')).toBeNull());
  expect(lastCall().get('includeUnpriced')).toBeNull();
  expect(JSON.parse(sessionStorage.getItem('cellarFilters:c1')).includeUnpriced).toBe('');
  expect(pill()).toBeNull();
});

test('a link and the selection kept for the cellar carry the switch, and "Clear all" turns it off', async () => {
  const { unmount } = renderAt('/cellars/c1?maxPrice=30&includeUnpriced=1');
  await waitFor(() => expect(lastCall()?.get('includeUnpriced')).toBe('1'));
  unmount();
  api.mockClear();
  renderAt('/cellars/c1');
  await waitFor(() => expect(Object.fromEntries(lastCall() || [])).toMatchObject({ maxPrice: '30', includeUnpriced: '1' }));
  fireEvent.click(document.querySelector('.active-filters-clear'));
  await waitFor(() => expect(lastCall().get('maxPrice')).toBeNull());
  expect(lastCall().get('includeUnpriced')).toBeNull();
});

test('a link with the switch and no amount asks for nothing', async () => {
  renderAt('/cellars/c1?type=red&includeUnpriced=1');
  await waitFor(() => expect(lastCall()?.get('type')).toBe('red'));
  expect(lastCall().get('includeUnpriced')).toBeNull();
  expect(chips()).toEqual(['Red']);
});

test.each([
  ['fails', async () => ({ ok: false, status: 500, json: async () => ({ error: 'no' }) })],
  ['gets no answer', async () => { throw new TypeError('offline'); }],
])('when the request for the stops %s, the two fields are there and nothing is said of it', async (_how, answer) => {
  stopsFor = answer;
  renderAt('/cellars/c1');
  await openFilter();
  await waitFor(() => expect(stopCalls()).toHaveLength(1));
  await screen.findByText('bottleDetail.pricePaid');
  expect(screen.queryByRole('slider')).toBeNull();
  expect(document.querySelector('.alert-error')).toBeNull();
  const from = document.querySelector('#bfm-price-min');
  fireEvent.change(from, { target: { value: '20' } });
  fireEvent.blur(from);
  await waitFor(() => expect(lastCall().get('minPrice')).toBe('20'));
});

test('while the stops in the new currency are on their way, those of the old one are not shown under its name', async () => {
  stopsFor = (currency) => (currency === 'SEK' ? ok({ stops: [100, 200, 900], lowest: 100, highest: 900, unpriced: 0, currency }) : new Promise(() => {}));
  renderAt('/cellars/c1?minPrice=200&priceCurrency=SEK');
  await openFilter();
  expect((await handle(HIGH)).getAttribute('aria-valuetext')).toBe('900 SEK');
  fireEvent.click(document.querySelector('.bfm-clear-btn'));
  await waitFor(() => expect(stopCalls()).toHaveLength(2));
  expect(screen.queryByRole('slider')).toBeNull();
});

test('the stops of a currency the range no longer has are not shown, however late they come', async () => {
  let late;
  stopsFor = (currency) => (currency === 'SEK'
    ? new Promise((resolve) => { late = () => resolve(ok({ stops: [100, 200, 900], lowest: 100, highest: 900, unpriced: 0, currency })); })
    : ok({ stops: [10, 20, 50, 90], lowest: 10, highest: 90, unpriced: 4, currency }));
  renderAt('/cellars/c1?minPrice=200&priceCurrency=SEK');
  await openFilter();
  await waitFor(() => expect(stopCalls()).toEqual([{ cellars: 'c1', priceCurrency: 'SEK' }]));
  fireEvent.click(document.querySelector('.bfm-clear-btn'));
  await waitFor(() => expect(stopCalls()).toHaveLength(2));
  expect((await handle(HIGH)).getAttribute('aria-valuetext')).toBe('90 CHF');
  await act(async () => { late(); });
  expect((await handle(HIGH)).getAttribute('aria-valuetext')).toBe('90 CHF');
});
