import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { plannedHostView, answer, deferred } from './__fixtures__/tasting';

// Who is in the tasting, for the host: nobody is offered to be removed whom
// the server keeps on the list, and a QR code is of the link on screen.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
let flagOn = true;
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => flagOn }));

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
  expect(screen.getByText(/^Ben leaves the tasting, and what they entered for each wine is deleted\. Before the start, a bottle they were bringing/)).toBeTruthy();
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

test('by an open link the host reads what comes next, until the start', () => {
  const next = () => screen.queryByText(/^Send the link to your guests: they show in the list below as they join\. Nobody can taste before you tap “Start the tasting”/);
  const open = { join: { open: true, code: 'OLDCODEOLDCODEOLDCODE1' } };
  const { rerender } = render(<PeoplePanel tasting={plannedHostView(open)} act={act_} />);
  expect(next()).toBeTruthy();
  rerender(<PeoplePanel tasting={plannedHostView({ ...open, status: 'running' })} act={act_} />);
  expect(next()).toBeNull();
  rerender(<PeoplePanel tasting={plannedHostView()} act={act_} />);
  expect(next()).toBeNull();
});

test('a QR code of the link on screen is shown', async () => {
  auth.apiFetch = vi.fn(async () => answer({ url: 'x', dataUrl: 'data:image/png;base64,now' }));
  render(<PeoplePanel tasting={plannedHostView({ join: { open: true, code: 'OLDCODEOLDCODEOLDCODE1' } })} act={act_} />);
  fireEvent.click(screen.getByRole('button', { name: 'Show QR code' }));
  expect((await screen.findByRole('img')).getAttribute('src')).toBe('data:image/png;base64,now');
});

test('once every wine is revealed neither the join link nor an invitation is offered: the server lets nobody in then; somebody can still be taken out', () => {
  const revealed = plannedHostView({ status: 'revealed', can: { ...plannedHostView().can, invite: false }, join: { open: false, code: 'OLDCODEOLDCODEOLDCODE1' } });
  const { rerender } = render(<PeoplePanel tasting={revealed} act={act_} />);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(screen.getByRole('button', { name: 'Remove Ben' })).toBeTruthy();
  // Out of a closed one a member goes by themselves.
  rerender(<PeoplePanel tasting={{ ...revealed, status: 'closed' }} act={act_} />);
  expect(screen.queryByRole('button', { name: 'Remove Ben' })).toBeNull();
});

test('the host is asked to tell a member who was invited without a notification, until that member answers or is taken out again', async () => {
  const view = plannedHostView();
  const row = (id, name, over) => ({ id: `t-${id}`, userId: id, name, role: 'taster', state: 'invited', guest: false, me: false, ...over });
  auth.apiFetch = vi.fn(async (url) => answer({ users: url.includes('/friends') || url.includes('/search') ? [{ _id: 'u-anna', displayName: 'Anna' }, { _id: 'u-carl', displayName: 'Carl' }] : [] }));
  const quiet = { 'u-anna': ['u-anna'], 'u-carl': undefined };
  let asked;
  const act = vi.fn(async (call) => { await call; return { tasting: view, invited: 1, skipped: [], ...(quiet[asked] ? { quiet: quiet[asked] } : {}) }; });
  const { rerender } = render(<PeoplePanel tasting={view} act={act} />);
  const invite = async (id, name) => {
    asked = id;
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'an' } });
    fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(screen.getByRole('searchbox').value).toBe(''));
  };
  const show = (...rows) => rerender(<PeoplePanel tasting={{ ...view, tasters: [...view.tasters, ...rows] }} act={act} />);

  await invite('u-carl', 'Carl');
  show(row('u-carl', 'Carl'));
  expect(screen.queryByText(/no notification/)).toBeNull();
  await invite('u-anna', 'Anna');
  show(row('u-carl', 'Carl'), row('u-anna', 'Anna'));
  expect(screen.getByRole('status').textContent).toBe('Anna got no notification, because you invited them to a tasting not long ago. Let them know yourself.');
  show(row('u-anna', 'Anna', { state: 'joined' }));
  expect(screen.queryByText(/no notification/)).toBeNull();
});

test('while the tasting is planned or running the link can be opened, and a member invited by name', () => {
  render(<PeoplePanel tasting={plannedHostView({ status: 'running' })} act={act_} />);
  expect(screen.getByRole('searchbox')).toBeTruthy();
  expect(screen.getByRole('checkbox', { name: 'Let people join by link or QR code' })).toBeTruthy();
});

describe('making a group of the people', () => {
  const founding = (over = {}) => { const view = plannedHostView({ status: 'closed', name: 'Barolo night', ...over }); return { ...view, can: { ...view.can, makeGroup: true } }; };
  const open = (tasting) => render(
    <MemoryRouter initialEntries={['/tastings/x']}>
      <Routes>
        <Route path="/tastings/groups/:id" element={<p>the group</p>} />
        <Route path="*" element={<PeoplePanel tasting={tasting} act={act_} />} />
      </Routes>
    </MemoryRouter>,
  );
  const link = () => screen.queryByRole('button', { name: 'Make a group of these people' });
  beforeEach(() => { flagOn = true; });

  test('is offered where the server says it can be, and only to who sees tastings', () => {
    const { unmount } = open(founding());
    expect(link()).toBeTruthy();
    unmount();
    const without = open(plannedHostView({ status: 'closed' }));
    expect(link()).toBeNull();
    without.unmount();
    flagOn = false;
    open(founding());
    expect(link()).toBeNull();
  });

  test('says who is invited before anybody is, takes the name of the evening, and goes to the group', async () => {
    act_.mockImplementation(async (call) => (await call).json());
    auth.apiFetch = vi.fn(async () => answer({ group: { id: 'g1' }, invited: 2, skipped: [] }, 201));
    open(founding({ name: `${'Barolo '.repeat(14)}night` }));
    fireEvent.click(link());
    // Not everyone on the list: one who is only invited to the tasting is not asked (services/tastingGroupOps.createGroup).
    expect(screen.getByText('Everyone who has joined with an account gets an invitation. Guests are not included.')).toBeTruthy();
    const field = screen.getByRole('textbox', { name: 'Name' });
    expect(field.value.length).toBeLessThanOrEqual(80);
    expect(auth.apiFetch).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: ' Tuesday Club ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('the group')).toBeTruthy();
    expect(auth.apiFetch.mock.calls.map(([url, options]) => [url, JSON.parse(options.body)])).toEqual([['/api/tasting-groups', { name: 'Tuesday Club', fromTasting: 'tasting1' }]]);
  });

  test('one that was refused leaves the question open with the name in it', async () => {
    act_.mockImplementation(async () => null);
    open(founding());
    fireEvent.click(link());
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await act(async () => {});
    expect(screen.getByRole('textbox', { name: 'Name' }).value).toBe('Barolo night');
    expect(screen.getByRole('button', { name: 'Create' }).disabled).toBe(false);
  });
});
