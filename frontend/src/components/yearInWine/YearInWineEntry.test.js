import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { testT } from './__fixtures__/yearInWine';

// The way in from Statistics. A year opens when it is over: December says
// when, January leads to it, the rest of the year has a quiet link. Nothing
// with the feature off.

vi.mock('react-i18next', async () => {
  const { testT: t } = await import('./__fixtures__/yearInWine');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: YearInWineEntry } = await import('./YearInWineEntry');
const { __setFeatureFlagsForTest } = await import('../../utils/featureFlags');

const at = (y, m, d) => new Date(y, m - 1, d, 12);
const renderAt = (now) => render(<MemoryRouter><YearInWineEntry now={now} /></MemoryRouter>);

beforeEach(() => {
  auth = { user: { id: 'u1', preferences: { earlyAccess: true } } };
  __setFeatureFlagsForTest([{ key: 'yearInWine', state: 'beta' }]);
});
afterEach(() => { __setFeatureFlagsForTest([]); });

test('in December the running year is announced, not opened: no way in before 1 January', () => {
  __setFeatureFlagsForTest([{ key: 'yearInWine', state: 'everyone' }]);
  const { container } = renderAt(at(2026, 12, 31));
  expect(screen.getByText(testT('yearInWine.banner.opens', { year: 2026 }))).toBeInTheDocument();
  expect(container.querySelector('a')).toBeNull();
});

test('early access opens nothing early: the running year is locked for its members too', () => {
  const { container } = renderAt(at(2026, 12, 8));
  expect(screen.getByText(testT('yearInWine.banner.opens', { year: 2026 }))).toBeInTheDocument();
  expect(container.querySelector('a')).toBeNull();
});

test('on 1 January the year that just ended is ready, for everyone', () => {
  __setFeatureFlagsForTest([{ key: 'yearInWine', state: 'everyone' }]);
  renderAt(at(2027, 1, 1));
  expect(screen.getByText(testT('yearInWine.banner.ready', { year: 2026 }))).toBeInTheDocument();
  expect(screen.getByText('yearInWine.banner.cta').closest('a')).toHaveAttribute('href', '/year-in-wine/2026');
});

test('in January: the year that just ended', () => {
  renderAt(at(2027, 1, 20));
  expect(screen.getByText(testT('yearInWine.banner.ready', { year: 2026 }))).toBeInTheDocument();
  expect(screen.getByText('yearInWine.banner.cta').closest('a')).toHaveAttribute('href', '/year-in-wine/2026');
});

test('the rest of the year: a link only', () => {
  renderAt(at(2027, 5, 1));
  expect(screen.queryByText('yearInWine.banner.cta')).toBeNull();
  expect(screen.getByText('yearInWine.entry').closest('a')).toHaveAttribute('href', '/year-in-wine');
});

test('nothing for a member without the feature', () => {
  auth.user.preferences.earlyAccess = false;
  const { container } = renderAt(at(2026, 12, 8));
  expect(container).toBeEmptyDOMElement();
});
