/**
 * The wine list editor in a cellar that several people share: who gets it, what
 * a member sees when somebody else changed the list or their access was taken
 * away, and the own fields of two members that have the same name.
 */
import { render, screen, within, fireEvent, act } from '@testing-library/react';
import '../i18n';

vi.mock('../api/wineLists', () => ({
  getWineList: vi.fn(),
  getCellarWines: vi.fn(),
  getWineListOwnFields: vi.fn(),
  updateWineList: vi.fn(),
  publishWineList: vi.fn(),
  unpublishWineList: vi.fn(),
  uploadWineListLogo: vi.fn(),
  getWineListStats: vi.fn(),
  previewWineListPdf: vi.fn(),
}));
const { authState } = vi.hoisted(() => ({ authState: { apiFetch: vi.fn(), user: { _id: 'me' } } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'c1', listId: 'l1' }),
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}));

const api = await import('../api/wineLists');
const WineListEditor = (await import('./WineListEditor')).default;

const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
const refusal = (status, code) => res({ error: `English for ${code}`, code }, status);
const BIN_MINE = 'a0000000000000000000000a';
const BIN_EDDA = 'a0000000000000000000000b';
const WINES = [
  {
    wine: { _id: 'w1', name: 'Alder Red', producer: 'Alder', type: 'red', grapes: [] }, vintage: '2018', bottleSize: '750ml', stock: 2, avgPrice: 40,
    fieldValues: { [BIN_MINE]: [{ value: 'North', count: 2 }], [BIN_EDDA]: [{ value: 'Low', count: 2 }] },
  },
];
const LIST = {
  _id: 'l1', __v: 7, userRole: 'editor', name: 'Spring menu', structureMode: 'auto', language: 'en',
  autoGrouping: { groupBy: 'type', levels: ['type'], withinGroup: 'name', headingOrder: [] },
  autoGroupEntries: [{ wine: 'w1', vintage: '2018', bottleSize: '750ml', listPrice: 60, sortOrder: 0 }],
  sections: [], branding: { logoUrl: 'wine-list-logos/old.png' }, layout: { wineFields: [] }, isPublished: false,
};

const CHANGED = 'This list was changed somewhere else after you opened it, so your latest changes are not saved. They stay here only until you load the newer list or leave this page.';
const NOT_FOUND = 'This wine list is not here any more, or you no longer have access to it.';
const READ_ONLY = "You can look at this cellar's wine lists, but only its owner and editors can change them.";

const show = (list = LIST) => {
  api.getWineList.mockResolvedValue(res({ ...list, resolvedWines: [] }));
  return render(<WineListEditor />);
};
const title = () => screen.getByDisplayValue(/menu/);
const type = (value) => fireEvent.change(title(), { target: { value } });
const press = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const save = () => press('Save');
const saves = () => api.updateWineList.mock.calls.map(([, id, data]) => [id, data.name, data.expectVersion]);
/** Long enough for an autosave. */
const later = () => act(async () => { await vi.advanceTimersByTimeAsync(20_000); });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.clearAllMocks();
  vi.stubGlobal('alert', vi.fn());
  let version = LIST.__v;
  api.updateWineList.mockReset().mockImplementation(async () => { version += 1; return res({ __v: version }); });
  api.getCellarWines.mockResolvedValue(res(WINES));
  api.getWineListOwnFields.mockResolvedValue(res({ keys: [] }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('who gets the editor', () => {
  test.each(['owner', 'editor'])('the %s changes the list, and saves on the version that was read', async (userRole) => {
    show({ ...LIST, userRole });
    await screen.findByDisplayValue('Spring menu');
    type('Summer menu');
    await later();
    type('Autumn menu');
    await later();
    expect(saves()).toEqual([['l1', 'Summer menu', 7], ['l1', 'Autumn menu', 8]]);
    expect(screen.getByText('Saved')).toBeInTheDocument();
  });

  test('a viewer reads that it needs editing rights, and gets the way back to the lists', async () => {
    const view = show({ ...LIST, userRole: 'viewer' });
    expect(await screen.findByText(READ_ONLY)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Wine Lists/ })).toHaveAttribute('href', '/cellars/c1/wine-lists');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    view.unmount();
    await later();
    expect(api.updateWineList).not.toHaveBeenCalled();
  });

  test('somebody without access reads that the list is not there for them', async () => {
    api.getWineList.mockResolvedValue(refusal(404, 'wine_list_not_found'));
    render(<WineListEditor />);
    expect(await screen.findByRole('alert')).toHaveTextContent(NOT_FOUND);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('somebody else changed the list', () => {
  const NEWER = { ...LIST, __v: 9, name: 'Winter menu', autoGroupEntries: [{ ...LIST.autoGroupEntries[0], listPrice: 75 }] };
  const meetNewer = async () => {
    show();
    await screen.findByDisplayValue('Spring menu');
    api.updateWineList.mockResolvedValue(refusal(409, 'wine_list_changed'));
    type('Summer menu');
    await later();
  };

  test('the member is told, keeps what they typed, and nothing is sent again', async () => {
    await meetNewer();
    expect(screen.getByRole('alert')).toHaveTextContent(CHANGED);
    expect(title()).toHaveValue('Summer menu');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(api.getWineList).toHaveBeenCalledTimes(1);

    type('Summer menu 2027');
    await later();
    expect(title()).toHaveValue('Summer menu 2027');
    expect(saves()).toEqual([['l1', 'Summer menu', 7]]);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  test('loading the newer list is their choice; from then on saving goes by its version', async () => {
    await meetNewer();
    api.getWineList.mockResolvedValue(res({ ...NEWER, resolvedWines: [] }));
    await press('Load the newer list');
    expect(title()).toHaveValue('Winter menu');
    expect(screen.getByPlaceholderText('Bottle price')).toHaveValue(75);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Saved')).toBeInTheDocument();
    // Its button is gone: who works by keyboard goes on from the start of the list.
    expect(screen.getByRole('button', { name: /^Wines/ })).toHaveFocus();

    api.updateWineList.mockResolvedValue(res({ __v: 10 }));
    type('Winter menu, late');
    await later();
    expect(saves().slice(1)).toEqual([['l1', 'Winter menu, late', 9]]);
  });

  test('when the newer list cannot be read, what was typed is still there and it can be tried again', async () => {
    await meetNewer();
    api.getWineList.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await press('Load the newer list');
    expect(screen.getByRole('alert')).toHaveTextContent('Cellarion could not be reached. Check your connection and try again.');
    expect(title()).toHaveValue('Summer menu');

    api.getWineList.mockResolvedValue(res({ ...NEWER, resolvedWines: [] }));
    await press('Load the newer list');
    expect(title()).toHaveValue('Winter menu');
  });

  test('a member who may only look since then reads that, once they load it', async () => {
    await meetNewer();
    api.getWineList.mockResolvedValue(res({ ...NEWER, userRole: 'viewer', resolvedWines: [] }));
    await press('Load the newer list');
    expect(screen.getByText(READ_ONLY)).toBeInTheDocument();
  });

  test('leaving before the answer arrives still says that the last changes were not saved', async () => {
    const view = show();
    await screen.findByDisplayValue('Spring menu');
    api.updateWineList.mockResolvedValue(refusal(409, 'wine_list_changed'));
    type('Summer menu');
    await act(async () => { view.unmount(); });
    expect(alert).toHaveBeenCalledWith('Your last changes to "Summer menu" were not saved. '
      + 'This wine list was changed somewhere else in the meantime. Open it again, then make your change once more.');
  });
});

describe('another member’s private draft', () => {
  const DRAFT = { wine: { _id: 'w9', name: 'Edda is still writing', type: 'red', grapes: [] }, key: 'w9|2020|750ml', vintage: '2020', bottleSize: '750ml', stock: 1, avgPrice: null };
  const DRAFT_ENTRY = { wine: 'w9', vintage: '2020', bottleSize: '750ml', sortOrder: 1 };
  const NAMED = '"Edda is still writing" is still a private draft of another member, so only they can put it on a wine list. Take it off this list, and the rest is saved.';
  /** The list has the draft on it; the server takes no save that puts it back. */
  const open = async () => {
    api.getWineList.mockResolvedValue(res({ ...LIST, autoGroupEntries: [...LIST.autoGroupEntries, DRAFT_ENTRY], resolvedWines: [DRAFT] }));
    let stored = ['w1', 'w9'];
    api.updateWineList.mockImplementation(async (_fetch, _id, { autoGroupEntries }) => {
      const wines = autoGroupEntries.map((e) => e.wine);
      if (wines.includes('w9') && !stored.includes('w9')) return res({ error: 'x', code: 'wine_list_private_wine', wineIds: ['w9'] }, 400);
      stored = wines;
      return res({ __v: 8 });
    });
    const view = render(<WineListEditor />);
    await screen.findByDisplayValue('Spring menu');
    return { ...view, stored: () => stored };
  };

  test('taken off and put back is named as what keeps the list from being saved; without it the rest is saved', async () => {
    const { stored } = await open();
    await press('Deselect all');
    await later();
    await press('Select all');
    await later();
    expect(screen.getByRole('alert')).toHaveTextContent(`Not saved: ${NAMED}`);
    expect(stored()).toEqual([]);

    await act(async () => { fireEvent.click(screen.getByRole('checkbox', { name: /Edda is still writing/ })); });
    await later();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(stored()).toEqual(['w1']);
  });

  test('is named on leaving too, when the last changes are lost over it', async () => {
    const { unmount } = await open();
    await press('Deselect all');
    await later();
    await press('Select all');
    await later();
    await act(async () => { unmount(); });
    expect(alert).toHaveBeenCalledWith(`Your last changes to "Spring menu" were not saved. ${NAMED}`);
  });
});

test('a list opened again right after leaving it is read once the last save is through', async () => {
  const first = show();
  await screen.findByDisplayValue('Spring menu');
  let answerSave;
  api.updateWineList.mockImplementationOnce(() => new Promise((resolve) => { answerSave = () => resolve(res({ __v: 8 })); }));
  type('Summer menu');
  await act(async () => { first.unmount(); });

  render(<WineListEditor />);
  await later();
  expect(api.getWineList).toHaveBeenCalledTimes(1);
  api.getWineList.mockResolvedValue(res({ ...LIST, __v: 8, name: 'Summer menu', resolvedWines: [] }));
  await act(async () => { answerSave(); });
  expect(await screen.findByDisplayValue('Summer menu')).toBeInTheDocument();
  expect(api.getWineList).toHaveBeenCalledTimes(2);
});

describe('access taken away while the list is open', () => {
  test.each([
    [404, 'wine_list_not_found', NOT_FOUND],
    [403, 'wine_list_read_only', READ_ONLY],
  ])('a save answered %i %s is said once and not tried again', async (status, code, words) => {
    show();
    await screen.findByDisplayValue('Spring menu');
    api.updateWineList.mockResolvedValue(refusal(status, code));
    type('Summer menu');
    await later();
    expect(screen.getByRole('alert')).toHaveTextContent(`Not saved: ${words}`);
    expect(screen.queryByRole('button', { name: 'Load the newer list' })).not.toBeInTheDocument();
    type('Autumn menu');
    await later();
    expect(title()).toHaveValue('Autumn menu');
    expect(api.updateWineList).toHaveBeenCalledTimes(1);
  });

  test('taking the list offline says why it did not work', async () => {
    show({ ...LIST, isPublished: true, shareToken: 'tok' });
    await screen.findByDisplayValue('Spring menu');
    api.unpublishWineList.mockResolvedValue(refusal(403, 'wine_list_read_only'));
    await press('Share');
    await press('Unpublish');
    expect(alert).toHaveBeenCalledWith(READ_ONLY);
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeInTheDocument();
  });
});

test('publishing and a new logo are saved by themselves, and the next save is still made on the version it had', async () => {
  const { container } = show();
  await screen.findByDisplayValue('Spring menu');
  api.publishWineList.mockResolvedValue(res({ shareToken: 'tok', isPublished: true }));
  await press('Share');
  await press('Publish Wine List');
  expect(screen.getByRole('button', { name: 'Unpublish' })).toBeInTheDocument();

  api.uploadWineListLogo.mockResolvedValue(res({ logoUrl: 'wine-list-logos/new.png' }));
  await press('Branding');
  await act(async () => {
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'logo.png', { type: 'image/png' })] } });
  });
  expect(screen.getByAltText('Logo')).toHaveAttribute('src', expect.stringContaining('wine-list-logos/new.png'));
  await later();
  expect(saves()).toEqual([]);

  type('Summer menu');
  await save();
  expect(saves()).toEqual([['l1', 'Summer menu', 7]]);
  expect(api.updateWineList.mock.calls[0][2].branding).not.toHaveProperty('logoUrl');
});

test('two members’ fields of one name are told apart by whose they are, in every place that names them', async () => {
  api.getWineListOwnFields.mockResolvedValue(res({
    keys: [
      { _id: BIN_MINE, name: 'Bin', type: 'text', unit: null, enumOptions: null, member: 'Edwin' },
      { _id: BIN_EDDA, name: 'Bin', type: 'text', unit: null, enumOptions: null, member: 'Edda' },
    ],
  }));
  show();
  const groupBy = await screen.findByLabelText('Group by');
  expect(api.getWineListOwnFields).toHaveBeenCalledWith(authState.apiFetch, 'l1');
  const own = within(groupBy).getByRole('group', { name: 'Own fields' });
  expect([...own.children].map((o) => o.textContent)).toEqual(['Bin (Edwin)', 'Bin (Edda)']);

  fireEvent.change(groupBy, { target: { value: `personal.${BIN_EDDA}` } });
  const order = screen.getByRole('group', { name: 'Order of the headings: Bin (Edda)' });
  expect(within(order).getByText('Low')).toBeInTheDocument();
  expect(within(order).getByRole('button', { name: 'A–Z: undo the order made here for Bin (Edda)' })).toBeInTheDocument();

  await press('Layout');
  expect([...screen.getByRole('combobox', { name: 'Field 1' }).options].map((o) => o.textContent)).toEqual(['— none —', 'Bin (Edwin)', 'Bin (Edda)']);
  await save();
  expect(api.updateWineList.mock.calls[0][2].autoGrouping.levels).toEqual([`personal.${BIN_EDDA}`]);
});
