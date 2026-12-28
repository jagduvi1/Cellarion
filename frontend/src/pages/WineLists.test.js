/**
 * The Wine lists page of a cellar, for each of the people it is shared with: the
 * owner and an editor make, change and delete its lists, a viewer looks at them.
 */
import { render, screen, within, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import '../i18n';

vi.mock('../api/wineLists', () => ({
  getWineLists: vi.fn(),
  createWineList: vi.fn(),
  deleteWineList: vi.fn(),
  duplicateWineList: vi.fn(),
  previewWineListPdf: vi.fn(),
}));
vi.mock('../api/cellars', () => ({ listCellars: vi.fn() }));
const { authState } = vi.hoisted(() => ({ authState: { apiFetch: vi.fn(), user: { _id: 'me', preferences: { currency: 'SEK' } } } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));

const api = await import('../api/wineLists');
const { listCellars } = await import('../api/cellars');
const WineLists = (await import('./WineLists')).default;

const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, blob: async () => body });
const LISTS = [
  { _id: 'l1', name: 'Spring menu', structureMode: 'auto', isPublished: true, shareToken: 'tok1', updatedAt: '2027-03-01T10:00:00Z' },
  { _id: 'l2', name: 'By the glass', structureMode: 'custom', isPublished: false, shareToken: 'tok2', updatedAt: '2027-02-01T10:00:00Z' },
];

const show = async (userRole, lists = LISTS) => {
  api.getWineLists.mockResolvedValue(res(lists));
  listCellars.mockResolvedValue(res({ cellars: [{ _id: 'c0', userRole: 'owner' }, { _id: 'c1', userRole }, { _id: 'c2', userRole: 'viewer' }] }));
  render(
    <MemoryRouter initialEntries={['/cellars/c1/wine-lists']}>
      <Routes>
        <Route path="/cellars/:id/wine-lists" element={<WineLists />} />
        <Route path="/cellars/:id/wine-lists/:listId/edit" element={<p>the editor</p>} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Wine Lists' });
};
const card = (name) => within(screen.getByRole('heading', { name }).closest('.wine-list-card'));
const controls = (c) => [...c.queryAllByRole('link'), ...c.queryAllByRole('button')].map((el) => el.textContent);
const press = (c, name) => act(async () => { fireEvent.click(c.getByRole('button', { name })); });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('alert', vi.fn());
  vi.stubGlobal('open', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

test.each(['owner', 'editor'])('the %s makes, edits, duplicates and deletes the cellar’s lists', async (role) => {
  await show(role);
  expect(api.getWineLists).toHaveBeenCalledWith(authState.apiFetch, 'c1');
  expect(screen.getByRole('button', { name: '+ New Wine List' })).toBeInTheDocument();
  for (const { name } of LISTS) expect(controls(card(name))).toEqual(['Edit', 'Duplicate', 'Delete']);
  expect(card('Spring menu').getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/cellars/c1/wine-lists/l1/edit');

  api.duplicateWineList.mockResolvedValue(res({ _id: 'l3' }, 201));
  await press(card('Spring menu'), 'Duplicate');
  expect(screen.getByText('the editor')).toBeInTheDocument();
});

test.each([
  ['SEK', { currency: 'SEK', currencySymbol: 'kr' }],
  [undefined, {}], // the server's own: dollars
])('a new list by a member whose currency is %s starts with it and its symbol', async (currency, money) => {
  authState.user.preferences.currency = currency;
  api.createWineList.mockResolvedValue(res({ _id: 'l9' }, 201));
  await show('owner', []);
  await press(screen, '+ New Wine List');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Terrace' } });
  await act(async () => { fireEvent.submit(screen.getByRole('textbox').closest('form')); });
  expect(api.createWineList.mock.calls).toEqual([[authState.apiFetch, { cellar: 'c1', name: 'Terrace', ...money }]]);
  expect(screen.getByText('the editor')).toBeInTheDocument();
  authState.user.preferences.currency = 'SEK';
});

describe('a viewer', () => {
  test('sees each list with its state and a way to look at it, and nothing that changes one', async () => {
    await show('viewer');
    expect(screen.queryByRole('button', { name: /New Wine List/ })).not.toBeInTheDocument();
    expect(card('Spring menu').getByText('Published')).toBeInTheDocument();
    expect(card('By the glass').getByText('Draft')).toBeInTheDocument();
    expect(controls(card('Spring menu'))).toEqual(['Public menu link', 'Preview PDF']);
    expect(card('Spring menu').getByRole('link', { name: 'Public menu link' })).toHaveAttribute('href', '/menu/tok1');
    // An old link of a list that is offline leads nowhere.
    expect(controls(card('By the glass'))).toEqual(['Preview PDF']);
  });

  describe('the printable menu', () => {
    const pdf = new Blob(['%PDF']);
    const newTab = () => ({ document: { body: {} }, location: { replace: vi.fn() }, close: vi.fn() });
    beforeEach(() => vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:pdf') })));

    test('opens in a tab made in the tap itself, before the menu is there', async () => {
      const tab = newTab();
      open.mockReturnValue(tab);
      await show('viewer');
      let made;
      api.previewWineListPdf.mockReturnValue(new Promise((resolve) => { made = () => resolve(res(pdf)); }));
      await press(card('By the glass'), 'Preview PDF');
      expect(api.previewWineListPdf).toHaveBeenCalledWith(authState.apiFetch, 'l2');
      expect(open).toHaveBeenCalledWith('', '_blank');
      expect(tab.document.body.textContent).toBe('Loading...');

      await act(async () => { made(); });
      expect(URL.createObjectURL).toHaveBeenCalledWith(pdf);
      expect(tab.location.replace).toHaveBeenCalledWith('blob:pdf');
      expect(open).toHaveBeenCalledTimes(1);
      expect(alert).not.toHaveBeenCalled();
    });

    test.each([
      ['refused', () => Promise.resolve(res({ error: 'x', code: 'wine_list_not_found' }, 404)), 'This wine list is not here any more, or you no longer have access to it.'],
      ['not reached', () => Promise.reject(new TypeError('Failed to fetch')), 'Failed to generate PDF preview'],
    ])('that cannot be made (%s) leaves no empty tab, and they read why', async (_what, answer, words) => {
      const tab = newTab();
      open.mockReturnValue(tab);
      await show('viewer');
      api.previewWineListPdf.mockImplementation(answer);
      await press(card('By the glass'), 'Preview PDF');
      expect(tab.close).toHaveBeenCalled();
      expect(alert).toHaveBeenCalledWith(words);
    });

    test('that the browser gives no tab is said too', async () => {
      open.mockReturnValue(null);
      await show('viewer');
      api.previewWineListPdf.mockResolvedValue(res(pdf));
      await press(card('By the glass'), 'Preview PDF');
      expect(open).toHaveBeenLastCalledWith('blob:pdf', '_blank');
      expect(alert).toHaveBeenCalledWith('Your browser did not let Cellarion open a new tab. Allow pop-ups for this site, then try again.');
    });
  });

  test('is not told to create a list when there is none', async () => {
    await show('viewer', []);
    expect(screen.getByText('No wine lists in this cellar yet.')).toBeInTheDocument();
  });
});

test('the owner of an empty cellar page is', async () => {
  await show('owner', []);
  expect(screen.getByText(/No wine lists yet\. Create one/)).toBeInTheDocument();
});

test('a member whose rights were lowered meanwhile reads why nothing was deleted, and the list stays', async () => {
  await show('editor');
  api.deleteWineList.mockResolvedValue(res({ error: 'x', code: 'wine_list_read_only' }, 403));
  await press(card('Spring menu'), 'Delete');
  await press(within(screen.getByRole('dialog')), 'Delete');
  expect(alert).toHaveBeenCalledWith("You can look at this cellar's wine lists, but only its owner and editors can change them.");
  expect(screen.getByRole('heading', { name: 'Spring menu' })).toBeInTheDocument();
});

test('somebody without access to the cellar reads that it is not shared with them', async () => {
  api.getWineLists.mockResolvedValue(res({ error: 'Cellar not found' }, 404));
  listCellars.mockResolvedValue(res({ cellars: [] }));
  render(
    <MemoryRouter initialEntries={['/cellars/c1/wine-lists']}>
      <Routes><Route path="/cellars/:id/wine-lists" element={<WineLists />} /></Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('This cellar is no longer there, or it is not shared with you.');
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
