import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import en from '../locales/en/translation.json';

// Settings → Early access: the one switch for every feature in early access,
// the list of what is in early access now (shown whether the switch is on or
// not), what was released lately, and "Give feedback" for those trying it.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, a, b) => (typeof a === 'string' ? a : key) + (b ? `:${JSON.stringify(b)}` : (a && typeof a === 'object' ? `:${JSON.stringify(a)}` : '')),
    i18n: { language: 'en-GB' },
  }),
}));
let auth;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('./BetaFeedbackModal', () => ({ default: ({ feature }) => <div data-testid="feedback">{feature}</div> }));

const { __setFeatureFlagsForTest } = await import('../utils/featureFlags');
const EarlyAccessSettings = (await import('./EarlyAccessSettings')).default;

const renderIt = () => render(<MemoryRouter><EarlyAccessSettings /></MemoryRouter>);
const updatePreferences = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  updatePreferences.mockResolvedValue({ success: true });
  auth = { user: { id: 'u1', preferences: { earlyAccess: false } }, updatePreferences };
  __setFeatureFlagsForTest([
    { key: 'tableEdit', state: 'beta', betaAt: '2026-12-12T08:00:00.000Z', releasedAt: null, forumPath: '/community/discussions/table-edit' },
  ]);
});

test('the list shows what is in early access even with the switch off; feedback only once you try it', () => {
  renderIt();
  const toggle = screen.getByRole('checkbox');
  expect(toggle).not.toBeChecked();
  expect(screen.getByText('Edit prices and vintages in the table')).toBeInTheDocument();
  expect(screen.getByText(/in the Table tab: the Edit button/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Discuss with other testers' })).toHaveAttribute('href', '/community/discussions/table-edit');
  expect(screen.queryByRole('button', { name: 'Give feedback' })).toBeNull();
});

test('the switch saves earlyAccess and reports a failure', async () => {
  renderIt();
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(updatePreferences).toHaveBeenCalledWith({ earlyAccess: true }));

  updatePreferences.mockResolvedValue({ success: false, error: 'Network down' });
  fireEvent.click(screen.getByRole('checkbox'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Network down');
});

test('with early access on, Give feedback opens the form for that feature', () => {
  auth = { ...auth, user: { ...auth.user, preferences: { earlyAccess: true } } };
  renderIt();
  expect(screen.getByRole('checkbox')).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Give feedback' }));
  return screen.findByTestId('feedback').then((el) => expect(el).toHaveTextContent('tableEdit'));
});

test('nothing in early access says so; a feature released lately is listed, an old release is not', () => {
  const recent = new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString();
  const old = new Date(Date.now() - 200 * 24 * 3600 * 1000).toISOString();
  __setFeatureFlagsForTest([
    { key: 'tableEdit', state: 'everyone', betaAt: null, releasedAt: recent, forumPath: null },
    { key: 'ancient', state: 'everyone', betaAt: null, releasedAt: old, forumPath: null },
  ]);
  renderIt();
  expect(screen.getByText('Nothing is in early access right now.')).toBeInTheDocument();
  expect(screen.getByText('Recently released')).toBeInTheDocument();
  expect(screen.getByText('Edit prices and vintages in the table')).toBeInTheDocument();
  expect(screen.queryByText('ancient')).toBeNull();
});

test('a demo account, which cannot file tickets, gets no feedback button', () => {
  auth = { ...auth, user: { ...auth.user, isDemo: true, preferences: { earlyAccess: true } } };
  renderIt();
  expect(screen.getByText('Edit prices and vintages in the table')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Give feedback' })).toBeNull();
});

test('the heading, the date line and the empty text say "early access", never "beta"', () => {
  const listed = renderIt();
  expect(screen.getByRole('heading', { name: 'In early access now' })).toBeInTheDocument();
  expect(screen.getByText(/In early access since/)).toHaveTextContent('12 December 2026');
  expect(listed.container).not.toHaveTextContent(/beta/i);
  listed.unmount();

  __setFeatureFlagsForTest([]);
  const empty = renderIt();
  expect(screen.getByText('Nothing is in early access right now.')).toBeInTheDocument();
  expect(empty.container).not.toHaveTextContent(/beta/i);
});

test('the English locale carries the same words, and Help quotes the heading as it is', () => {
  expect(en.earlyAccess).toMatchObject({
    inBetaTitle: 'In early access now',
    noneInBeta: 'Nothing is in early access right now.',
    since: 'In early access since {{date}}',
  });
  expect(en.help.sections.earlyAccess.d3).toContain(`"${en.earlyAccess.inBetaTitle}"`);
  expect(en.help.sections.earlyAccess.d4).toContain(`"${en.earlyAccess.inBetaTitle}"`);
});
