/**
 * The Wine lists page for somebody who got the cellar from another member: the
 * lists that member published are still online, and only this page lets the new
 * owner take them down.
 */
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';

vi.mock('../api/wineLists', () => ({
  getWineLists: vi.fn(),
  getFormerOwnerWineLists: vi.fn(),
  createWineList: vi.fn(),
  deleteWineList: vi.fn(),
  duplicateWineList: vi.fn(),
  unpublishWineList: vi.fn(),
}));
const { authState, route } = vi.hoisted(() => ({ authState: { apiFetch: vi.fn(), user: { _id: 'me' } }, route: { id: 'c1' } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: route.id }),
  useNavigate: () => vi.fn(),
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}));
// Real English strings with {{interpolation}}, so the assertions read like the screen does
vi.mock('react-i18next', async () => {
  const en = (await import('../locales/en/translation.json')).default;
  const t = (key, vars = {}) => {
    const raw = key.split('.').reduce((o, k) => (o == null ? o : o[k]), en) ?? key;
    return String(raw).replace(/{{(\w+)}}/g, (m, name) => (name in vars ? vars[name] : m));
  };
  return { useTranslation: () => ({ t }) };
});

const api = await import('../api/wineLists');
const WineLists = (await import('./WineLists')).default;

const res = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
const OWN = { _id: 'l1', name: 'House list', isPublished: true, shareToken: 'mine', updatedAt: '2020-05-01T00:00:00.000Z' };
const SPRING = { _id: 'f1', name: 'Spring menu', shareToken: 'tok-spring', updatedAt: '2020-04-01T00:00:00.000Z' };
const WINTER = { _id: 'f2', name: 'Winter menu', shareToken: 'tok-winter', updatedAt: '2020-01-01T00:00:00.000Z' };
const EMPTY = 'No wine lists yet. Create one to generate a PDF menu for your restaurant.';

const heading = () => screen.queryByRole('heading', { name: 'Published by the former owner' });
const section = () => heading().closest('section');
const row = (name) => within(section()).getByRole('heading', { name }).closest('.wine-list-card');
const show = async () => { await act(async () => { render(<WineLists />); }); };

/** A promise answered by hand, for the order in which answers arrive. */
const later = () => { let answer; const promise = new Promise((resolve) => { answer = resolve; }); return { promise, answer: (value) => act(async () => { answer(value); }) }; };

beforeEach(() => {
  vi.clearAllMocks();
  route.id = 'c1';
  api.getWineLists.mockResolvedValue(res([OWN]));
  api.getFormerOwnerWineLists.mockResolvedValue(res([SPRING, WINTER]));
  api.unpublishWineList.mockResolvedValue(res({ isPublished: false }));
});

describe('the former owner\'s published lists', () => {
  test('are under the owner\'s own, each with its name, the public menu in a new tab and a way to take it down', async () => {
    await show();
    expect(api.getFormerOwnerWineLists).toHaveBeenCalledWith(authState.apiFetch, 'c1');
    expect(screen.getByText('These lists still show the wines in this cellar to everyone who has the link.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'House list' }).compareDocumentPosition(section())).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    const open = within(row('Spring menu')).getByRole('link', { name: 'Open' });
    expect(open).toHaveAttribute('href', '/menu/tok-spring');
    expect(open).toHaveAttribute('target', '_blank');
    expect(open).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(row('Winter menu')).getByRole('button', { name: 'Unpublish' })).toBeInTheDocument();
    // Theirs to look at and take down, not to change.
    expect(within(section()).getAllByRole('link')).toHaveLength(2);
    expect(within(section()).getAllByRole('button')).toHaveLength(2);
  });

  test('are there for an owner without lists of their own', async () => {
    api.getWineLists.mockResolvedValue(res([]));
    await show();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    expect(row('Spring menu')).toBeInTheDocument();
  });

  test('no section when there are none', async () => {
    api.getFormerOwnerWineLists.mockResolvedValue(res([]));
    await show();
    expect(screen.getByRole('heading', { name: 'House list' })).toBeInTheDocument();
    expect(heading()).toBeNull();
  });

  test.each([
    ['a refusal', () => Promise.resolve(res({ error: 'Not authorized' }, 403))],
    ['an answer that is not a list', () => Promise.resolve(res({}))],
    ['an answer that is not JSON', () => Promise.resolve({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } })],
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('a read that fails (%s) leaves the page as it is', async (_what, answer) => {
    api.getFormerOwnerWineLists.mockImplementation(answer);
    await show();
    expect(screen.getByRole('heading', { name: 'House list' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '+ New Wine List' })).toBeInTheDocument();
    expect(heading()).toBeNull();
    expect(document.querySelector('.alert')).toBeNull();
  });

  test('another cellar has its own: the first one\'s are gone at once, and its late answer is not shown', async () => {
    const [first, second, third] = [later(), later(), later()];
    api.getFormerOwnerWineLists.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(third.promise);
    let page;
    await act(async () => { page = render(<WineLists />); });
    const goTo = (id) => act(async () => { route.id = id; page.rerender(<WineLists />); });

    await goTo('c2');
    expect(api.getFormerOwnerWineLists).toHaveBeenLastCalledWith(authState.apiFetch, 'c2');
    await second.answer(res([WINTER]));
    await first.answer(res([SPRING]));
    expect(row('Winter menu')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Spring menu' })).toBeNull();

    // A question about a list of this cellar does not follow to the next one.
    fireEvent.click(within(row('Winter menu')).getByRole('button', { name: 'Unpublish' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await goTo('c3');
    expect(heading()).toBeNull();
    await third.answer(res([SPRING]));
    expect(row('Spring menu')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('taking one offline', () => {
  const ask = async (name) => {
    fireEvent.click(within(row(name)).getByRole('button', { name: 'Unpublish' }));
    return screen.findByRole('dialog', { name: 'Unpublish' });
  };
  const confirm = (dialog) => act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'Unpublish' })); });

  test('asks first, and then the row is gone', async () => {
    await show();
    const dialog = await ask('Spring menu');
    expect(within(dialog).getByText('Take "Spring menu" offline? Its link and any printed QR code stop working. Only the person who made the list can change it, and they cannot publish it again while you own the cellar.')).toBeInTheDocument();
    expect(api.unpublishWineList).not.toHaveBeenCalled();

    await confirm(dialog);
    expect(api.unpublishWineList).toHaveBeenCalledTimes(1);
    expect(api.unpublishWineList).toHaveBeenCalledWith(authState.apiFetch, 'f1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Spring menu' })).toBeNull();
    expect(row('Winter menu')).toBeInTheDocument();
  });

  test('the section goes with its last list', async () => {
    api.getFormerOwnerWineLists.mockResolvedValue(res([SPRING]));
    await show();
    await confirm(await ask('Spring menu'));
    await waitFor(() => expect(heading()).toBeNull());
    expect(screen.getByRole('heading', { name: 'House list' })).toBeInTheDocument();
  });

  test('"Cancel" changes nothing', async () => {
    await show();
    fireEvent.click(within(await ask('Spring menu')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.unpublishWineList).not.toHaveBeenCalled();
    expect(row('Spring menu')).toBeInTheDocument();
  });

  test('a late answer about one list leaves the question about another open', async () => {
    const slow = later();
    api.unpublishWineList.mockReturnValueOnce(slow.promise);
    await show();
    const first = await ask('Spring menu');
    await confirm(first);
    fireEvent.click(within(first).getByRole('button', { name: 'Cancel' }));
    const second = await ask('Winter menu');

    await slow.answer(res({ isPublished: false }));
    expect(screen.queryByRole('heading', { name: 'Spring menu' })).toBeNull();
    expect(second).toBeInTheDocument();
    expect(within(second).getByText(/^Take "Winter menu" offline\?/)).toBeInTheDocument();
  });

  test.each([
    ['the server\'s reason', () => Promise.resolve(res({ error: 'Wine list not found' }, 404)), 'Wine list not found'],
    ['a server that is restarting', () => Promise.resolve({ ok: false, status: 502, headers: { get: () => null }, json: async () => { throw new SyntaxError('Unexpected token <'); } }), 'Cellarion could not answer just now. Try again in a moment.'],
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch')), 'Cellarion could not be reached. Check your connection and try again.'],
  ])('one that fails says why and keeps the row (%s)', async (_what, answer, words) => {
    api.unpublishWineList.mockImplementation(answer);
    await show();
    const dialog = await ask('Spring menu');
    await confirm(dialog);
    expect(within(dialog).getByRole('alert')).toHaveTextContent(words);
    expect(row('Spring menu')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Unpublish' })).toBeEnabled();
  });
});
