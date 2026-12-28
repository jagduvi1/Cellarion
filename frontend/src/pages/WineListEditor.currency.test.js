/**
 * The currency of a wine list in its editor: a wine gets its price in the
 * list's currency, the currency and the symbol a list prints go together, and
 * while the prices of another currency are on their way none from before is
 * offered.
 */
import { render, screen, fireEvent, act } from '@testing-library/react';
import '../i18n';

vi.mock('../api/wineLists', () => ({
  getWineList: vi.fn(),
  getCellarWines: vi.fn(),
  getWineListOwnFields: vi.fn(async () => ({ ok: true, json: async () => ({ keys: [] }) })),
  updateWineList: vi.fn(async () => ({ ok: true, json: async () => ({ __v: 1 }) })),
  publishWineList: vi.fn(),
  unpublishWineList: vi.fn(),
  uploadWineListLogo: vi.fn(),
  getWineListStats: vi.fn(),
  previewWineListPdf: vi.fn(),
}));
const { authState } = vi.hoisted(() => ({ authState: { apiFetch: vi.fn(), user: { _id: 'me' } } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'c1', listId: 'l1' }),
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}));

const api = await import('../api/wineLists');
const WineListEditor = (await import('./WineListEditor')).default;

const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const HINT = 'What you paid is converted into this currency when a wine gets its price. Prices already on the list are not converted.';
// What the two wines cost, in each currency the server is asked for.
const COST = { EUR: [30, 12], SEK: [300, 120], GBP: [15, 6], USD: [60, 24] };
const winesIn = (currency) => ['Alder', 'Birch'].map((name, i) => (
  { wine: { _id: name, name, type: 'red', grapes: [] }, vintage: '2019', bottleSize: '750ml', stock: 1, avgPrice: COST[currency]?.[i] ?? null }));

async function open(layout = { currency: 'EUR', currencySymbol: '€' }, autoGroupEntries = []) {
  api.getWineList.mockResolvedValue(res({
    _id: 'l1', __v: 0, userRole: 'owner', name: 'Spring menu', structureMode: 'auto', language: 'en',
    autoGrouping: { groupBy: 'type', levels: ['type'], withinGroup: 'name' },
    autoGroupEntries, sections: [], branding: {}, layout, resolvedWines: [],
  }));
  render(<WineListEditor />);
  await screen.findByRole('button', { name: 'Layout' });
}
const press = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const tick = (name) => act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(name) })); });
const currency = () => screen.getByRole('combobox', { name: 'Currency' });
const symbol = () => screen.getByRole('textbox', { name: 'Currency symbol' });
const change = (field, value) => act(async () => { fireEvent.change(field, { target: { value } }); });
const prices = () => screen.queryAllByPlaceholderText('Bottle price').map((box) => box.value);
const askedFor = () => api.getCellarWines.mock.calls.map(([, , code]) => code);
const saved = async () => {
  await press('Save');
  const { layout, autoGroupEntries } = api.updateWineList.mock.calls.at(-1)[2];
  return { currency: layout.currency, symbol: layout.currencySymbol, prices: autoGroupEntries.map((e) => e.listPrice) };
};

beforeEach(() => {
  vi.clearAllMocks();
  api.getCellarWines.mockReset().mockImplementation(async (_, __, code) => res(winesIn(code)));
});

test('a wine that is ticked gets its price in the currency of the list', async () => {
  await open();
  await tick('Alder');
  expect(askedFor()).toEqual(['EUR']);
  expect(await saved()).toEqual({ currency: 'EUR', symbol: '€', prices: [30] });
});

test('a list without a currency is read as the server reads it, in dollars', async () => {
  await open({});
  await press('Layout');
  expect(askedFor()).toEqual(['USD']);
  expect(currency()).toHaveValue('USD');
  expect(symbol()).toHaveValue('$');
});

test('another currency brings its symbol; the next wine is priced in it, the one on the list keeps its price', async () => {
  await open();
  await tick('Alder');
  await press('Layout');
  expect(currency()).toHaveAccessibleDescription(HINT);
  await change(currency(), 'SEK');
  expect(symbol()).toHaveValue('kr');
  await press(/^Wines/);
  await tick('Birch');
  expect(askedFor()).toEqual(['EUR', 'SEK']);
  expect(await saved()).toEqual({ currency: 'SEK', symbol: 'kr', prices: [30, 120] });
});

test('£ or € as the symbol is a choice of that currency', async () => {
  await open({ currency: 'USD', currencySymbol: '$' });
  await press('Layout');
  await change(symbol(), '£');
  expect(currency()).toHaveValue('GBP');
  await press(/^Wines/);
  await tick('Alder');
  expect(await saved()).toEqual({ currency: 'GBP', symbol: '£', prices: [15] });
});

test('a symbol of the menu\'s own leaves the currency, and nothing is read anew', async () => {
  await open({ currency: 'CAD', currencySymbol: 'C$' });
  await press('Layout');
  await change(symbol(), '$');
  expect(currency()).toHaveValue('CAD');
  expect(symbol()).toHaveValue('$');
  expect(askedFor()).toEqual(['CAD']);
});

test('a currency the app does not offer is shown, not replaced', async () => {
  await open({ currency: 'PLN', currencySymbol: 'zł' });
  await press('Layout');
  expect(currency()).toHaveValue('PLN');
  expect(symbol()).toHaveValue('zł');
});

describe('while the prices of the new currency are not here', () => {
  /** Answers the asked currencies by hand: `answer(code)`. */
  const byHand = () => {
    const waiting = new Map();
    api.getCellarWines.mockImplementation((_, __, code) => new Promise((resolve) => { waiting.set(code, resolve); }));
    return (code, status) => act(async () => { waiting.get(code)(res(status ? {} : winesIn(code), status)); });
  };

  test('a wine gets no price, never the one of the currency from before', async () => {
    await open();
    const answer = byHand();
    await press('Layout');
    await change(currency(), 'SEK');
    await press(/^Wines/);
    await tick('Alder');
    expect(prices()).toEqual(['']);
    await answer('SEK');
    await tick('Birch');
    expect(prices()).toEqual(['', '120']);
  });

  test('of two choices the last one counts, whichever is answered first', async () => {
    await open();
    const answer = byHand();
    await press('Layout');
    await change(currency(), 'SEK');
    await change(currency(), 'GBP');
    await answer('GBP');
    await answer('SEK');
    await press(/^Wines/);
    await tick('Alder');
    expect(prices()).toEqual(['15']);
  });

  test('nor when they cannot be read, and the list still saves', async () => {
    await open();
    const answer = byHand();
    await press('Layout');
    await change(currency(), 'SEK');
    await answer('SEK', 500);
    await press(/^Wines/);
    await tick('Alder');
    expect(await saved()).toEqual({ currency: 'SEK', symbol: 'kr', prices: [null] });
  });
});
