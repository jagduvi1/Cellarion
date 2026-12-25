/**
 * "Show the notes on the bottles under each wine" on the Layout tab of the wine list editor:
 * the choice and the line that says who reads the notes, what is saved, and
 * that the preview shows the notes at once. The wines are those of the fixture
 * both renderers are held to; some of them have a note.
 */
import { render, screen, fireEvent, act } from '@testing-library/react';
import '../i18n';
import fixture from '../../../backend/src/services/wineListSections.fixture.json';

vi.mock('../api/wineLists', () => ({
  getWineList: vi.fn(),
  getCellarWines: vi.fn(),
  getWineListOwnFields: vi.fn(async () => ({ ok: true, json: async () => ({ keys: [] }) })),
  updateWineList: vi.fn(async () => ({ ok: true, json: async () => ({}) })),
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

const res = (body) => ({ ok: true, status: 200, json: async () => body });
const LABEL = 'Show the notes on the bottles under each wine';
const HINT = "Everyone who opens the list then reads the notes on the cellar's bottles, whoever wrote them, also notes written later. On a published list they show at once.";
const withNote = fixture.lines.filter((l) => l.note);
const inCellar = fixture.lines.filter((l) => l.stock > 0);

async function open({ layout = {}, wines = inCellar, resolvedWines = [] } = {}) {
  api.getWineList.mockResolvedValue(res({
    _id: 'l1', __v: 0, userRole: 'owner', name: 'Spring menu', structureMode: 'auto', language: 'en',
    autoGrouping: { groupBy: 'type', levels: ['type'], withinGroup: 'name' },
    autoGroupEntries: fixture.lines.map((l, i) => ({ wine: l.wine._id, vintage: l.vintage, bottleSize: l.bottleSize, listPrice: 40, sortOrder: i })),
    sections: [], branding: {}, layout, resolvedWines,
  }));
  api.getCellarWines.mockResolvedValue(res(wines));
  const view = render(<WineListEditor />);
  await screen.findByRole('button', { name: 'Layout' });
  return view;
}
const tab = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const choice = () => screen.getByRole('checkbox', { name: LABEL });
const saved = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  return api.updateWineList.mock.calls.at(-1)[2];
};

beforeEach(() => { vi.clearAllMocks(); });

test('is off in a list without the choice, with the line that says who reads the notes in sight and tied to it', async () => {
  await open();
  await tab('Layout');
  expect(choice()).not.toBeChecked();
  expect(screen.getByText(HINT)).toBeVisible();
  expect(choice()).toHaveAccessibleDescription(HINT);
  // Beside the other choice of what stands under a wine.
  const labels = screen.getAllByRole('checkbox').map((box) => box.closest('label').textContent);
  expect(labels[labels.indexOf(LABEL) - 1]).toBe('Show how many bottles there are of each wine');
});

test('ticked, the preview shows the notes at once and the list is saved with it; unticked they are gone', async () => {
  await open({ layout: { showStock: true } });
  await tab('Preview');
  for (const { note } of withNote) expect(screen.queryByText(note)).not.toBeInTheDocument();

  await tab('Layout');
  fireEvent.click(choice());
  expect(screen.getByText(HINT)).toBeVisible();
  await tab('Preview');
  expect(api.updateWineList).not.toHaveBeenCalled();
  expect(withNote.length).toBeGreaterThan(1);
  for (const { note, wine } of withNote) {
    const text = screen.getByText(note);
    expect(text).toHaveClass('wlm-wine-details');
    expect(text.closest('li')).toHaveTextContent(wine.name);
    expect(text.closest('li').lastElementChild).toBe(text);
  }
  expect((await saved()).layout).toEqual({ showStock: true, showNotes: true });

  await tab('Layout');
  expect(choice()).toBeChecked();
  fireEvent.click(choice());
  await tab('Preview');
  for (const { note } of withNote) expect(screen.queryByText(note)).not.toBeInTheDocument();
  expect((await saved()).layout).toEqual({ showStock: true, showNotes: false });
});

test('is offered when no wine has a note, too', async () => {
  await open({ wines: inCellar.map(({ note: _note, ...line }) => line) });
  await tab('Layout');
  expect(choice()).toBeInTheDocument();
  expect(screen.getByText(HINT)).toBeVisible();
});

test('a wine that is only in the list’s own rows keeps its note', async () => {
  const [line] = withNote;
  await open({
    layout: { showNotes: true },
    wines: inCellar.filter((l) => l !== line),
    resolvedWines: [{ ...line, key: `${line.wine._id}|${line.vintage}|${line.bottleSize}` }],
  });
  await tab('Preview');
  expect(screen.getByText(line.note)).toBeInTheDocument();
});

test('opening and leaving a list saves nothing', async () => {
  const view = await open({ layout: { showNotes: true } });
  await tab('Layout');
  expect(choice()).toBeChecked();
  view.unmount();
  expect(api.updateWineList).not.toHaveBeenCalled();
});
