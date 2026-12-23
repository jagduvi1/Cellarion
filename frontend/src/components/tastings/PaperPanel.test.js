import { useCallback, useState } from 'react';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, tastingView, answer, deferred, memoryStorage } from './__fixtures__/tasting';

// People without a phone, on the host's side of a running tasting: they are
// added by name, and what stands on their sheets is typed into a grid.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: PaperPanel } = await import('./PaperPanel');
const { default: PeoplePanel } = await import('./PeoplePanel');
const { default: TastingRoom } = await import('./TastingRoom');
const { memberSession } = await import('../../utils/tastingSession');

const OLGA = { id: 't-olga', name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true };
const PER = { ...OLGA, id: 't-per', name: 'Per' };

/** The host's running tasting with Olga and Per on paper: A revealed, Olga's sheet typed in for B. */
const running = (over = {}) => {
  const planned = plannedHostView();
  return {
    ...planned,
    status: 'running',
    can: { ...planned.can, arrange: false, start: false, reveal: true, score: true },
    tasters: [...planned.tasters, OLGA, PER],
    glasses: tastingView().glasses.map((g) => (g.revealed
      ? { ...g, scores: [...g.scores, { taster: 't-olga', score: 77, scale: '100', note: '' }] }
      : { ...g, my: null, scoredBy: [], paper: g.letter === 'B' ? [{ taster: 't-olga', score: 91, scale: '100', note: 'cherries' }] : [] })),
    ...over,
  };
};
const field = (name) => screen.getByRole('textbox', { name });
const type = (input, value) => { fireEvent.focus(input); fireEvent.change(input, { target: { value } }); };
const leave = async (input) => { await act(async () => { fireEvent.blur(input); }); };

let act_;
let saveEntry;
beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  act_ = vi.fn(async () => ({}));
  saveEntry = vi.fn(async () => ({ entry: {} }));
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) };
});
afterEach(() => { vi.unstubAllGlobals(); });
const renderPanel = (tasting = running()) => render(<PaperPanel tasting={tasting} act={act_} saveEntry={saveEntry} />);

/** The panel on a page that shows what was saved, as TastingRoom does. */
function Page({ answers }) {
  const [tasting, setTasting] = useState(running());
  const save = useCallback(async (tasterId, letter, fields) => {
    const body = await answers(tasterId, letter, fields);
    if (body) {
      setTasting((now) => ({ ...now, glasses: now.glasses.map((g) => (g.letter === letter ? { ...g, paper: [{ taster: tasterId, scale: '100', note: '', ...fields }] } : g)) }));
    }
    return body;
  }, [answers]);
  return <PaperPanel tasting={tasting} act={act_} saveEntry={save} />;
}

describe('the grid', () => {
  test('has a row for each of them and a column for each glass; a revealed glass shows its score and takes no other', () => {
    renderPanel();
    const [head, olga, per] = screen.getAllByRole('row');
    expect(within(head).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['A', 'B', 'C']);
    expect(within(olga).getByRole('rowheader').textContent).toBe('Olga');
    expect(within(olga).getAllByRole('cell')[0].textContent).toBe('77');
    expect(within(per).getAllByRole('cell')[0].textContent).toBe('–');
    expect(field('Olga, wine B').value).toBe('91');
    expect(field('Per, wine B').value).toBe('');
    expect(screen.queryByRole('textbox', { name: 'Olga, wine A' })).toBeNull();
    // Only people without a phone: the others score for themselves.
    expect(document.body.textContent).not.toMatch(/Ben|Hanna/);
  });

  test('a score is saved when the host leaves the field, for that taster and that glass, and not before', async () => {
    renderPanel();
    type(field('Per, wine C'), '88');
    expect(saveEntry).not.toHaveBeenCalled();
    await leave(field('Per, wine C'));
    expect(saveEntry.mock.calls).toEqual([['t-per', 'C', { score: 88 }]]);
  });

  test('a value that is no score on the scale is not sent; it stays, marked, and the page says why', async () => {
    renderPanel();
    for (const wrong of ['101', '49', 'nice', '9 0']) {
      type(field('Olga, wine C'), wrong);
      await leave(field('Olga, wine C'));
      expect(field('Olga, wine C').value).toBe(wrong);
      expect(field('Olga, wine C').getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('alert').textContent).toBe('That score does not fit the 100-point scale.');
    }
    expect(saveEntry).not.toHaveBeenCalled();
    // Put right, it is sent and nothing is marked any more.
    type(field('Olga, wine C'), '90');
    expect(screen.queryByRole('alert')).toBeNull();
    await leave(field('Olga, wine C'));
    expect(saveEntry).toHaveBeenCalledWith('t-olga', 'C', { score: 90 });
    expect(field('Olga, wine C').getAttribute('aria-invalid')).toBeNull();
  });

  test('a field left as it was sends nothing; an emptied one takes the score back', async () => {
    renderPanel();
    fireEvent.focus(field('Olga, wine B'));
    await leave(field('Olga, wine B'));
    type(field('Olga, wine B'), '91 ');
    await leave(field('Olga, wine B'));
    expect(saveEntry).not.toHaveBeenCalled();
    type(field('Olga, wine B'), '');
    await leave(field('Olga, wine B'));
    expect(saveEntry.mock.calls).toEqual([['t-olga', 'B', { score: null }]]);
  });

  test('a decimal comma is read, where the scale has decimals', async () => {
    renderPanel(running({ scale: '20', glasses: running().glasses.map((g) => (g.revealed ? { ...g, scores: [] } : { ...g, paper: [] })) }));
    type(field('Per, wine B'), '17,5');
    await leave(field('Per, wine B'));
    expect(saveEntry).toHaveBeenCalledWith('t-per', 'B', { score: 17.5 });
  });

  test('where each taster chooses a scale the score says which one it is on: the sheet\'s, or the one it was entered on', async () => {
    const view = running({ ownScale: true });
    view.glasses[1].paper = [{ taster: 't-olga', score: 17, scale: '20', note: '' }];
    renderPanel(view);
    expect(field('Olga, wine B').closest('td').textContent).toBe('/20');
    type(field('Olga, wine B'), '18');
    await leave(field('Olga, wine B'));
    type(field('Per, wine B'), '88');
    await leave(field('Per, wine B'));
    expect(saveEntry.mock.calls).toEqual([['t-olga', 'B', { score: 18, scale: '20' }], ['t-per', 'B', { score: 88, scale: '100' }]]);
  });

  test('what could not be saved stays in its field, marked, and leaving the field once more sends it again', async () => {
    saveEntry.mockResolvedValueOnce(null);
    renderPanel();
    type(field('Per, wine C'), '88');
    await leave(field('Per, wine C'));
    expect(field('Per, wine C').value).toBe('88');
    expect(field('Per, wine C').getAttribute('aria-invalid')).toBe('true');
    fireEvent.focus(field('Per, wine C'));
    await leave(field('Per, wine C'));
    expect(saveEntry).toHaveBeenCalledTimes(2);
  });

  test('two corrections of one score are sent one after the other, and the last one typed is the one that stays', async () => {
    const first = deferred();
    const answers = vi.fn().mockImplementationOnce(() => first.promise).mockImplementation(async () => ({ entry: {} }));
    render(<Page answers={answers} />);
    type(field('Olga, wine B'), '80');
    await leave(field('Olga, wine B'));
    // Back to what the server still shows, while the 80 is on its way.
    type(field('Olga, wine B'), '91');
    await leave(field('Olga, wine B'));
    expect(answers).toHaveBeenCalledTimes(1);
    expect(field('Olga, wine B').value).toBe('91');
    await act(async () => { first.resolve({ entry: {} }); });
    expect(answers.mock.calls.map((c) => c[2])).toEqual([{ score: 80 }, { score: 91 }]);
    expect(field('Olga, wine B').value).toBe('91');
  });
});

describe('adding somebody', () => {
  test('by name; the field is empty for the next one only when it went through', async () => {
    renderPanel(running({ tasters: plannedHostView().tasters }));
    // Nobody on paper yet: no empty grid.
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add' }).disabled).toBe(true);
    act_.mockResolvedValueOnce(null);
    fireEvent.change(field('Name'), { target: { value: 'Olga' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
    expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/paper-tasters', expect.objectContaining({ method: 'POST', body: JSON.stringify({ names: ['Olga'] }) }));
    expect(field('Name').value).toBe('Olga');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add' })); });
    expect(field('Name').value).toBe('');
  });

  test('two taps add them once', async () => {
    const slow = deferred();
    act_.mockImplementation(() => slow.promise);
    renderPanel();
    fireEvent.change(field('Name'), { target: { value: 'Sven' } });
    const form = field('Name').closest('form');
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(auth.apiFetch).toHaveBeenCalledTimes(1);
    await act(async () => { slow.resolve({}); });
  });
});

test('among the people they are marked as on paper, can be taken out, and are not offered as the helper', () => {
  const view = plannedHostView({ mode: 'double_blind', keyHolder: 'helper' });
  render(<PeoplePanel tasting={{ ...view, tasters: [...view.tasters, OLGA] }} act={act_} />);
  const row = screen.getByText('Olga').closest('li');
  expect(within(row).getByText('On paper')).toBeTruthy();
  expect(within(row).queryByText('Guest')).toBeNull();
  expect(within(row).queryByRole('button', { name: 'Make helper' })).toBeNull();
  expect(within(row).getByRole('button', { name: 'Remove Olga' })).toBeTruthy();
});

describe('on the page of the tasting', () => {
  const openHostTab = async (view) => {
    auth.apiFetch = vi.fn(async (path, options = {}) => {
      if (options.method === 'PUT') return answer({ entry: { letter: 'C', score: 88, scale: '100', note: '', guess: null }, version: 6 });
      return answer({ tasting: view });
    });
    render(
      <MemoryRouter>
        <TastingRoom session={memberSession(auth.apiFetch)} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
  };

  test('the score goes to the tasting for that taster, and the grid shows what the server stored without waiting for the next poll', async () => {
    await openHostTab(running());
    type(field('Per, wine C'), '88');
    await leave(field('Per, wine C'));
    const [path, options] = auth.apiFetch.mock.calls.find(([, o]) => o && o.method === 'PUT');
    expect(path).toBe('/api/tastings/tasting1/entries/C?for=t-per');
    expect(options.body).toBe(JSON.stringify({ score: 88 }));
    await waitFor(() => expect(field('Per, wine C').value).toBe('88'));
    expect(field('Per, wine C').getAttribute('aria-invalid')).toBeNull();
    // Olga's own stay as they were.
    expect(field('Olga, wine B').value).toBe('91');
    expect(field('Olga, wine C').value).toBe('');
  });

  test('once every wine is revealed there is nothing left to type in', async () => {
    await openHostTab(running({ status: 'revealed', glasses: running().glasses.map((g) => ({ ...running().glasses[0], letter: g.letter })) }));
    expect(screen.queryByText('People without a phone')).toBeNull();
  });
});
