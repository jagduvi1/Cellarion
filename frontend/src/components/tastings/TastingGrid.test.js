import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { answer, deferred, memoryStorage, plannedHostView, tastingView } from './__fixtures__/tasting';
import { rankedView } from './__fixtures__/ranking';
import { keepUnsent } from '../../utils/tastingStore';

// The tasting grid around the table: the host chooses its fields, sets what
// the tasters are compared with and types in what somebody wrote on paper; a
// taster reads in the lobby what they will be asked, and in the results how the
// group placed each wine. Filling it in is TastingTable.test.js.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));
vi.mock('./TastingShare', () => ({ default: () => null }));

const { default: TastingRoom } = await import('./TastingRoom');
const { default: TastingResults } = await import('./TastingResults');
const { default: TastingPrint } = await import('./TastingPrint');

const FIELDS = ['nose', 'acidity', 'body'];
const SHOWN = 'What you enter for a wine is shown to everyone in the tasting when the host reveals it.';
let view;
let session;
const renderRoom = () => render(
  <MemoryRouter>
    <TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={() => {}} />
  </MemoryRouter>,
);
const sent = (method = 'PATCH') => auth.apiFetch.mock.calls.filter(([, options]) => options?.method === method).map(([path, options]) => [path, JSON.parse(options.body)]);
const cardOf = (title) => screen.getByRole('heading', { name: title }).closest('.tasting-card');
const stepOf = (scope, field, step) => within(within(scope).getByRole('radiogroup', { name: field })).getAllByRole('radio')[step - 1];

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  view = tastingView();
  auth = { user: { id: 'u1', preferences: {} }, apiFetch: vi.fn(async () => answer({ tasting: view })) };
  session = { by: 'u1', guest: false, load: vi.fn(async () => answer({ tasting: view })), saveEntry: vi.fn(async (id, letter, fields) => answer({ entry: { letter, ...fields }, version: 5 })), saveRanking: vi.fn(), leave: vi.fn() };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('setting it up', () => {
  test('the host ticks the fields, which are saved whole and in order; the drill is there once there is one to go through', async () => {
    view = plannedHostView();
    auth.apiFetch.mockImplementation(async (path, options) => {
      view = { ...view, ...JSON.parse(options.body), version: view.version + 1 };
      return answer({ tasting: view });
    });
    renderRoom();
    const grid = await screen.findByRole('group', { name: 'Tasting grid' });
    const box = (name) => within(grid).queryByRole('checkbox', { name });
    expect(within(grid).getAllByRole('checkbox').map((one) => one.checked)).toEqual(Array(9).fill(false));
    // What the ticks are for is said before the first one is made.
    expect(within(grid).getByText(/^Tick what each taster assesses.*After the reveal everyone sees how the group placed each wine/)).toBeTruthy();
    expect(box('One field at a time, in a fixed order')).toBeNull();
    fireEvent.click(box('Tannin'));
    await waitFor(() => expect(box('One field at a time, in a fixed order')).toBeTruthy());
    fireEvent.click(box('Appearance'));
    fireEvent.click(box('One field at a time, in a fixed order'));
    await waitFor(() => expect(sent()).toHaveLength(3));
    expect(sent().map(([, body]) => body)).toEqual([{ gridFields: ['tannin'] }, { gridFields: ['appearance', 'tannin'] }, { drill: true }]);
    fireEvent.click(box('Tannin'));
    await waitFor(() => expect(sent().at(-1)[1]).toEqual({ gridFields: ['appearance'] }));
  });

  test('in a running tasting the host reads the fields and turns the drill off from the host tab; without a grid there is no card', async () => {
    const running = (over) => ({ ...plannedHostView(), status: 'running', can: { ...plannedHostView().can, arrange: false, start: false }, glasses: tastingView().glasses, ...over });
    view = running({ gridFields: FIELDS, drill: true });
    const page = renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    const card = await waitFor(() => cardOf('Tasting grid'));
    expect([...card.querySelectorAll('.tasting-tag')].map((tag) => tag.textContent)).toEqual(['Aroma / Nose', 'Acidity', 'Body']);
    expect(within(card).getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.click(within(card).getByRole('checkbox', { name: 'One field at a time, in a fixed order' }));
    await waitFor(() => expect(sent()).toEqual([['/api/tastings/tasting1', { drill: false }]]));
    page.unmount();

    view = running();
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    await screen.findByRole('heading', { name: 'The flight' });
    expect(screen.queryByRole('heading', { name: 'Tasting grid' })).toBeNull();
  });

  test('whoever comes to taste reads which fields they will be asked, invited or in the lobby', async () => {
    view = tastingView({ status: 'planned', glasses: null, gridFields: FIELDS });
    const lobby = renderRoom();
    expect([...(await screen.findByText('Tasting grid')).parentElement.querySelectorAll('.tasting-tag')].map((tag) => tag.textContent)).toEqual(['Aroma / Nose', 'Acidity', 'Body']);
    lobby.unmount();
    view = tastingView({ status: 'planned', glasses: null });
    renderRoom();
    await screen.findByRole('heading', { name: 'People' });
    expect(screen.queryByText('Tasting grid')).toBeNull();
    expect(screen.queryByText(SHOWN)).toBeNull();
  });

  test('the lobby says that the grid is shown to everyone too, whether the wines are scored or ranked', async () => {
    for (const lobbyView of [tastingView, rankedView]) {
      view = lobbyView({ status: 'planned', glasses: null, gridFields: FIELDS });
      const lobby = renderRoom();
      expect(await screen.findByText(SHOWN)).toBeTruthy();
      lobby.unmount();
    }
  });
});

describe('at the table again', () => {
  test('after a reload a glass opens at its first empty field, counting what the phone still holds of it', async () => {
    const my = { score: null, scale: '100', note: '', guess: null, grid: null };
    view = tastingView({ gridFields: FIELDS, drill: true, glasses: tastingView().glasses.map((g) => (g.letter === 'B' ? { ...g, my } : g)) });
    // Entered without a connection, and there is none yet.
    keepUnsent('u1', 'tasting1', 't-me', 'B', { grid: { nose: 'tar', acidity: 4 }, at: 5 });
    session.saveEntry.mockRejectedValue(new TypeError('Failed to fetch'));
    renderRoom();
    expect(await screen.findByText('Wine B')).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.tasting-grid-card h3').textContent).toBe('Body'));
    expect(within(document.querySelector('.tasting-grid-dots')).getByRole('button', { name: 'Body' }).getAttribute('aria-current')).toBe('step');
  });

  test('the return key leaves a line of the grid, so a phone puts its keyboard away and Next is in sight', async () => {
    view = tastingView({ gridFields: FIELDS, drill: true });
    renderRoom();
    const line = await screen.findByRole('textbox', { name: 'Aroma / Nose' });
    line.focus();
    fireEvent.change(line, { target: { value: 'tar' } });
    fireEvent.keyDown(line, { key: 'Enter' });
    expect(document.activeElement).not.toBe(line);
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'C', { grid: { nose: 'tar' } }));
  });
});

describe('what the tasters are compared with', () => {
  const reference = { levels: { acidity: { from: 4, to: 5, source: 'ai' }, body: { from: 1, to: 2, source: 'ai' } } };
  const planned = (over = {}) => plannedHostView({
    gridFields: FIELDS, flight: plannedHostView().flight.map((row, i) => ({ ...row, reference: [reference, null, null][i] })), ...over,
  });
  const openOf = async (wine) => {
    const row = (await screen.findByText(wine)).closest('li');
    return within(row).getByText('Tasting profile').closest('details');
  };

  test('the host sees the steps a wine\'s profile covers and whose they are, and sets another with a tap', async () => {
    view = planned();
    renderRoom();
    const first = await openOf('Brovia — Barolo Cannubi 2016');
    expect(first.querySelector('summary').textContent).toMatch(/Tasting profile AI-generated/);
    // It looks like the grid a taster fills in, and is none: nothing has to be entered here.
    expect(first.querySelector('summary').nextElementSibling.textContent).toBe('What the tasters\' answers are compared with after the reveal. You can leave it empty.');
    expect([...first.querySelectorAll('.tasting-grid-step--known')].map((one) => one.getAttribute('aria-label'))).toEqual(['4 medium+', '5 high', '1 light', '2 medium-']);
    expect(within(first).queryAllByRole('radio', { checked: true })).toEqual([]);
    // Words are written, not compared.
    expect(within(first).queryByRole('textbox')).toBeNull();
    auth.apiFetch.mockImplementation(async () => {
      view = { ...view, version: 6, flight: view.flight.map((row) => (row.id === 'w-a' ? { ...row, reference: { levels: { ...reference.levels, acidity: { from: 5, to: 5, source: 'host' } } } } : row)) };
      return answer({ tasting: view });
    });
    fireEvent.click(stepOf(first, 'Acidity', 5));
    await waitFor(() => expect(sent()).toEqual([['/api/tastings/tasting1/wines/w-a', { answer: { structure: { acidity: 5 } } }]]));
    // One step is theirs now; the other is still what the AI wrote, and is said to be.
    await waitFor(() => expect(first.querySelector('summary').textContent).toMatch(/Tasting profile AI-generated Host$/));
    // A tap on the step that is the whole of it leaves that level without any.
    fireEvent.click(stepOf(first, 'Acidity', 5));
    await waitFor(() => expect(sent().at(-1)[1]).toEqual({ answer: { structure: { acidity: null } } }));
  });

  test('a step that is only taken away makes nothing the host\'s', async () => {
    view = planned();
    auth.apiFetch.mockImplementation(() => new Promise(() => {}));
    renderRoom();
    const first = await openOf('Brovia — Barolo Cannubi 2016');
    fireEvent.click(stepOf(first, 'Body', 3));
    expect(first.querySelector('summary').textContent).toMatch(/AI-generated Host$/);
    fireEvent.click(stepOf(first, 'Body', 3));
    expect(first.querySelector('summary').textContent).toMatch(/AI-generated$/);
  });

  test('two steps set one right after the other both arrive, and one that did not get through is kept and said', async () => {
    view = planned();
    const first = deferred();
    auth.apiFetch.mockImplementationOnce(() => first.promise);
    renderRoom();
    const typed = await openOf('Tondonia — Rioja 2011');
    expect(typed.querySelector('.tasting-tag')).toBeNull();
    fireEvent.click(stepOf(typed, 'Acidity', 3));
    fireEvent.click(stepOf(typed, 'Body', 2));
    expect(within(typed).getAllByRole('radio', { checked: true })).toHaveLength(2);
    // One request at a time: the second waits for the first, and says both.
    expect(sent()).toEqual([['/api/tastings/tasting1/wines/w-c', { answer: { structure: { acidity: 3 } } }]]);
    auth.apiFetch.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
    await act(async () => { first.resolve(answer({ tasting: view })); });
    await waitFor(() => expect(sent().at(-1)[1]).toEqual({ answer: { structure: { acidity: 3, body: 2 } } }));
    expect(await within(typed).findByText(/Kept on this phone/)).toBeTruthy();
    expect(within(typed).getAllByRole('radio', { checked: true })).toHaveLength(2);
  });

  test('of a bottle somebody else brought, a wine that is revealed, or with no level asked, there is nothing to set', async () => {
    const rows = planned().flight;
    const { reference: none, ...theirs } = rows[2];
    view = planned({ status: 'running', bring: true, glasses: tastingView().glasses, flight: [rows[0], { ...rows[1], revealed: true, letter: 'A' }, { ...theirs, wine: null, broughtBy: 'Ben' }] });
    const page = renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    await screen.findByRole('heading', { name: 'The flight' });
    expect(within(cardOf('The flight')).getAllByText('Tasting profile')).toHaveLength(1);
    page.unmount();
    view = plannedHostView({ gridFields: ['nose'] });
    renderRoom();
    await screen.findByText('Brovia — Barolo Cannubi 2016');
    expect(screen.queryByText('Tasting profile')).toBeNull();
  });
});

describe('people without a phone', () => {
  const OLGA = { id: 't-olga', name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true };

  test('the host types a sheet\'s grid in with the same control, for that taster', async () => {
    const planned = plannedHostView();
    view = {
      ...planned, status: 'running', gridFields: FIELDS, can: { ...planned.can, arrange: false, start: false, reveal: true, score: true }, tasters: [...planned.tasters, OLGA],
      glasses: tastingView().glasses.map((g) => (g.revealed ? g : { ...g, my: null, scoredBy: [], paper: g.letter === 'B' ? [{ taster: 't-olga', score: null, scale: '100', note: '', grid: { nose: 'plums', acidity: 2, body: null } }] : [] })),
    };
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Olga' }));
    const glass = within(screen.getByRole('dialog')).getByRole('group', { name: 'Wine B' });
    expect(within(glass).getByRole('textbox', { name: 'Aroma / Nose' }).value).toBe('plums');
    expect(stepOf(glass, 'Acidity', 2).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(stepOf(glass, 'Body', 5));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'B', { grid: { body: 5 } }, expect.objectContaining({ forTaster: 't-olga' })));
  });

  test('a printed sheet has a line for each text and the boxes 1 to 5 for each level under every glass, and none without a grid', () => {
    vi.stubGlobal('print', vi.fn());
    const page = render(<TastingPrint tasting={tastingView({ gridFields: FIELDS, guessFields: [{ field: 'vintage', points: 10 }] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Print scoring sheets' }));
    const rows = [...document.querySelectorAll('.tasting-print-sheet tbody tr')];
    expect(rows).toHaveLength(6);
    const [letter, boxes] = rows[0].children;
    expect([letter.textContent, letter.rowSpan]).toEqual(['A', 2]);
    expect(boxes.textContent).toBe('Aroma / Nose:Acidity: low 12345 highBody: light 12345 full');
    // Across the whole sheet beside the letter, and under it a field for what is guessed, the score and the notes.
    const heads = [...document.querySelector('.tasting-print-sheet thead tr').children].map((head) => head.textContent);
    expect(heads).toEqual(['', 'Vintage', 'Score (50–100)', 'Notes']);
    expect([boxes.colSpan, rows[1].children.length]).toEqual([heads.length - 1, heads.length - 1]);
    page.unmount();
    render(<TastingPrint tasting={tastingView()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Print scoring sheets' }));
    expect(document.querySelectorAll('.tasting-print-sheet tbody tr')).toHaveLength(3);
  });

  test('a sheet to rank on says that the lines and the boxes are shown to everyone as well, and one without a grid what it always said', () => {
    vi.stubGlobal('print', vi.fn());
    const said = (over) => {
      const page = render(<TastingPrint tasting={rankedView(over)} />);
      fireEvent.click(screen.getByRole('button', { name: 'Print scoring sheets' }));
      const text = document.querySelector('.tasting-print').textContent;
      page.unmount();
      return ['Your ranking and notes are shown to everyone', SHOWN].map((sentence) => text.includes(sentence));
    };
    expect([said({ gridFields: FIELDS }), said({})]).toEqual([[true, true], [true, false]]);
  });
});

describe('the results', () => {
  const [revealed, ...hidden] = tastingView().glasses;
  const withGrid = (over = {}) => ({
    ...revealed,
    levels: { acidity: { counts: [0, 1, 0, 0, 2], answers: 3, average: 4, mine: 5 }, body: { counts: [0, 0, 0, 0, 0], answers: 0, average: null, mine: null } },
    reference: { levels: { acidity: { from: 4, to: 5, source: 'curator' }, body: null } },
    scores: revealed.scores.map((s) => ({ ...s, grid: s.taster === 't-ben' ? { nose: 'plums and tar', acidity: 2, body: null } : null })),
    ...over,
  });
  const show = (over) => render(<MemoryRouter><TastingResults tasting={tastingView({ gridFields: FIELDS, glasses: [withGrid(), ...hidden], ...over })} answers={null} /></MemoryRouter>);
  const structure = () => screen.queryByText('Structure')?.closest('details');

  test('a revealed wine shows the count on each step, the asker\'s step and the reference', () => {
    show();
    const strips = within(structure()).getAllByRole('img');
    expect(strips.map((strip) => strip.getAttribute('aria-label'))).toEqual([
      'Acidity. 1 low: 0, 2 medium-: 1, 3 medium: 0, 4 medium+: 0, 5 high: 2. You: 5 high. Group: 4. Tasting profile: 4 medium+ – 5 high',
      'Body. 1 light: 0, 2 medium-: 0, 3 medium: 0, 4 medium+: 0, 5 full: 0',
    ]);
    const cells = [...strips[0].querySelectorAll('.tasting-grid-cell')];
    expect(cells.map((cell) => [cell.textContent, cell.className.includes('--mine')])).toEqual([['', false], ['1', false], ['', false], ['', false], ['2', true]]);
    // Under the middle of the fourth cell, and from there to the end.
    expect(strips[0].querySelector('.tasting-grid-mean').style.left).toBe('70%');
    const bar = strips[0].querySelector('.tasting-grid-known span').style;
    expect([bar.left, bar.width]).toEqual(['60%', '40%']);
    expect(strips[1].querySelector('.tasting-grid-known')).toBeNull();
    expect(structure().querySelector('.tasting-grid-legend').textContent).toBe('YouGroupTasting profile Curator-verified');
    // It is something to compare with, and nobody is told that it is right.
    expect(document.body.textContent).not.toMatch(/correct|answer key|right answer/i);
  });

  test('who tasted alone is not compared with themselves: no group, and no count that reads as the level', () => {
    const alone = (answers) => ({
      counts: { ...tastingView().counts, tasters: 1 },
      glasses: [withGrid({ levels: { acidity: { counts: [0, 0, 0, 0, answers], answers, average: 5, mine: 5 }, body: { counts: [0, 0, 0, 0, 0], answers: 0, average: null, mine: null } } }), ...hidden],
    });
    const mine = show(alone(1));
    expect(structure().querySelector('.tasting-grid-legend').textContent).toBe('YouTasting profile Curator-verified');
    const [strip] = within(structure()).getAllByRole('img');
    expect(strip.getAttribute('aria-label')).toBe('Acidity. You: 5 high. Tasting profile: 4 medium+ – 5 high');
    expect([strip.querySelector('.tasting-grid-strip').textContent, strip.querySelector('.tasting-grid-mean'), strip.querySelectorAll('.tasting-grid-cell--mine').length]).toEqual(['', null, 1]);
    expect(structure().querySelector('.tasting-grid-level-word').textContent).toBe('5');
    mine.unmount();
    // The others were guests whose entries are deleted: what the group said stays.
    show(alone(3));
    expect(structure().querySelector('.tasting-grid-legend').textContent).toBe('YouGroupTasting profile Curator-verified');
  });

  test('where the host set a step beside what the AI wrote, each level says whose it is', () => {
    show({ glasses: [withGrid({ reference: { levels: { acidity: { from: 4, to: 5, source: 'ai' }, body: { from: 3, to: 3, source: 'host' } } } }), ...hidden] });
    expect(structure().querySelector('.tasting-grid-legend').textContent).toBe('YouGroupTasting profile AI-generated Host');
    const strips = within(structure()).getAllByRole('img');
    expect(strips.map((strip) => [...strip.querySelectorAll('.tasting-tag')].map((tag) => tag.textContent))).toEqual([['AI-generated'], ['Host']]);
    // What the picture shows is said to whoever does not see it.
    expect(strips.map((strip) => strip.getAttribute('aria-label').split('. ').at(-1))).toEqual(['Tasting profile, AI-generated: 4 medium+ – 5 high', 'Tasting profile, Host: 3 medium']);
  });

  test('each taster\'s own words and steps stand with their note', () => {
    show();
    const row = screen.getByText('Ben').closest('li');
    expect([...row.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextSibling.textContent])).toEqual([['Aroma / Nose', 'plums and tar'], ['Acidity', 'medium-']]);
    expect(screen.getByText('Hanna').closest('li').querySelector('dl')).toBeNull();
  });

  test('without a level to compare, or a grid at all, there is no word of either', () => {
    const { unmount } = show({ gridFields: ['nose'], glasses: [withGrid({ levels: undefined, reference: undefined }), ...hidden] });
    expect(structure()).toBeUndefined();
    unmount();
    show({ gridFields: [], glasses: tastingView().glasses });
    expect([structure(), document.querySelector('[class*="tasting-grid"]')]).toEqual([undefined, null]);
  });

  test('"How you compare" stays hidden until a field has three wines', () => {
    const none = { wines: 2, bias: null, off: null };
    const rows = (group, profile) => [{ field: 'acidity', group, profile }, { field: 'body', group: none, profile: none }];
    const { unmount } = show({ calibration: rows(none, none) });
    expect(screen.queryByText('How you compare')).toBeNull();
    unmount();

    const cells = () => [...cardOf('How you compare').querySelectorAll('tr')].map((tr) => [...tr.children].map((cell) => cell.textContent));
    const both = show({ calibration: rows({ wines: 3, bias: -0.67, off: 0.93 }, { wines: 3, bias: 0.5, off: 1 }) });
    expect(cells()).toEqual([['', 'Group', 'Tasting profile'], ['Acidity', '−0.7 ±0.9', '+0.5 ±1.0'], ['Body', '–', '–']]);
    expect(within(cardOf('How you compare')).getByText(/Minus means you placed the wines lower/)).toBeTruthy();
    both.unmount();
    // Nothing to say of the profiles: no column of dashes for them.
    show({ calibration: rows({ wines: 3, bias: 0, off: 0 }, none) });
    expect(cells()).toEqual([['', 'Group'], ['Acidity', '0.0 ±0.0'], ['Body', '–']]);
  });
});
