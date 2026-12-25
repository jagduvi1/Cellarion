import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// /add-ons/build, where a member builds their own add-ons, and the way to it from Settings.
// Both are there only while the feature is on.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key, fallback) => fallback, i18n: { language: 'en' } }) }));
const apiFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ addOns: [], max: 5, rules: { version: '2026-12' } }) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', hasPassword: true }, apiFetch }) }));

const { __setFeatureFlagsForTest } = await import('../utils/featureFlags');
const AddOnsBuild = (await import('./AddOnsBuild')).default;
const BuildAddOnLink = (await import('../components/BuildAddOnLink')).default;

const show = (state) => {
  __setFeatureFlagsForTest(state ? [{ key: 'addOns', state }] : []);
  render(
    <MemoryRouter initialEntries={['/add-ons/build']}>
      <Routes>
        <Route path="/" element={<p>The front page</p>} />
        <Route path="/add-ons/build" element={<><AddOnsBuild /><BuildAddOnLink /></>} />
      </Routes>
    </MemoryRouter>,
  );
};

test('the page has its own add-ons under the same head as the list, and Settings leads to it', async () => {
  show('everyone');
  expect(await screen.findByText('You have no add-ons yet.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Register add-on' })).toBeEnabled();
  const [tab, inSettings] = screen.getAllByRole('link', { name: 'Build your own' });
  expect(tab).toHaveAttribute('aria-current', 'page');
  expect(inSettings).toHaveAttribute('href', '/add-ons/build');
  expect(screen.getByRole('link', { name: 'Browse' })).toHaveAttribute('href', '/add-ons');
});

test('while add-ons are closed there is no such page, no way to it, and nothing is asked of the server', async () => {
  apiFetch.mockClear();
  show(null);
  await waitFor(() => expect(screen.getByText('The front page')).toBeInTheDocument());
  expect(screen.queryByRole('link', { name: 'Build your own' })).toBeNull();
  expect(apiFetch).not.toHaveBeenCalled();
});
