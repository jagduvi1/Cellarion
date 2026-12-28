import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, answer, memoryStorage } from './__fixtures__/tasting';

// A group is mostly made once the evening is over, on the page of a closed
// tasting, which asks for nothing by itself: what the first tap did has to be
// found out by the second. How the question reads is in PeoplePanel.test.js.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => true }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: TastingRoom } = await import('./TastingRoom');

const CHANGED = 'The group changed while you were working. Look again, then try once more.';

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

test('a group whose answer was lost is found by the next tap: the question closes, and the page has the way to the group', async () => {
  let view = plannedHostView({ status: 'closed', name: 'Barolo night', glasses: [], can: { delete: true, makeGroup: true }, group: null });
  let lost = true;
  auth = {
    user: { id: 'u1' },
    // The server: the first request makes the group and its answer never arrives, the second finds the tasting in one.
    apiFetch: vi.fn(async () => {
      if (!lost) return answer({ error: CHANGED, code: 'tasting_group_changed' }, 409);
      lost = false;
      view = { ...view, version: 6, can: { delete: true, makeGroup: false }, group: { id: 'g1', name: 'Barolo night' } };
      throw new TypeError('Failed to fetch');
    }),
  };
  const session = { by: 'u1', guest: false, load: vi.fn(async () => answer({ tasting: view })), saveEntry: vi.fn(), leave: vi.fn() };
  render(<MemoryRouter><TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} /></MemoryRouter>);
  await screen.findByRole('tab', { name: 'Host' });
  await act(async () => {});
  await act(async () => { fireEvent.click(screen.getByRole('tab', { name: 'Host' })); });
  fireEvent.click(screen.getByRole('button', { name: 'Make a group of these people' }));
  const create = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create' })); });

  await create();
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Barolo night' })).toBeNull();
  await create();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('link', { name: 'Barolo night' }).getAttribute('href')).toBe('/tastings/groups/g1');
  expect(auth.apiFetch).toHaveBeenCalledTimes(2);
});
