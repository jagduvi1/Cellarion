import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { __setFeatureFlagsForTest } from '../utils/featureFlags';
import Statistics from './Statistics';

// Which map the Statistics page has: by region for those who have it, else by country as
// before. "See these wines" opens the bottles of that region by its id, because two
// countries can have a region of one name.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k, o) => (o && typeof o === 'object' && o.count != null ? `${k}:${o.count}` : k) }) }));
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../components/charts/WorldMapChart', () => ({ default: () => <p>by country</p> }));
vi.mock('../components/charts/RegionMap', () => ({
  default: ({ regionMap, onShow }) => <button type="button" onClick={() => onShow(regionMap.places[0])}>by region</button>,
}));
vi.mock('../components/ValueOverTimeChart', () => ({ default: () => null }));

const empty = () => {
  const bands = () => ({ '0-20': 0, '21-40': 0, '41-60': 0, '61-80': 0, '81-100': 0 });
  const rating = () => ({ byRating: bands(), avg: null, count: 0 });
  const phases = { declining: 0, late: 0, peak: 0, early: 0, notReady: 0, noProfile: 1 };
  return {
    overview: { totalBottles: 1, totalConsumed: 0, uniqueWines: 1, totalCellars: 1, totalCountries: 1, totalGrapes: 0, totalValue: 0, currency: 'EUR', avgPrice: 0, targetRatingScale: '5', regretIndex: 0 },
    byType: { red: 1 }, byCountry: [{ name: 'Italy', code: 'IT', count: 1 }], byRegion: [], byGrape: [], byVintage: [], byRating: bands(),
    ratingViews: { all: rating(), cellar: rating(), history: rating() }, byBottleSize: {}, byPurchaseYear: [], maturity: phases, maturityCoverage: { sommSet: 0, none: 1 },
    topValueBottles: [], consumptionByYear: [], consumptionByReason: { drank: 0, gifted: 0, sold: 0, other: 0 },
    cellarBreakdown: [{ id: 'cA', name: 'Home', bottleCount: 1, value: 0, uniqueWines: 1, maturity: phases, regretIndex: 0 }],
    maturityForecast: [], urgencyLadder: [], holdingTime: [], joyPerDollar: [], regretSignal: { surprises: [], disappointments: [], avgDelta: null, count: 0 },
    pace: { avgIntakePerYear: 0, avgOutputPerYear: 0, netPerYear: 0, runway: null }, topProducers: [],
  };
};
const PIEDMONT = { id: 'r1', name: 'Piedmont', country: 'Italy', code: 'IT', lat: 44.75, lng: 8.05, count: 1 };
const Where = () => { const { pathname, search } = useLocation(); return <p data-testid="where">{pathname + search}</p>; };

const show = (state, regionMap) => {
  __setFeatureFlagsForTest([{ key: 'regionMap', state }]);
  auth = { user: { id: 'u1', preferences: { earlyAccess: true } }, apiFetch: vi.fn(async (url) => ({ ok: true, status: 200, json: async () => (url === '/api/stats/overview' ? { stats: { ...empty(), regionMap } } : {}) })) };
  render(<MemoryRouter initialEntries={['/statistics']}><Routes><Route path="/statistics" element={<Statistics />} /><Route path="*" element={<Where />} /></Routes></MemoryRouter>);
};
afterEach(() => __setFeatureFlagsForTest([]));

test('whoever has it sees the map by region, and its wines are those of the region itself', async () => {
  show('beta', { places: [PIEDMONT], notOnMap: 0 });
  fireEvent.click(await screen.findByText('by region'));
  expect(screen.getByTestId('where')).toHaveTextContent('/cellars/cA?region=r1&scope=owned');
});

test.each([
  ['before it is open', 'off', { places: [PIEDMONT], notOnMap: 0 }],
  ['without a place for any region', 'everyone', { places: [], notOnMap: 1 }],
  ['from a server that does not know it yet', 'everyone', undefined],
])('the map by country stays %s', async (_when, state, regionMap) => {
  show(state, regionMap);
  expect(await screen.findByText('by country')).toBeInTheDocument();
  expect(screen.queryByText('by region')).toBeNull();
});
