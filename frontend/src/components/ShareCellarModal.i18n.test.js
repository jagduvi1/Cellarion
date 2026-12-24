import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import en from '../locales/en/translation.json';

// Every visible string goes through t(): the mock returns the key (plus any
// variables), so English left in the markup would show up as itself.
vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars ? `${key}:${JSON.stringify(vars)}` : key;
  };
  return { useTranslation: () => ({ t }) };
});

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch }),
}));

const ShareCellarModal = (await import('./ShareCellarModal')).default;

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });

const MEMBERS = [{ user: { _id: 'u2', username: 'kari' }, role: 'viewer' }];

describe('ShareCellarModal in the person\'s language', () => {
  beforeEach(() => apiFetch.mockReset());

  it('labels the dialog, the roles and the member list with keys', async () => {
    apiFetch.mockResolvedValueOnce(json(200, { members: MEMBERS }));
    render(<ShareCellarModal cellarId="c1" cellarName="Home" onClose={() => {}} />);

    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('shareCellar.title:{"name":"Home"}');
    expect(screen.getByLabelText('common.close')).toBeTruthy();
    expect(screen.getByText('shareCellar.addByEmail')).toBeTruthy();
    const hint = screen.getByText(/shareCellar\.viewerHint/).textContent;
    expect(hint).toContain('roles.viewer — shareCellar.viewerHint');
    expect(hint).toContain('roles.editor — shareCellar.editorHint');

    await screen.findByText('shareCellar.sharedWith');
    expect(screen.getByLabelText('shareCellar.removeLabel:{"name":"kari"}').textContent.trim()).toBe('shareCellar.remove');
    expect(screen.getByLabelText('shareCellar.transferLabel:{"name":"kari"}')).toBeTruthy();
    expect(screen.queryByText(/^(Viewer|Editor|Remove|Shared with)$/)).toBeNull();
  });

  it('says, before a cellar is given away, that published wine lists stay online', async () => {
    apiFetch.mockResolvedValueOnce(json(200, { members: MEMBERS }));
    render(<ShareCellarModal cellarId="c1" cellarName="Home" onClose={() => {}} />);
    fireEvent.click(await screen.findByLabelText('shareCellar.transferLabel:{"name":"kari"}'));

    const warning = screen.getByText(/shareCellar\.transferWarning/);
    const wineLists = screen.getByText('shareCellar.transferWineLists');
    const confirm = screen.getByRole('button', { name: 'shareCellar.transferConfirm' });
    expect(warning.compareDocumentPosition(wineLists)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(wineLists.compareDocumentPosition(confirm)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(en.shareCellar.transferWineLists).toBe('Wine lists you published for it stay online: unpublish them first if you do not want that. Afterwards only the new owner can take them down in the app.');
  });

  it('says the cellar is not shared yet with a key', async () => {
    apiFetch.mockResolvedValueOnce(json(200, { members: [] }));
    render(<ShareCellarModal cellarId="c1" cellarName="Home" onClose={() => {}} />);
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    expect(screen.getByText('shareCellar.empty')).toBeTruthy();
  });

  it('confirms an invitation in the person\'s language, not the server\'s English', async () => {
    apiFetch
      .mockResolvedValueOnce(json(200, { members: [] }))
      .mockResolvedValueOnce(json(202, { invited: true, message: 'Invitation sent to new@example.com.' }));
    render(<ShareCellarModal cellarId="c1" cellarName="Home" onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('friend@example.com'), { target: { value: ' new@example.com ' } });
    fireEvent.submit(screen.getByPlaceholderText('friend@example.com').closest('form'));
    expect(await screen.findByText('shareCellar.invited:{"email":"new@example.com"}')).toBeTruthy();
  });

  it('falls back to its own sentence when the server gives no reason', async () => {
    apiFetch
      .mockResolvedValueOnce(json(200, { members: [] }))
      .mockResolvedValueOnce(json(400, {}));
    render(<ShareCellarModal cellarId="c1" cellarName="Home" onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('friend@example.com'), { target: { value: 'a@b.no' } });
    fireEvent.submit(screen.getByPlaceholderText('friend@example.com').closest('form'));
    expect(await screen.findByText('shareCellar.addFailed')).toBeTruthy();
  });

  it('words a failed request as a connection problem', async () => {
    apiFetch
      .mockResolvedValueOnce(json(200, { members: [] }))
      .mockRejectedValueOnce(new Error('Failed to fetch'));
    render(<ShareCellarModal cellarId="c1" cellarName="Home" onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('friend@example.com'), { target: { value: 'a@b.no' } });
    fireEvent.submit(screen.getByPlaceholderText('friend@example.com').closest('form'));
    expect(await screen.findByText('errors.network')).toBeTruthy();
  });
});
