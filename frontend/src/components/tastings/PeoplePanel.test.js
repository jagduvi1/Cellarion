import { render, screen, fireEvent, act } from '@testing-library/react';
import { plannedHostView, answer, deferred } from './__fixtures__/tasting';

// Who is in the tasting, for the host: nobody is offered to be removed whom
// the server keeps on the list, and a QR code is of the link on screen.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: PeoplePanel } = await import('./PeoplePanel');

const act_ = vi.fn(async () => ({}));

beforeEach(() => {
  act_.mockClear();
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) };
});

test('a member who said no stays on the list and is not offered to be removed', () => {
  const view = plannedHostView();
  const tasters = [...view.tasters, { id: 't-dan', name: 'Dan', role: 'taster', state: 'declined', guest: false, me: false }];
  render(<PeoplePanel tasting={{ ...view, tasters }} act={act_} />);
  expect(screen.getByText('Declined')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Remove Dan' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove Ben' })).toBeTruthy();
});

test('nobody is called the helper where nothing is left to help with', () => {
  const people = (over) => ({ ...plannedHostView(over), tasters: plannedHostView().tasters.map((one) => (one.id === 't-ben' ? { ...one, role: 'helper' } : one)) });
  const { rerender } = render(<PeoplePanel tasting={people({ mode: 'double_blind', keyHolder: 'helper' })} act={act_} />);
  expect(screen.getByText('Helper')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Not the helper' })).toBeTruthy();
  rerender(<PeoplePanel tasting={people({ mode: 'double_blind', bring: true, keyHolder: 'bringers' })} act={act_} />);
  expect(screen.queryByText('Helper')).toBeNull();
});

test('taking somebody out says what goes with them, a bottle they were bringing included', () => {
  render(<PeoplePanel tasting={plannedHostView({ bring: true, mode: 'blind', keyHolder: 'bringers' })} act={act_} />);
  fireEvent.click(screen.getByRole('button', { name: 'Remove Ben' }));
  expect(screen.getByText(/^Ben leaves the tasting, and what they entered in it is deleted\. Before the start, a bottle they were bringing/)).toBeTruthy();
});

test('a QR code asked for before a new link was made never lands under the new link', async () => {
  const slow = deferred();
  auth.apiFetch = vi.fn(() => slow.promise);
  const view = plannedHostView({ join: { open: true, code: 'OLDCODEOLDCODEOLDCODE1' } });
  const { rerender } = render(<PeoplePanel tasting={view} act={act_} />);
  fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }));
  // The host makes a new link while the picture of the old one is still on its way.
  rerender(<PeoplePanel tasting={{ ...view, version: 6, join: { open: true, code: 'NEWCODENEWCODENEWCODE1' } }} act={act_} />);
  await act(async () => { slow.resolve(answer({ url: 'https://example.test/tastings/join/OLDCODEOLDCODEOLDCODE1', dataUrl: 'data:image/png;base64,old' })); });
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.getByRole('button', { name: 'Show QR code' })).toBeTruthy();
});

test('a QR code of the link on screen is shown', async () => {
  auth.apiFetch = vi.fn(async () => answer({ url: 'x', dataUrl: 'data:image/png;base64,now' }));
  render(<PeoplePanel tasting={plannedHostView({ join: { open: true, code: 'OLDCODEOLDCODEOLDCODE1' } })} act={act_} />);
  fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }));
  expect((await screen.findByRole('img')).getAttribute('src')).toBe('data:image/png;base64,now');
});

test('once every wine is revealed the join link is not offered: the server lets nobody in by it then', () => {
  const revealed = plannedHostView({ status: 'revealed', join: { open: false, code: 'OLDCODEOLDCODEOLDCODE1' } });
  render(<PeoplePanel tasting={revealed} act={act_} />);
  expect(screen.queryByRole('checkbox')).toBeNull();
  // A member can still be invited by name.
  expect(screen.getByRole('searchbox')).toBeTruthy();
});

test('while the tasting is planned or running the link can be opened', () => {
  render(<PeoplePanel tasting={plannedHostView({ status: 'running' })} act={act_} />);
  expect(screen.getByRole('checkbox', { name: 'Let people join by link or QR code' })).toBeTruthy();
});
