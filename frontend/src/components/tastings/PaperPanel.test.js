import { useCallback, useMemo, useState } from 'react';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, tastingView, answer, deferred, memoryStorage } from './__fixtures__/tasting';

// People without a phone, for the host: they are added by name, before the
// start or while the tasting runs, and what stands on their sheets is typed
// into a grid.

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
const { default: usePaperEntries } = await import('../../hooks/usePaperEntries');
const { memberSession } = await import('../../utils/tastingSession');
const { readUnsent } = await import('../../utils/tastingStore');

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
const nothing = () => {};

test('the host is asked to tell somebody before writing down their name and what they say, whom nobody else tells', () => {
  render(<PaperPanel tasting={plannedHostView()} act={act_} entries={null} vocabulary={null} />);
  expect(screen.getByText(/^Tell them first that you write down their name and what they say\. Add them by name/)).toBeTruthy();
});

/** The panel with the entries held above it, as the page does. `save(tasterId, letter, fields)` → the answer, or null when it did not get through. */
function Held({ tasting, save }) {
  const session = useMemo(() => ({
    saveEntry: async (id, letter, fields, { forTaster }) => {
      const body = await save(forTaster, letter, fields);
      if (!body) throw new TypeError('Failed to fetch');
      return answer(body);
    },
  }), [save]);
  const entries = usePaperEntries({ session, tasting, onSaved: nothing });
  return <PaperPanel tasting={tasting} act={act_} entries={entries} />;
}
const renderPanel = (tasting = running()) => render(<Held tasting={tasting} save={saveEntry} />);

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
  return <Held tasting={tasting} save={save} />;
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

test('once the tasting is closed the host can still take out somebody on paper, who has no way to leave by themselves, and a guest', async () => {
  const view = plannedHostView({ status: 'closed', can: { ...plannedHostView().can, invite: false } });
  const carla = { ...OLGA, id: 't-carla', name: 'Carla', paper: undefined };
  render(<PeoplePanel tasting={{ ...view, tasters: [...view.tasters, carla, OLGA] }} act={act_} />);
  // A guest too, who may have lost the page that lets them. A member leaves by themselves.
  expect(screen.getAllByRole('button', { name: /^Remove/ }).map((button) => button.getAttribute('aria-label'))).toEqual(['Remove Carla', 'Remove Olga']);
  fireEvent.click(screen.getByRole('button', { name: 'Remove Olga' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove' })); });
  expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/tasters/t-olga', { method: 'DELETE' });
});

describe('on the page of the tasting', () => {
  const openHostTab = async (view) => {
    auth.apiFetch = vi.fn(async (path, options = {}) => {
      if (options.method === 'PUT') return answer({ entry: { letter: 'C', score: 88, scale: '100', note: '', guess: null }, version: 6 });
      return answer({ tasting: view });
    });
    render(
      <MemoryRouter>
        <TastingRoom session={memberSession(auth.apiFetch, 'u1')} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} />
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

  test.each(['score', 'rank'])('before the start they are added while the evening is prepared, and there is nothing to type in yet (%s)', async (method) => {
    let view = plannedHostView({ method, tasters: [...plannedHostView().tasters, OLGA] });
    auth.apiFetch = vi.fn(async (path, options = {}) => {
      if (options.method === 'POST') view = { ...view, version: 6, tasters: [...view.tasters, PER] };
      return answer({ tasting: view });
    });
    render(
      <MemoryRouter>
        <TastingRoom session={memberSession(auth.apiFetch, 'u1')} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} />
      </MemoryRouter>,
    );
    const panel = (await screen.findByRole('heading', { name: 'People without a phone' })).closest('.tasting-card');
    expect(within(panel).queryByRole('table')).toBeNull();
    expect(within(panel).queryAllByRole('status')).toEqual([]);
    fireEvent.change(within(panel).getByLabelText('Name'), { target: { value: 'Per' } });
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: 'Add' })); });
    expect(auth.apiFetch.mock.calls.filter(([, options]) => options && options.method === 'POST').map(([path, options]) => [path, JSON.parse(options.body)])).toEqual([['/api/tastings/tasting1/paper-tasters', { names: ['Per'] }]]);
    // They are among the people, above it, and the sheets are printed from the same page.
    expect(screen.getAllByText('On paper')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Print scoring sheets' })).toBeTruthy();
  });

  test('once every wine is revealed there is nothing left to type in', async () => {
    await openHostTab(running({ status: 'revealed', glasses: running().glasses.map((g) => ({ ...running().glasses[0], letter: g.letter })) }));
    expect(screen.queryByText('People without a phone')).toBeNull();
  });
});

describe('typed in where the signal comes and goes', () => {
  // The tasting as the server has it, and whether it is reached at all.
  let view;
  let online;
  let sent;
  const paperOf = (letter, taster) => (view.glasses.find((g) => g.letter === letter).paper || []).find((e) => e.taster === taster) || null;
  const store = (letter, taster, fields) => {
    const entry = { score: null, note: '', guess: null, ...paperOf(letter, taster), ...fields, scale: '100', taster };
    view = {
      ...view,
      version: view.version + 1,
      glasses: view.glasses.map((g) => (g.letter === letter ? { ...g, paper: [...g.paper.filter((e) => e.taster !== taster), entry] } : g)),
    };
    return entry;
  };
  const lost = () => { throw new TypeError('Failed to fetch'); };
  const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  const openTab = async (name) => { fireEvent.click(screen.getByRole('tab', { name })); await tick(0); };
  const reconnect = async () => {
    online = true;
    await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
  };
  const onPhone = () => localStorage.keys().map((key) => localStorage.getItem(key)).join();

  let page;
  const openPage = async (by = 'u1') => {
    page = render(
      <MemoryRouter>
        <TastingRoom session={memberSession(auth.apiFetch, by)} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} />
      </MemoryRouter>,
    );
    await tick(0);
  };
  beforeEach(() => {
    vi.useFakeTimers();
    view = running();
    online = true;
    sent = [];
    auth.apiFetch = vi.fn(async (path, options = {}) => {
      if (!online) return lost();
      if (options.method === 'PUT') {
        const [, letter, taster] = /entries\/(\w+)\?for=(.+)$/.exec(path);
        const fields = JSON.parse(options.body);
        if (view.glasses.find((g) => g.letter === letter).revealed) return answer({ error: 'revealed', code: 'tasting_wine_revealed' }, 409);
        sent.push([letter, taster, fields]);
        return answer({ entry: { letter, ...store(letter, taster, fields) }, version: view.version });
      }
      if (options.method === 'POST') { sent.push([path.split('/').pop(), JSON.parse(options.body)]); return answer({ tasting: view }); }
      const held = /[?&]v=(\d+)/.exec(path);
      return held && Number(held[1]) === view.version ? answer({ unchanged: true }) : answer({ tasting: view });
    });
  });
  afterEach(() => { page.unmount(); vi.useRealTimers(); });

  test('scores that did not get through are still there after another tab, and are sent when the connection is back', async () => {
    await openPage();
    await openTab('Host');
    online = false;
    await tick(4100);
    // The page says what happens to them, so that is what has to happen.
    expect(screen.getByText(/What you enter is kept on this phone and sent when it is back/)).toBeTruthy();
    for (const [name, value] of [['Olga, wine C', '88'], ['Per, wine B', '79'], ['Per, wine C', '90']]) {
      type(field(name), value);
      await leave(field(name));
    }
    await openTab('Results');
    await openTab('Host');
    expect(['Olga, wine C', 'Per, wine B', 'Per, wine C'].map((name) => field(name).value)).toEqual(['88', '79', '90']);
    expect(field('Olga, wine C').getAttribute('aria-invalid')).toBe('true');

    await openTab('Results');
    await reconnect();
    expect(sent).toEqual([['C', 't-olga', { score: 88 }], ['B', 't-per', { score: 79 }], ['C', 't-per', { score: 90 }]]);
    await openTab('Host');
    expect(field('Olga, wine C').value).toBe('88');
    expect(field('Olga, wine C').getAttribute('aria-invalid')).toBeNull();
    expect(onPhone()).toBe('');
  });

  test('they survive the page being closed: the next visit sends them, whichever tab it opens on', async () => {
    await openPage();
    await openTab('Host');
    online = false;
    type(field('Per, wine C'), '90');
    await leave(field('Per, wine C'));
    page.unmount();
    await tick(0);
    online = true;
    await openPage();
    await tick(0);
    expect(sent).toEqual([['C', 't-per', { score: 90 }]]);
    expect(paperOf('C', 't-per').score).toBe(90);
    expect(onPhone()).toBe('');
  });

  test('they are the host\'s: another account that opens the tasting on this device neither sees nor sends them', async () => {
    await openPage();
    await openTab('Host');
    online = false;
    type(field('Per, wine C'), '90');
    await leave(field('Per, wine C'));
    page.unmount();
    await tick(0);
    expect(readUnsent('u1', 'tasting1', 'paper')).toEqual({ 't-per/C': { score: 90, at: expect.any(Number) } });
    online = true;
    // Theirs to host now, so that they see the same fields.
    await openPage('u2');
    await openTab('Host');
    await tick(1000);
    expect(field('Per, wine C').value).toBe('');
    expect(sent).toEqual([]);
    expect(readUnsent('u1', 'tasting1', 'paper')).toMatchObject({ 't-per/C': { score: 90 } });
  });

  test('a score still being typed when the host opens another tab is sent, and one that fits no scale is still there, marked, on the way back', async () => {
    await openPage();
    await openTab('Host');
    // The fields keep the focus: a tap on a button does not always take it.
    type(field('Olga, wine C'), '888');
    type(field('Per, wine C'), '90');
    await openTab('Results');
    expect(sent).toEqual([['C', 't-per', { score: 90 }]]);
    await openTab('Host');
    expect(field('Olga, wine C').value).toBe('888');
    expect(field('Olga, wine C').getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('That score does not fit the 100-point scale.')).toBeTruthy();
  });

  test('a score the server has, though its answer was lost, is not marked as missing, nor is another device\'s newer one', async () => {
    await openPage();
    await openTab('Host');
    const answers = auth.apiFetch.getMockImplementation();
    auth.apiFetch.mockImplementation(async (path, options = {}) => {
      const res = await answers(path, options);
      return options.method === 'PUT' ? lost() : res;
    });
    type(field('Per, wine C'), '88');
    await leave(field('Per, wine C'));
    expect(field('Per, wine C').getAttribute('aria-invalid')).toBe('true');
    await tick(4100);
    expect(paperOf('C', 't-per').score).toBe(88);
    expect(field('Per, wine C').value).toBe('88');
    expect(field('Per, wine C').getAttribute('aria-invalid')).toBeNull();

    store('C', 't-per', { score: 90 });
    await tick(4100);
    expect(field('Per, wine C').value).toBe('90');
    expect(field('Per, wine C').getAttribute('aria-invalid')).toBeNull();
    expect(sent).toHaveLength(1);
  });

  test('a reveal sends what is still kept first, so no score is locked out by it', async () => {
    await openPage();
    await openTab('Host');
    online = false;
    type(field('Per, wine C'), '90');
    await leave(field('Per, wine C'));
    online = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    await tick(0);
    expect(sent).toEqual([['C', 't-per', { score: 90 }], ['reveal', { all: true }]]);
  });

  test('what is typed in goes out when the host asks for a reveal, not only when they say yes to it', async () => {
    await openPage();
    await openTab('Host');
    type(field('Per, wine C'), '90');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
    await tick(0);
    expect(sent).toEqual([['C', 't-per', { score: 90 }]]);
  });

  test('a score that fits no scale is not saved, so a reveal asks for it, also from somebody whose guess is in', async () => {
    view = running();
    view.glasses = view.glasses.map((g) => (g.revealed ? g : { ...g, scoredBy: ['t-host', 't-me', 't-ben', 't-olga', 't-per'] }));
    await openPage();
    await openTab('Host');
    type(field('Olga, wine C'), '888');
    await leave(field('Olga, wine C'));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
    expect(screen.getByText('C: not scored yet by Olga')).toBeTruthy();
    expect(screen.queryByText(/^B: not scored/)).toBeNull();
  });

  test('a score whose wine was revealed before it got there is named, with whose it was', async () => {
    await openPage();
    await openTab('Host');
    online = false;
    type(field('Per, wine C'), '90');
    await leave(field('Per, wine C'));
    // Revealed on another device of the host's.
    view = { ...view, version: view.version + 1, glasses: view.glasses.map((g) => (g.letter === 'C' ? { ...running().glasses[0], letter: 'C', scores: [] } : g)) };
    await reconnect();
    await tick(4100);
    expect(screen.getByText(/^Your last change to wine C \(Per\) came after it was revealed, so it was not counted\. What was saved before that counts\./)).toBeTruthy();
    expect(sent).toEqual([]);
    expect(onPhone()).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/came after it was revealed/)).toBeNull();
  });

  test('where each taster chooses a scale, one score kept on another scale says nothing about the next: that is on the sheet\'s', async () => {
    view = running({ ownScale: true });
    view.glasses[1].paper = [{ taster: 't-olga', score: 17, scale: '20', note: '' }];
    await openPage();
    await openTab('Host');
    online = false;
    type(field('Olga, wine B'), '18');
    await leave(field('Olga, wine B'));
    page.unmount();
    await tick(0);
    online = true;
    await openPage();
    await openTab('Host');
    type(field('Per, wine B'), '88');
    await leave(field('Per, wine B'));
    await tick(0);
    expect(sent).toEqual([['B', 't-olga', { score: 18, scale: '20' }], ['B', 't-per', { score: 88, scale: '100' }]]);
  });

  test('nothing of somebody who was taken out, or of a tasting that is gone, stays on the phone', async () => {
    await openPage();
    await openTab('Host');
    online = false;
    for (const name of ['Olga, wine C', 'Per, wine C']) {
      type(field(name), '90');
      await leave(field(name));
    }
    expect(onPhone()).toMatch(/t-olga.*t-per/);
    view = { ...view, version: view.version + 1, tasters: view.tasters.filter((taster) => taster.id !== 't-per') };
    auth.apiFetch.mockImplementation(async (path, options = {}) => (options.method === 'PUT' ? lost() : answer({ tasting: view })));
    await tick(4100);
    expect(onPhone()).toContain('t-olga');
    expect(onPhone()).not.toContain('t-per');
    expect(screen.queryByText(/taken out of the tasting/)).toBeNull();

    auth.apiFetch.mockImplementation(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
    await tick(4100);
    expect(screen.getByText(/not here any more/)).toBeTruthy();
    expect(onPhone()).toBe('');
  });

  test('without a connection one send finds that out for all of them, and a reveal does not wait for each', async () => {
    await openPage();
    await openTab('Host');
    online = false;
    for (const name of ['Olga, wine C', 'Per, wine B', 'Per, wine C']) {
      type(field(name), '90');
      await leave(field(name));
    }
    auth.apiFetch.mockClear();
    await tick(6000);
    expect(auth.apiFetch.mock.calls.filter(([, options]) => options.method === 'PUT')).toHaveLength(1);
    for (const name of ['Olga, wine C', 'Per, wine B', 'Per, wine C']) expect(field(name).getAttribute('aria-invalid')).toBe('true');
  });
});

describe('the rest of a sheet', () => {
  const guessing = () => running({
    guessFields: [{ field: 'grape', points: 10 }, { field: 'vintage', points: 10 }, { field: 'producer', points: 10 }],
    glasses: running().glasses.map((g) => (g.letter === 'B' ? { ...g, paper: [{ taster: 't-olga', score: 91, scale: '100', note: 'cherries', guess: { wine: null, grapes: [], country: null, region: null, appellation: '', vintage: '2015', producer: '', price: null } }] } : g)),
  });
  const openPage = async (view, grapes = []) => {
    auth.apiFetch = vi.fn(async (path, options = {}) => {
      if (options.method === 'PUT') return answer({ entry: { letter: 'C', score: null, scale: '100', note: '', guess: null, ...JSON.parse(options.body) }, version: view.version });
      if (path.endsWith('/vocabulary')) return answer({ countries: [], regions: [], grapes });
      return answer({ tasting: view });
    });
    render(
      <MemoryRouter>
        <TastingRoom session={memberSession(auth.apiFetch, 'u1')} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
  };
  const saved = () => auth.apiFetch.mock.calls.filter(([, o]) => o && o.method === 'PUT').map(([path, o]) => [path, JSON.parse(o.body)]);

  test('what somebody guessed and noted is typed in under their name, glass by glass, and goes to the tasting as theirs', async () => {
    await openPage(guessing());
    fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
    const sheet = screen.getByRole('dialog', { name: 'Olga' });
    // Every glass that can still be entered; what is there already is shown.
    expect(within(sheet).getAllByRole('group').map((group) => group.querySelector('legend').textContent)).toEqual(['Wine B', 'Wine C']);
    const [b, c] = within(sheet).getAllByRole('group').map((group) => within(group));
    expect(b.getByLabelText('Vintage').value).toBe('2015');
    expect(b.getByLabelText('Notes').value).toBe('cherries');

    fireEvent.change(c.getByLabelText('Vintage'), { target: { value: '2016' } });
    fireEvent.change(c.getByLabelText('Producer'), { target: { value: 'Brovia' } });
    fireEvent.change(c.getByLabelText('Notes'), { target: { value: 'tar' } });
    // The last field is still being typed in when the host is done with the sheet.
    const grape = c.getByRole('combobox', { name: 'Grape' });
    grape.focus();
    fireEvent.change(grape, { target: { value: 'Nebbiolo' } });
    expect(saved()).toEqual([]);
    await act(async () => { fireEvent.click(within(sheet).getByRole('button', { name: 'Done' })); });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]).toEqual(['/api/tastings/tasting1/entries/C?for=t-olga', { guess: expect.objectContaining({ grapes: [{ id: null, name: 'Nebbiolo' }], vintage: '2016', producer: 'Brovia' }), note: 'tar' }]);
  });

  test('which wine somebody took a glass for is picked from the line-up, also where each taster brings a bottle and the host\'s flight names none', async () => {
    const semiBlind = { ...guessing(), mode: 'semi_blind', guessFields: [{ field: 'wine', points: 10 }, { field: 'vintage', points: 10 }] };
    await openPage({
      ...semiBlind, bring: true, keyHolder: 'bringers', flight: [{ revealed: false, letter: null, wine: null, broughtBy: 'Ben' }],
      lineup: [{ id: 'pick-a', wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' } }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Olga' }));
    const [, c] = sheet.getAllByLabelText('Which wine');
    expect([...c.options].map((option) => option.textContent)).toEqual(['–', 'Brovia — Barolo Cannubi 2016']);
    fireEvent.change(c, { target: { value: 'pick-a' } });
    await act(async () => { fireEvent.click(sheet.getByRole('button', { name: 'Done' })); });
    await waitFor(() => expect(saved()).toEqual([['/api/tastings/tasting1/entries/C?for=t-olga', { guess: expect.objectContaining({ wine: 'pick-a' }) }]]));
  });

  test('Escape closes the suggestions and leaves the sheet open, with what was typed and nothing saved; the next one closes the sheet', async () => {
    await openPage(guessing(), [{ id: 'g1', name: 'Nebbiolo', synonyms: [] }]);
    fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
    const grape = within(screen.getByRole('dialog', { name: 'Olga' })).getAllByRole('combobox', { name: 'Grape' })[0];
    act(() => { grape.focus(); });
    fireEvent.change(grape, { target: { value: 'Neb' } });
    expect(await screen.findByRole('option', { name: 'Nebbiolo' })).toBeTruthy();

    fireEvent.keyDown(grape, { key: 'Escape' });
    expect(screen.queryByRole('option')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Olga' })).toBeTruthy();
    expect(grape.value).toBe('Neb');
    expect(saved()).toEqual([]);
    fireEvent.keyDown(grape, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('where nothing is guessed it has the notes alone', async () => {
    await openPage(running());
    fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Olga' }));
    expect(sheet.getAllByRole('textbox').map((input) => input.value)).toEqual(['cherries', '']);
    fireEvent.change(sheet.getAllByRole('textbox')[1], { target: { value: 'flinty' } });
    // A note is sent a moment after the typing stops, the sheet still open.
    await waitFor(() => expect(saved()).toEqual([['/api/tastings/tasting1/entries/C?for=t-olga', { note: 'flinty' }]]), { timeout: 3000 });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});
