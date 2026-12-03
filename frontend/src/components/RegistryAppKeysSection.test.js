import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import RegistryAppKeysSection, { APP_DOCS_PATH } from './RegistryAppKeysSection';

// The Settings card that issues app keys for the Registry API: it shows only
// app keys, sends the kind and the app's website when creating one, shows the
// key once with the API address, and words a refusal through the shared helper.

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key, fallback, vars) => {
      if (typeof fallback !== 'string') return key;
      return fallback.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? String(vars[k]) : ''));
    },
  }),
}));

const apiFetch = vi.fn();
const authState = { apiFetch, user: { hasPassword: true } };
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));

const ok = (body, status = 200) => Promise.resolve({ ok: status < 400, status, headers: { get: () => null }, json: () => Promise.resolve(body) });
const usage = { used: { searches: 4, fetches: 1 }, caps: { searches: 600, fetches: 300 } };
const APP = { id: 'k2', name: 'Tasting app', kind: 'app', appUrl: 'https://tasting.example/', prefix: 'cbr_abcdef12', createdAt: '2026-12-03T00:00:00Z', lastUsedAt: null, usage };
const INSTALL = { id: 'k1', name: 'Home NAS', prefix: 'cbr_12345678', instanceHost: 'cellar.example.org', createdAt: '2026-09-08T00:00:00Z', usage };
const list = (keys, accepted = true) => ({ keys, maxActive: 2, terms: { version: '2026-12', accepted, url: '/terms' } });
const renderCard = () => render(<MemoryRouter><RegistryAppKeysSection /></MemoryRouter>);

beforeEach(() => {
  apiFetch.mockReset();
  Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true });
});
afterEach(() => { delete window.navigator.clipboard; });

describe('RegistryAppKeysSection', () => {
  test('lists the app keys only, with the website, and links the guide and the terms', async () => {
    apiFetch.mockImplementation(() => ok(list([INSTALL, APP])));
    renderCard();
    expect(screen.getByRole('heading', { name: /Build an app on the registry/ })).toBeInTheDocument();
    expect(await screen.findByText('Tasting app')).toBeInTheDocument();
    expect(screen.queryByText('Home NAS')).toBeNull();
    expect(screen.getByText(/tasting\.example/)).toBeInTheDocument();
    expect(screen.getByText(/Today: 4\/600 searches · 1\/300 wines/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Registry API guide/ })).toHaveAttribute('href', APP_DOCS_PATH);
    expect(APP_DOCS_PATH).toBe('/developers/registry');
    expect(screen.getByRole('link', { name: /Registry Data Terms/ })).toHaveAttribute('href', '/terms');
  });

  test('an install key does not count against the app cap', async () => {
    apiFetch.mockImplementation(() => ok(list([INSTALL, { ...INSTALL, id: 'k3' }, APP])));
    renderCard();
    await screen.findByText('Tasting app');
    expect(screen.getByRole('button', { name: /Create app key/ })).not.toBeDisabled();
  });

  test('creating sends the kind and the website, then shows the key once with the API address', async () => {
    const raw = 'cbr_' + 'b'.repeat(64);
    apiFetch.mockImplementation((url, opts = {}) => {
      if (opts.method === 'POST') {
        expect(JSON.parse(opts.body)).toEqual({ name: 'Tasting app', password: 'pw', acceptTerms: true, kind: 'app', appUrl: 'https://tasting.example' });
        return ok({ key: raw, id: 'k2', name: 'Tasting app', kind: 'app', prefix: 'cbr_bbbbbbbb', api: { baseUrl: 'https://cellarion.app/api/registry/v1', docs: 'https://cellarion.app/developers/registry' } }, 201);
      }
      return ok(list([], false));
    });
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: /Create app key/ }));
    fireEvent.change(screen.getByLabelText(/Name of the app/), { target: { value: 'Tasting app' } });
    fireEvent.change(screen.getByLabelText(/website/), { target: { value: ' https://tasting.example ' } });
    fireEvent.change(screen.getByLabelText(/Confirm with your password/), { target: { value: 'pw' } });
    // The terms first: refused here, nothing sent.
    fireEvent.click(screen.getByRole('button', { name: /Create key/ }));
    expect(await screen.findByText(/Accept the Registry Data Terms/)).toBeInTheDocument();
    expect(apiFetch.mock.calls.filter(([, o]) => o && o.method === 'POST')).toHaveLength(0);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: /Create key/ }));
    expect(await screen.findByText(raw)).toBeInTheDocument();
    expect(screen.getByText('https://cellarion.app/api/registry/v1')).toBeInTheDocument();
    // Only Done closes the dialog that shows the key.
    expect(screen.queryByRole('button', { name: /close/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(window.navigator.clipboard.writeText).toHaveBeenCalledWith(raw));
  });

  test('a refusal from the server is shown in its own words', async () => {
    apiFetch.mockImplementation((url, opts = {}) => (opts.method === 'POST'
      ? ok({ error: "Give the app's website as an http or https address (max 300 characters)", code: 'invalid_app_url' }, 400)
      : ok(list([]))));
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: /Create app key/ }));
    fireEvent.change(screen.getByLabelText(/Name of the app/), { target: { value: 'Tasting app' } });
    fireEvent.change(screen.getByLabelText(/website/), { target: { value: 'https://tasting.example' } });
    fireEvent.change(screen.getByLabelText(/Confirm with your password/), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: /Create key/ }));
    expect(await screen.findByText(/http or https address/)).toBeInTheDocument();
  });

  test('revoking asks first, then removes the key', async () => {
    let keys = [APP];
    apiFetch.mockImplementation((url, opts = {}) => {
      if (opts.method === 'DELETE') { keys = []; return ok({ message: 'Bridge key revoked', id: 'k2' }); }
      return ok(list(keys));
    });
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    expect(screen.getByText(/loses registry access at once/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Revoke' }).at(-1));
    await waitFor(() => expect(screen.queryByText('Tasting app')).toBeNull());
    expect(apiFetch).toHaveBeenCalledWith('/api/bridge/keys/k2', { method: 'DELETE' });
  });
});
