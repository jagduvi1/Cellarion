import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import AnalyticsTable from './AnalyticsTable';

// The table's Edit button: Vintage and Price become inputs (the rest stays
// text), the server is asked for the bottles' currency while a price can be
// typed, and "Done editing" saves what is waiting and reloads the rows.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fb, opts) => {
      const s = typeof fb === 'string' ? fb : key;
      return opts ? s.replace(/\{\{(\w+)\}\}/g, (_, k) => (opts[k] ?? '')) : s;
    },
  }),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch: vi.fn(), user: { preferences: { currency: 'SEK' } } }),
}));
vi.mock('./AnalyticsCharts', () => ({ default: () => null }));
// The Edit button is behind the 'tableEdit' early-access flag.
vi.mock('../utils/featureFlags', () => ({ useFeature: vi.fn(() => true) }));

const jsonRes = (body, status = 200) => ({ ok: status < 300, status, json: () => Promise.resolve(body) });
const CATALOGUE = [
  { key: 'wine.producer', label: 'Producer', domain: 'wine', type: 'text', sortable: true, filterable: true, ops: ['contains'] },
  { key: 'bottle.vintage', label: 'Vintage', domain: 'inventory', type: 'text', sortable: true, filterable: true, ops: ['eq'] },
  { key: 'purchase.price', label: 'Price', domain: 'purchase', type: 'decimal', unit: 'currency', sortable: true, filterable: true, ops: ['eq'] },
  { key: 'purchase.currency', label: 'Currency', domain: 'purchase', type: 'text', sortable: true, filterable: true, ops: ['eq'] },
];
const ROWS = [
  { id: 'b1', values: { 'wine.producer': 'G.D. Vajra', 'bottle.vintage': '2013', 'purchase.price': null, 'purchase.currency': 'SEK' } },
  { id: 'b2', values: { 'wine.producer': 'G.D. Vajra', 'bottle.vintage': '2019', 'purchase.price': 299, 'purchase.currency': 'SEK' } },
];

vi.mock('../api/analytics', () => ({
  getAnalyticsCatalogue: vi.fn(),
  runAnalyticsQuery: vi.fn(),
  listViews: vi.fn(), saveView: vi.fn(), updateView: vi.fn(), deleteView: vi.fn(), starPreset: vi.fn(),
  listDashboards: vi.fn(), createDashboard: vi.fn(), updateDashboard: vi.fn(),
}));
vi.mock('../api/cellars', () => ({ listCellars: vi.fn() }));
vi.mock('../api/bottles', () => ({ bulkEditBottles: vi.fn() }));

const analytics = await import('../api/analytics');
const { listCellars } = await import('../api/cellars');
const { bulkEditBottles } = await import('../api/bottles');
const { useFeature } = await import('../utils/featureFlags');

// The member's chosen columns (Node 25's own localStorage stub lacks the methods).
const stored = new Map();
vi.stubGlobal('localStorage', {
  getItem: (k) => (stored.has(k) ? stored.get(k) : null),
  setItem: (k, v) => stored.set(k, String(v)),
  removeItem: (k) => stored.delete(k),
});

beforeEach(() => {
  vi.clearAllMocks();
  useFeature.mockReturnValue(true);
  stored.set('cellarion_analytics_columns', JSON.stringify(['wine.producer', 'bottle.vintage', 'purchase.price']));
  analytics.getAnalyticsCatalogue.mockResolvedValue(jsonRes({ fields: CATALOGUE }));
  analytics.listViews.mockResolvedValue(jsonRes({ views: [], starredPresets: [] }));
  analytics.listDashboards.mockResolvedValue(jsonRes({ dashboards: [] }));
  listCellars.mockResolvedValue(jsonRes({ cellars: [] }));
  analytics.runAnalyticsQuery.mockResolvedValue(jsonRes({ mode: 'rows', rows: ROWS, total: 2, scope: { cellars: [] } }));
  bulkEditBottles.mockImplementation(async (_api, edits) => jsonRes({
    saved: edits.map((e) => ({ id: e.id, vintage: e.fields.vintage ?? '2013', price: e.fields.price ?? null, currency: 'SEK' })),
    skipped: [],
  }));
});

test('without the tableEdit flag there is no Edit button', async () => {
  useFeature.mockReturnValue(false);
  render(<AnalyticsTable />);
  await screen.findAllByText('G.D. Vajra');
  expect(useFeature).toHaveBeenCalledWith('tableEdit');
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
});

test('shows no Beta badge', async () => {
  render(<AnalyticsTable />);
  await screen.findAllByText('G.D. Vajra');
  expect(screen.queryByText(/beta/i)).toBeNull();
});

test('Edit turns Vintage and Price into inputs, asks for the currency, and Done editing saves then reloads', async () => {
  render(<AnalyticsTable />);
  await screen.findAllByText('G.D. Vajra');
  expect(screen.queryByRole('textbox')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const price1 = await screen.findByLabelText('Price, row 1');
  expect(screen.getByLabelText('Vintage, row 2')).toHaveValue('2019');
  expect(screen.getAllByRole('textbox')).toHaveLength(4); // the producer stays text
  // The price cell shows its bottle's currency, so the query asks for it.
  const editQuery = analytics.runAnalyticsQuery.mock.calls.at(-1)[1];
  expect(editQuery.columns).toEqual(['wine.producer', 'bottle.vintage', 'purchase.price', 'purchase.currency']);
  expect(within(price1.closest('td')).getByText('SEK')).toBeInTheDocument();

  fireEvent.focus(price1);
  fireEvent.change(price1, { target: { value: '180' } });
  fireEvent.blur(price1);
  const queriesBefore = analytics.runAnalyticsQuery.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Done editing' }));

  await waitFor(() => expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument());
  expect(bulkEditBottles).toHaveBeenCalledTimes(1);
  expect(bulkEditBottles.mock.calls[0][1]).toEqual([{ id: 'b1', fields: { price: 180 } }]);
  // Leaving edit mode reloads the rows, with the columns the member chose.
  await waitFor(() => expect(analytics.runAnalyticsQuery.mock.calls.length).toBeGreaterThan(queriesBefore));
  expect(analytics.runAnalyticsQuery.mock.calls.at(-1)[1].columns).toEqual(['wine.producer', 'bottle.vintage', 'purchase.price']);
  expect(screen.queryByRole('textbox')).toBeNull();
});
