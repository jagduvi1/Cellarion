import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import ConnectAiAuthorize from './ConnectAiAuthorize';

// t returns the inline English fallback (repo convention).
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key, fallback) => (typeof fallback === 'string' ? fallback : key) }),
}));

let searchParams;
vi.mock('react-router-dom', () => ({ useSearchParams: () => [searchParams] }));

let authState;
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));

const approveMock = vi.fn();
const clientMock = vi.fn();
vi.mock('../api/mcp', () => ({ approveOAuthConnection: (...args) => approveMock(...args), getAiClient: (...args) => clientMock(...args) }));

const VALID = {
  client_id: 'mcpc_abc',
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  scope: 'read write',
  state: 'xyz',
  resource: 'https://cellarion.app/api/mcp',
};
/** The page once the server has said who is asking. */
const show = async () => { render(<ConnectAiAuthorize />); await screen.findByRole('button', { name: 'Approve' }); };

beforeEach(() => {
  searchParams = new URLSearchParams(VALID);
  authState = { user: { isDemo: false }, loading: false, apiFetch: vi.fn(), login: vi.fn() };
  approveMock.mockReset();
  clientMock.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ name: 'Claude' }) });
  Object.defineProperty(window, 'location', { configurable: true, value: { href: '' } });
});

test('an incomplete request shows an error and no consent', () => {
  searchParams = new URLSearchParams({ client_id: 'mcpc_abc' }); // missing redirect_uri + PKCE
  render(<ConnectAiAuthorize />);
  expect(screen.getByText(/invalid or incomplete/i)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
});

test('logged out → inline login form (OAuth params are NOT lost to a redirect)', () => {
  authState.user = null;
  render(<ConnectAiAuthorize />);
  expect(screen.getByRole('button', { name: 'Log in' })).toBeInTheDocument();
  expect(screen.getByPlaceholderText('Username or email')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
});

test('a demo user is told to make a real account', () => {
  authState.user = { isDemo: true };
  render(<ConnectAiAuthorize />);
  expect(screen.getByText(/not available in the demo/i)).toBeInTheDocument();
});

test('the consent screen is out of beta and still says everything is reversible', async () => {
  await show();
  expect(screen.getByRole('heading', { name: 'Connect your AI assistant' })).toBeInTheDocument();
  expect(screen.queryByText(/\bbeta\b/i)).toBeNull();
  expect(screen.getByText(/reversible, and you can revoke access/i)).toBeInTheDocument();
});

test('logged in → shows the client name, requested scopes, and the return host', async () => {
  await show();
  expect(screen.getByRole('heading', { name: /Connect your AI assistant/ })).toBeInTheDocument();
  expect(screen.getByText('Claude')).toBeInTheDocument();
  // read + write requested → both described (across the level options);
  // consume NOT requested → neither its description nor its level appears.
  expect(screen.getAllByText(/View your cellars/i).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/add and edit bottles/i).length).toBeGreaterThan(0);
  expect(screen.queryByText(/Mark bottles as opened/i)).not.toBeInTheDocument();
  expect(screen.getByText('claude.ai')).toBeInTheDocument(); // return host, transparency
});

describe('who is asking is what the server says, never what the address says', () => {
  const lead = () => screen.getByText(/wants to connect to your Cellarion cellar/).textContent;

  test('a name in the address is not shown', async () => {
    searchParams = new URLSearchParams({ ...VALID, client_name: 'Somebody Trusted' });
    clientMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ name: 'Rack Robot' }) });
    await show();
    expect(clientMock.mock.calls).toEqual([[authState.apiFetch, 'mcpc_abc']]);
    expect(lead()).toMatch(/^Rack Robot /);
    expect(document.body).not.toHaveTextContent('Somebody Trusted');
  });

  test.each([
    ['has no name for it', () => Promise.resolve({ ok: true, status: 200, json: async () => ({ name: null }) })],
    ['fails', () => Promise.resolve({ ok: false, status: 500, json: async () => ({ error: 'boom' }) })],
    ['cannot be reached', () => Promise.reject(new Error('offline'))],
  ])('without a name when the server %s, and the member can still go on', async (_, answer) => {
    searchParams = new URLSearchParams({ ...VALID, client_name: 'Somebody Trusted' });
    clientMock.mockImplementation(answer);
    await show();
    expect(lead()).toMatch(/^An AI assistant /);
  });

  test('nothing can be approved before it has answered, and not at all for a program it does not know', async () => {
    let answer;
    clientMock.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<ConnectAiAuthorize />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    answer({ ok: false, status: 404, json: async () => ({ error: 'unknown client' }) });
    expect(await screen.findByText(/invalid or incomplete/i)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  test('it is asked once the member is signed in', async () => {
    authState.user = null;
    const view = render(<ConnectAiAuthorize />);
    expect(clientMock).not.toHaveBeenCalled();
    authState = { ...authState, user: { isDemo: false } };
    view.rerender(<ConnectAiAuthorize />);
    expect(await screen.findByText('Claude')).toBeInTheDocument();
  });
});

test('approving posts the consent and navigates to the returned redirect', async () => {
  approveMock.mockResolvedValue({ ok: true, json: async () => ({ redirect: 'https://claude.ai/api/mcp/auth_callback?code=abc&state=xyz' }) });
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

  await waitFor(() => expect(window.location.href).toBe('https://claude.ai/api/mcp/auth_callback?code=abc&state=xyz'));
  // The consent decision carried the OAuth request params + approved:true.
  const body = approveMock.mock.calls[0][1];
  expect(body).toMatchObject({
    client_id: 'mcpc_abc',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: VALID.code_challenge,
    scope: 'read write',
    state: 'xyz',
    approved: true,
  });
});

test('denying sends approved:false and still follows the returned redirect', async () => {
  approveMock.mockResolvedValue({ ok: true, json: async () => ({ redirect: 'https://claude.ai/api/mcp/auth_callback?error=access_denied&state=xyz' }) });
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

  await waitFor(() => expect(window.location.href).toContain('error=access_denied'));
  expect(approveMock.mock.calls[0][1].approved).toBe(false);
});

test('a backend failure shows an error and does not navigate', async () => {
  approveMock.mockResolvedValue({ ok: false, json: async () => ({ error: 'boom' }) });
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

  await waitFor(() => expect(screen.getByText('boom')).toBeInTheDocument());
  expect(window.location.href).toBe('');
});

// ── The scope picker (read/consume/write choice at consent) ─────────────────
test('defaults to full offered access and posts the full scope set', async () => {
  approveMock.mockResolvedValue({ ok: true, json: async () => ({ redirect: 'https://claude.ai/cb' }) });
  await show();
  // scope 'read write' → two levels, full pre-selected.
  const radios = screen.getAllByRole('radio');
  expect(radios).toHaveLength(2);
  expect(radios[1]).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(approveMock).toHaveBeenCalled());
  expect(approveMock.mock.calls[0][1].scopes).toEqual(['read', 'write']);
});

test('choosing "Read only" narrows the grant to just read', async () => {
  approveMock.mockResolvedValue({ ok: true, json: async () => ({ redirect: 'https://claude.ai/cb' }) });
  await show();
  fireEvent.click(screen.getByLabelText(/Read only/i));
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
  await waitFor(() => expect(approveMock).toHaveBeenCalled());
  expect(approveMock.mock.calls[0][1].scopes).toEqual(['read']);
});

test('a full read+consume+write request renders three levels', async () => {
  searchParams = new URLSearchParams({ ...VALID, scope: 'read consume write' });
  await show();
  expect(screen.getAllByRole('radio')).toHaveLength(3);
  expect(screen.getByLabelText(/Full access/i)).toBeChecked();
});

test('denying does not send a scopes field at all', async () => {
  approveMock.mockResolvedValue({ ok: true, json: async () => ({ redirect: 'https://claude.ai/cb?error=access_denied' }) });
  await show();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(approveMock).toHaveBeenCalled());
  expect(approveMock.mock.calls[0][1]).not.toHaveProperty('scopes');
});
