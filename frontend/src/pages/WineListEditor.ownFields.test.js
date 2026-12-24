/**
 * The owner's own data fields in the wine list editor: offered as headings and
 * sort under "Your fields", the order of the headings, the block on the Layout
 * tab, what the preview shows of it, and what is saved. The wines and fields
 * are those of the fixture both renderers are held to.
 */
import { render, screen, within, fireEvent, act } from '@testing-library/react';
import '../i18n';
import fixture from '../../../backend/src/services/wineListSections.fixture.json';

vi.mock('../api/wineLists', () => ({
  getWineList: vi.fn(),
  getCellarWines: vi.fn(),
  updateWineList: vi.fn(async () => ({ ok: true, json: async () => ({}) })),
  publishWineList: vi.fn(),
  unpublishWineList: vi.fn(),
  uploadWineListLogo: vi.fn(),
  getWineListStats: vi.fn(),
  previewWineListPdf: vi.fn(),
}));
vi.mock('../api/personalData', () => ({ getPersonalDataKeys: vi.fn() }));
const { authState } = vi.hoisted(() => ({ authState: { apiFetch: vi.fn(), user: { _id: 'me' } } }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'c1', listId: 'l1' }),
  Link: ({ children, to }) => <a href={to}>{children}</a>,
}));

const api = await import('../api/wineLists');
const { getPersonalDataKeys } = await import('../api/personalData');
const WineListEditor = (await import('./WineListEditor')).default;

const res = (body, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => body });
const SPARE = { _id: 'a0000000000000000000000f', name: 'Spare', type: 'text', unit: null, enumOptions: null };
const KEYS = [...fixture.keys, SPARE]; // no wine has a value for Spare
const ref = (name) => `personal.${KEYS.find((k) => k.name === name)._id}`;
const inCellar = fixture.lines.filter((l) => l.stock > 0);
const soldOut = fixture.lines.filter((l) => l.stock === 0)
  .map((l) => ({ ...l, key: `${l.wine._id}|${l.vintage}|${l.bottleSize}` }));

const listOf = ({ autoGrouping, ...over } = {}) => ({
  _id: 'l1', name: 'Spring menu', structureMode: 'auto', language: 'en',
  autoGrouping: { groupBy: 'type', levels: [], withinGroup: 'name', collapseSingle: true, headingOrder: [], ...autoGrouping },
  autoGroupEntries: fixture.lines.map((l, i) => ({ wine: l.wine._id, vintage: l.vintage, bottleSize: l.bottleSize, listPrice: 40, sortOrder: i })),
  sections: [], branding: {}, layout: { wineFields: [] },
  ...over,
});

async function open(list = listOf(), { keys = res({ keys: KEYS }), wines = inCellar, resolvedWines = soldOut } = {}) {
  api.getWineList.mockResolvedValue(res({ ...list, resolvedWines }));
  api.getCellarWines.mockResolvedValue(res(wines));
  getPersonalDataKeys.mockResolvedValue(keys);
  const view = render(<WineListEditor />);
  await screen.findByRole('button', { name: 'Layout' });
  return view;
}
const tab = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const pick = (control, value) => fireEvent.change(control, { target: { value } });
/** The options of a select under "Your fields"; null when it has no such group. */
const ownOptions = (select) => {
  const group = select.querySelector('optgroup');
  if (!group) return null;
  expect(group).toHaveAttribute('label', 'Your fields');
  return [...group.children].map((o) => o.textContent);
};
const headingsOf = (name) => {
  const group = screen.getByRole('group', { name: `Order of the headings: ${name}` });
  return within(group).getAllByRole('listitem').map((li) => {
    const [title, count] = li.querySelectorAll('span');
    return `${title.textContent} (${count.textContent})`;
  });
};
const isOff = (button) => button.getAttribute('aria-disabled') === 'true';
const saved = async () => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
  return api.updateWineList.mock.calls.at(-1)[2];
};

beforeEach(() => { vi.clearAllMocks(); });

describe('a member without own fields', () => {
  test.each([
    ['has none', res({ keys: [] })],
    ['has one, but no wine of this cellar has a value for it', res({ keys: [SPARE] })],
    ['could not have them read', res({ error: 'x' }, false)],
  ])('sees nothing new: %s', async (_name, keys) => {
    const strip = ({ fieldValues: _values, ...line }) => line;
    const { container } = await open(listOf(), { keys, wines: inCellar.map(strip), resolvedWines: soldOut.map(strip) });
    pick(screen.getByLabelText('Group by'), 'country');
    expect(container.querySelector('optgroup')).toBeNull();
    expect(screen.queryByText(/Order of the headings|shown to everyone/)).not.toBeInTheDocument();
    await tab('Layout');
    expect(screen.queryByText('Your fields on each wine')).not.toBeInTheDocument();
    expect(container.querySelector('optgroup')).toBeNull();
  });
});

describe('grouping and sorting by an own field', () => {
  test('headings are offered for texts, choices and yes/no; the sort takes numbers and dates too', async () => {
    await open();
    expect(ownOptions(screen.getByLabelText('Group by'))).toEqual(['Shelf', 'Organic', 'Style', 'Serve with']);
    expect(ownOptions(screen.getByLabelText('Sort within group')))
      .toEqual(['Shelf', 'Bin', 'ABV', 'Organic', 'Last tasted', 'Style', 'Serve with']);
  });

  test('a field used above is not offered again below, and one without values only where it is chosen', async () => {
    await open(listOf({ autoGrouping: { levels: [ref('Spare')] } }));
    expect(ownOptions(screen.getByLabelText('Group by'))).toEqual(['Shelf', 'Organic', 'Style', 'Serve with', 'Spare']);
    expect(screen.getByLabelText('Group by')).toHaveValue(ref('Spare'));
    pick(screen.getByLabelText('Then by'), ref('Shelf'));
    expect(ownOptions(screen.getAllByLabelText('Then by')[1])).toEqual(['Organic', 'Style', 'Serve with']);
  });

  test('the headings appear under the controls, sold-out wines included, and are saved with the rest', async () => {
    await open();
    pick(screen.getByLabelText('Group by'), ref('Shelf'));
    expect(headingsOf('Shelf')).toEqual(['Shelf 2 (1 wine)', 'Shelf 10 (3 wines)', 'Other (3 wines)']);
    expect(screen.getByText('The fields you choose here are shown to everyone who opens the list.')).toBeInTheDocument();
    pick(screen.getByLabelText('Sort within group'), ref('Bin'));

    const body = await saved();
    expect(body.autoGrouping).toEqual({
      groupBy: 'type', levels: [ref('Shelf')], withinGroup: ref('Bin'), collapseSingle: true, headingOrder: [],
    });
  });

  test('moving a heading writes the whole order, the preview follows, and A–Z clears it', async () => {
    await open(listOf({ autoGrouping: { levels: [ref('Style')] } }));
    expect(headingsOf('Style')).toEqual(['Crisp (2 wines)', 'Round (1 wine)', 'Bold (1 wine)', 'Other (3 wines)']);
    const reset = () => screen.getByRole('button', { name: 'Order of its choices: undo your own order of Style' });
    expect(reset()).toHaveTextContent('Order of its choices');
    expect(isOff(reset())).toBe(true);
    expect(isOff(screen.getByRole('button', { name: 'Move up: Crisp' }))).toBe(true);
    expect(isOff(screen.getByRole('button', { name: 'Move down: Crisp' }))).toBe(false);
    expect(isOff(screen.getByRole('button', { name: 'Move down: Bold' }))).toBe(true);
    // The heading for wines without a value stays last.
    expect(screen.queryByRole('button', { name: /: Other$/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Move up: Bold' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move up: Bold' }));
    // Birch Red holds as many Round as Bold bottles: it goes with the first of the two.
    expect(headingsOf('Style')).toEqual(['Bold (2 wines)', 'Crisp (2 wines)', 'Other (3 wines)']);
    expect((await saved()).autoGrouping.headingOrder).toEqual([{ field: ref('Style'), values: ['Bold', 'Crisp', 'Round'] }]);

    await tab('Preview');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Bold', 'Crisp', 'Other']);

    await tab(/^Wines/);
    expect(isOff(reset())).toBe(false);
    fireEvent.click(reset());
    expect(headingsOf('Style')).toEqual(['Crisp (2 wines)', 'Round (1 wine)', 'Bold (1 wine)', 'Other (3 wines)']);
    expect((await saved()).autoGrouping.headingOrder).toEqual([]);
  });

  test('a button that has done its work keeps the keyboard focus, does nothing more, and the new place is said aloud', async () => {
    await open(listOf({ autoGrouping: { levels: [ref('Style')] } }));
    const group = within(screen.getByRole('group', { name: 'Order of the headings: Style' }));
    expect(group.getByRole('status')).toBeEmptyDOMElement();
    const press = (button) => { button.focus(); fireEvent.click(button); return button; };

    const up = press(group.getByRole('button', { name: 'Move up: Round' }));
    expect(group.getByRole('status')).toHaveTextContent('Round: number 1 of 3');
    expect(isOff(up)).toBe(true);
    expect(up).toHaveFocus();
    fireEvent.click(up);
    expect(headingsOf('Style')).toEqual(['Round (1 wine)', 'Crisp (2 wines)', 'Bold (1 wine)', 'Other (3 wines)']);

    const reset = press(group.getByRole('button', { name: /undo your own order/ }));
    expect(isOff(reset)).toBe(true);
    expect(reset).toHaveFocus();
    expect(group.getByRole('status')).toBeEmptyDOMElement();
  });

  test('the list scrolls after the heading that was moved, and only then', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      await open(listOf({ autoGrouping: { levels: [ref('Style')] } }));
      expect(scroll).not.toHaveBeenCalled();
      for (const place of [2, 3]) {
        fireEvent.click(screen.getByRole('button', { name: 'Move down: Crisp' }));
        expect(scroll).toHaveBeenCalledTimes(place - 1);
        expect(scroll).toHaveBeenLastCalledWith({ block: 'nearest' });
        const row = scroll.mock.contexts.at(-1);
        expect(row).toHaveTextContent('Crisp');
        expect([...row.parentElement.children].indexOf(row)).toBe(place - 1);
      }
      // Another change to the list leaves it where the member scrolled it.
      pick(screen.getByLabelText('Sort within group'), 'vintage');
      expect(scroll).toHaveBeenCalledTimes(2);
    } finally {
      delete Element.prototype.scrollIntoView;
    }
  });

  test('the button is named after the order it goes back to', async () => {
    await open(listOf({ autoGrouping: { levels: [ref('Shelf'), ref('Organic')] } }));
    expect(screen.getByRole('button', { name: /^A–Z: / })).toHaveTextContent('A–Z');
    expect(screen.getByRole('button', { name: /^Yes first: / })).toHaveTextContent('Yes first');
    fireEvent.click(screen.getByRole('button', { name: 'Move down: Organic: yes' }));
    expect((await saved()).autoGrouping.headingOrder).toEqual([{ field: ref('Organic'), values: ['false', 'true'] }]);
  });

  test('choosing another level forgets the order of the field', async () => {
    await open(listOf({ autoGrouping: { levels: [ref('Shelf')], headingOrder: [{ field: ref('Shelf'), values: ['Shelf 10', 'Shelf 2'] }] } }));
    pick(screen.getByLabelText('Group by'), 'country');
    expect((await saved()).autoGrouping).toMatchObject({ groupBy: 'country', levels: ['country'], headingOrder: [] });
  });
});

describe('your fields on each wine', () => {
  const row = (n) => screen.getByRole('group', { name: `Field ${n}` });
  const field = (n) => screen.getByRole('combobox', { name: `Field ${n}` });

  test('rows are added one by one, up to three, each with its place, and are saved', async () => {
    await open();
    await tab('Layout');
    expect(screen.getByText('Your fields on each wine')).toBeInTheDocument();
    expect(screen.getByText('The fields you choose here are shown to everyone who opens the list.')).toBeInTheDocument();
    expect(within(row(1)).queryByLabelText('Place')).not.toBeInTheDocument();

    pick(field(1), ref('Bin'));
    expect([...within(row(1)).getByLabelText('Place').options].map((o) => o.textContent)).toEqual(['Before the name', 'Under the wine']);
    pick(within(row(1)).getByLabelText('Place'), 'before');
    expect(ownOptions(field(2))).toEqual(['Shelf', 'ABV', 'Organic', 'Last tasted', 'Style', 'Serve with']);
    pick(field(2), ref('ABV'));
    pick(field(3), ref('Serve with'));
    expect(screen.queryByRole('combobox', { name: 'Field 4' })).not.toBeInTheDocument();

    expect((await saved()).layout.wineFields).toEqual([
      { field: ref('Bin'), place: 'before' }, { field: ref('ABV'), place: 'below' }, { field: ref('Serve with'), place: 'below' },
    ]);

    await tab('Preview');
    expect(screen.getByText('1203')).toBeInTheDocument();
    expect(screen.getByText('ABV: 13.5 %')).toBeInTheDocument();
    expect(screen.getByText('Oysters, and anything else out of the sea')).toBeInTheDocument();

    await tab('Layout');
    pick(field(1), '');
    expect((await saved()).layout.wineFields.map((f) => f.field)).toEqual([ref('ABV'), ref('Serve with')]);
  });

  test('works for sections made by hand', async () => {
    const [first] = listOf().autoGroupEntries;
    await open(listOf({ structureMode: 'custom', autoGroupEntries: [], sections: [{ title: 'To start', sortOrder: 0, entries: [first] }] }));
    await tab('Layout');
    pick(field(1), ref('Organic'));
    await tab('Preview');
    expect(screen.getByRole('heading', { name: 'To start' })).toBeInTheDocument();
    expect(screen.getByText('Organic: yes')).toBeInTheDocument();
  });

  test('a chosen field without values can still be taken away', async () => {
    await open(listOf({ layout: { wineFields: [{ field: ref('Spare'), place: 'below' }] } }), { keys: res({ keys: [SPARE] }) });
    await tab('Layout');
    expect(field(1)).toHaveValue(ref('Spare'));
    pick(field(1), '');
    expect(screen.queryByText('Your fields on each wine')).not.toBeInTheDocument();
    expect((await saved()).layout.wineFields).toEqual([]);
  });
});

describe('when the fields could not be read', () => {
  const load = (list) => {
    api.getWineList.mockResolvedValue(res({ ...list, resolvedWines: soldOut }));
    api.getCellarWines.mockResolvedValue(res(inCellar));
    getPersonalDataKeys.mockReset().mockRejectedValueOnce(new Error('offline'));
    return () => render(<WineListEditor />);
  };

  test('a list that uses them asks once more, and opens when that works', async () => {
    const show = load(listOf({ autoGrouping: { levels: [ref('Shelf')] } }));
    getPersonalDataKeys.mockResolvedValue(res({ keys: KEYS }));
    show();
    expect(await screen.findByLabelText('Group by')).toHaveValue(ref('Shelf'));
    expect(getPersonalDataKeys).toHaveBeenCalledTimes(2);
  });

  test('it does not open without them: a change of its grouping would be saved without them', async () => {
    const show = load(listOf({ autoGrouping: { levels: [ref('Shelf')] } }));
    getPersonalDataKeys.mockRejectedValue(new Error('offline'));
    show();
    expect(await screen.findByText('Failed to load wine list.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Group by')).not.toBeInTheDocument();
    expect(getPersonalDataKeys).toHaveBeenCalledTimes(2);
  });

  test('a list that uses none opens and does not ask again', async () => {
    load(listOf())();
    expect(await screen.findByLabelText('Group by')).toHaveValue('type');
    expect(getPersonalDataKeys).toHaveBeenCalledTimes(1);
  });
});

test('opening and leaving a list that uses own fields saves nothing', async () => {
  const view = await open(listOf({
    autoGrouping: { levels: [ref('Shelf')], withinGroup: ref('Bin'), headingOrder: [{ field: ref('Shelf'), values: ['Shelf 10'] }] },
    layout: { wineFields: [{ field: ref('ABV'), place: 'below' }] },
  }));
  expect(screen.getByText('Saved')).toBeInTheDocument();
  view.unmount();
  expect(api.updateWineList).not.toHaveBeenCalled();
});
