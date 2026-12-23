import { useRef, useState } from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { answer, memoryStorage, plannedHostView, tastingView } from './__fixtures__/tasting';
import { rankedView } from './__fixtures__/ranking';

// Flavours around the table: what a taster reads before they give any, where the
// field stands on a glass, with a grid and one field at a time too, what is
// offered in it, and what the results, a printed sheet and the host's own form
// for somebody's sheet say of them. The field itself is FlavourPick.test.js, the
// lines of a revealed wine FlavourLines.test.js.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));
vi.mock('./TastingShare', () => ({ default: () => null }));

const { default: TastingRoom } = await import('./TastingRoom');
const { default: TastingTable } = await import('./TastingTable');
const { default: TastingResults } = await import('./TastingResults');
const { default: TastingPrint } = await import('./TastingPrint');

const SHOWN = 'What you enter for a wine is shown to everyone in the tasting when the host reveals it.';
const ASKED = 'The tasters name the flavours of each wine';
const words = (...names) => names.map((name) => ({ name }));
const [REVEALED, ...HIDDEN] = tastingView().glasses;
const TOLD = {
  tasters: 3, group: [{ name: 'cherry', count: 2, mine: true }], mine: [{ name: 'Cherries', count: 2 }],
  profile: { source: 'ai', lang: 'en', words: [{ name: 'dark cherry', count: 2, mine: true }] },
};
/** Glass A as everyone reads it after its reveal: Ben found cherry and wet stone, I found cherries. */
const told = (over = {}) => ({
  ...REVEALED, my: { ...REVEALED.my, flavours: words('Cherries') }, flavours: TOLD,
  scores: REVEALED.scores.map((s) => ({ ...s, flavours: { 't-me': words('Cherries'), 't-ben': words('cherry', 'wet stone') }[s.taster] || [] })), ...over,
});
const flavoured = (over = {}) => tastingView({ flavourMode: 'free', glasses: [told(), ...HIDDEN], ...over });

let view;
let session;
const renderRoom = () => render(
  <MemoryRouter><TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={() => {}} /></MemoryRouter>,
);
const field = () => screen.queryByRole('combobox', { name: 'Add a flavour' });
const chosen = () => [...document.querySelectorAll('.tasting-chosen li')].map((li) => li.textContent);
const quick = () => [...document.querySelectorAll('.tasting-flavours .tasting-chip')].map((chip) => chip.textContent);
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  view = flavoured();
  auth = { user: { id: 'u1', preferences: {} }, apiFetch: vi.fn(async () => answer({ tasting: view })) };
  session = {
    by: 'u1', guest: false, load: vi.fn(async () => answer({ tasting: view })), leave: vi.fn(),
    saveEntry: vi.fn(async (id, letter, { flavours, ...fields }) => answer({ entry: { letter, score: null, note: '', scale: '100', ...fields, flavours: words(...(flavours || [])) }, version: 5 })),
    flavourWords: vi.fn(async () => answer({ lang: 'en', words: words('cherry', 'chalk') })), vocabulary: vi.fn(),
  };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('before the first glass', () => {
  test('whoever comes to taste reads that they will name flavours, and that everyone is shown what they enter', async () => {
    for (const lobbyView of [tastingView, rankedView]) {
      view = lobbyView({ status: 'planned', glasses: null, flavourMode: 'free' });
      const lobby = renderRoom();
      expect(await screen.findByText(ASKED)).toBeTruthy();
      expect(screen.getByText(SHOWN)).toBeTruthy();
      lobby.unmount();
    }
    // Once, also beside a grid.
    view = tastingView({ status: 'planned', glasses: null, flavourMode: 'free', gridFields: ['nose'] });
    const both = renderRoom();
    await screen.findByText(ASKED);
    expect(screen.getAllByText(SHOWN)).toHaveLength(1);
    both.unmount();
    view = tastingView({ status: 'planned', glasses: null });
    renderRoom();
    await screen.findByRole('heading', { name: 'People' });
    expect([screen.queryByText(ASKED), screen.queryByText(SHOWN)]).toEqual([null, null]);
  });

  test('a printed sheet has a line for the flavours under every glass, also beside a grid, and one to rank on says that they are shown too', () => {
    vi.stubGlobal('print', vi.fn());
    const print = (tasting) => {
      const page = render(<TastingPrint tasting={tasting} />);
      fireEvent.click(screen.getByRole('button', { name: 'Print scoring sheets' }));
      const said = [[...document.querySelectorAll('.tasting-print-sheet tbody tr')].map((row) => row.textContent), document.querySelector('.tasting-print').textContent.includes(SHOWN)];
      page.unmount();
      return said;
    };
    expect(print(flavoured())).toEqual([['A', 'Flavours:', 'B', 'Flavours:', 'C', 'Flavours:'], true]);
    expect(print(flavoured({ gridFields: ['nose'] }))[0].slice(0, 2)).toEqual(['A', 'Aroma / Nose:Flavours:']);
    expect(print(rankedView({ flavourMode: 'free' }))[1]).toBe(true);
    expect(print(tastingView())[0]).toEqual(['A', 'B', 'C']);
  });
});

describe('at the table', () => {
  let edits;
  /** The table with entries that are kept as they are made, as hooks/useTastingEntries does. `mine`: { C: { flavours, … } }. */
  function Table({ tasting, mine = {} }) {
    const [held, setHeld] = useState(mine);
    const typed = useRef({});
    const entries = {
      flavourTextOf: (letter) => typed.current[letter] || '', keepFlavourText: (letter, text) => { typed.current[letter] = text; },
      entryOf: (letter) => ({ score: null, note: '', guess: null, grid: null, scale: '100', flavours: [], ...tasting.glasses.find((g) => g.letter === letter)?.my, ...held[letter] }),
      edit: (letter, patch) => { edits.push([letter, patch]); setHeld((now) => ({ ...now, [letter]: { ...now[letter], ...patch } })); },
      stateOf: () => 'empty', rankingOf: () => ({ order: [], rest: ['B', 'C'], state: 'empty' }), flush: vi.fn(async () => {}),
    };
    return <TastingTable tasting={tasting} entries={entries} flavourWords={{ lang: 'en', words: words('cherry blossom') }} onShowResults={() => {}} />;
  }
  const show = (tasting, mine) => render(<Table tasting={tasting} mine={mine} />);
  const letter = () => document.querySelector('.tasting-glass-letter').textContent;
  const order = (...selectors) => {
    const places = selectors.map((selector) => document.querySelector(selector));
    return places.every((place, i) => place && (!i || before(places[i - 1], place)));
  };
  beforeEach(() => { edits = []; });

  test('they stand between the score and the note; beside a grid they follow it, before what is guessed', () => {
    const plain = show(flavoured({ guessFields: [{ field: 'vintage', points: 10 }] }));
    expect(order('.tasting-score', '.tasting-flavours', '.tasting-note', '.tasting-guess')).toBe(true);
    plain.unmount();
    const gridded = show(flavoured({ gridFields: ['nose', 'acidity'], guessFields: [{ field: 'vintage', points: 10 }] }));
    expect(order('.tasting-grid', '.tasting-flavours', '.tasting-guess', '.tasting-score', '.tasting-note')).toBe(true);
    gridded.unmount();
    show(tastingView());
    expect(document.querySelector('.tasting-flavours')).toBeNull();
  });

  test('a word goes to the glass on screen, also one still being typed when the taster moves on', () => {
    show(flavoured());
    expect(letter()).toBe('Wine C');
    act(() => { field().focus(); });
    fireEvent.change(field(), { target: { value: 'tar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Previous wine' }));
    expect([letter(), field().value, chosen()]).toEqual(['Wine B', '', []]);
    expect(edits).toEqual([['C', { flavours: words('tar') }]]);
    // There it is one tap: a word of their own.
    expect(quick()).toEqual(['Cherries', 'tar']);
    fireEvent.click(screen.getByRole('button', { name: 'tar' }));
    expect(edits.at(-1)).toEqual(['B', { flavours: words('tar') }]);
  });

  test('offered are the taster\'s own words, the ones of the wines that are revealed, and the registry\'s: of no hidden glass and no profile', () => {
    // As no server would send it: a word somebody gave a glass that is still hidden.
    const [b, c] = HIDDEN;
    show(flavoured({ glasses: [told(), { ...b, scores: [{ taster: 't-ben', flavours: words('charcoal') }] }, c] }), { B: { flavours: words('chalk') } });
    fireEvent.change(field(), { target: { value: 'ch' } });
    expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual(['Cherries', 'chalk', 'cherry blossom', 'Add “ch” as typed']);
    fireEvent.change(field(), { target: { value: 'we' } });
    expect(screen.getAllByRole('option')[0].textContent).toBe('wet stone');
    fireEvent.change(field(), { target: { value: 'dark' } });
    expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual(['Add “dark” as typed']);
  });

  test('one field at a time they have a card of their own after the grid, which stays while words are added', () => {
    show(flavoured({ drill: true, gridFields: ['nose'], guessFields: [{ field: 'vintage', points: 10 }] }), { B: { flavours: words('plum') }, C: { grid: { nose: 'roses' } } });
    const name = () => document.querySelector('.tasting-grid-card h3').textContent;
    const dots = () => [...document.querySelectorAll('.tasting-grid-dot')].map((dot) => [dot.getAttribute('aria-label'), dot.className.includes('--done')]);
    fireEvent.click(screen.getByRole('button', { name: 'Next wine' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Wine C' }).at(-1));
    expect([letter(), name(), dots()]).toEqual(['Wine C', 'Flavours', [['Aroma / Nose', true], ['Flavours', false], ['Vintage', false], ['Your score', false]]]);
    // A tap that not every browser gives the focus to.
    fireEvent.click(screen.getByRole('button', { name: 'Cherries' }));
    expect([name(), chosen()]).toEqual(['Flavours', ['Cherries']]);
    act(() => { field().focus(); });
    fireEvent.change(field(), { target: { value: 'tar' } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect([name(), edits.at(-1)]).toEqual(['Vintage', ['C', { flavours: words('Cherries', 'tar') }]]);
    expect(dots()[1]).toEqual(['Flavours', true]);
  });

  test('a ranking says of the flavours what its own sentence does not, before the first field', () => {
    const page = show(rankedView({ flavourMode: 'free' }));
    expect(before(screen.getByText(SHOWN), document.querySelector('.tasting-flavours'))).toBe(true);
    page.unmount();
    // Where scores are given the sentence by the note says it already.
    show(flavoured());
    expect(screen.getAllByText(SHOWN)).toHaveLength(1);
  });

  test('a glass that has words and no score is still to do', () => {
    show(flavoured({ glasses: [told(), { ...HIDDEN[0], my: { score: null, scale: '100', note: '', flavours: words('tar') } }, HIDDEN[1]] }));
    expect(letter()).toBe('Wine B');
    expect(screen.queryByRole('button', { name: 'Wine B, scored' })).toBeNull();
  });

  test('a revealed glass shows the taster their own words, and has no field', () => {
    const page = show(flavoured());
    fireEvent.click(screen.getByRole('button', { name: 'Wine A, revealed' }));
    expect(document.querySelector('.tasting-flavours-mine').textContent).toBe('Flavours: Cherries');
    expect(field()).toBeNull();
    page.unmount();
    show(flavoured({ glasses: [told({ my: null }), ...HIDDEN] }));
    fireEvent.click(screen.getByRole('button', { name: 'Wine A, revealed' }));
    expect(document.querySelector('.tasting-flavours-mine')).toBeNull();
  });
});

describe('on the page of the tasting', () => {
  test('the words offered are asked for once somebody has joined a tasting that names flavours, and a word that is given is sent', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    await waitFor(() => expect(session.flavourWords).toHaveBeenCalledTimes(1));
    fireEvent.change(field(), { target: { value: 'chal' } });
    const row = await screen.findByRole('option', { name: 'chalk' });
    fireEvent.click(row);
    expect(chosen()).toEqual(['chalk']);
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'C', { flavours: ['chalk'], flavoursShown: ['chalk'] }), { timeout: 3000 });
    // Answered with, they are shown as they are stored.
    expect(chosen()).toEqual(['chalk']);
  });

  test('a text that can be no flavour is still in the field of its glass, and marked, after another glass and another tab', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    const text = 'lite rök och våt sten';
    const read = () => [document.querySelector('.tasting-glass-letter').textContent, field().value, field().getAttribute('aria-invalid')];
    act(() => { field().focus(); });
    fireEvent.change(field(), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Previous wine' }));
    expect(read()).toEqual(['Wine B', '', null]);
    fireEvent.click(screen.getByRole('button', { name: 'Next wine' }));
    expect(read()).toEqual(['Wine C', text, 'true']);
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Score' }));
    fireEvent.click(screen.getByRole('button', { name: 'Wine C' }));
    expect(read()).toEqual(['Wine C', text, 'true']);
    // It is no word of the glass, and was sent to nobody.
    expect([chosen(), session.saveEntry.mock.calls]).toEqual([[], []]);
  });

  test('a word given while the phone does not show the ones told to an assistant is added to them, and all of them are shown', async () => {
    let stored = ['cherry', 'tar'];
    session.saveEntry = vi.fn(async (id, letter, { flavours, flavoursShown }) => {
      stored = [...stored.filter((name) => !flavoursShown.includes(name)), ...flavours];
      return answer({ entry: { letter, score: null, note: '', scale: '100', flavours: words(...stored) }, version: 5 });
    });
    renderRoom();
    await screen.findByText('Wine C');
    expect(chosen()).toEqual([]);
    fireEvent.change(field(), { target: { value: 'leather' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    await waitFor(() => expect(chosen()).toEqual(['cherry', 'tar', 'leather']), { timeout: 3000 });
    // Now it has had them all, so one that is taken away here goes.
    fireEvent.click(screen.getByRole('button', { name: 'Remove cherry' }));
    await waitFor(() => expect(stored).toEqual(['tar', 'leather']), { timeout: 3000 });
  });

  test('without the list a word can be typed all the same', async () => {
    session.flavourWords.mockRejectedValue(new TypeError('Failed to fetch'));
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.change(field(), { target: { value: 'våt ull' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(chosen()).toEqual(['våt ull']);
  });

  test('a tasting without flavours, and somebody who is only invited, asks for no list', async () => {
    for (const other of [tastingView(), tastingView({ status: 'planned', glasses: null, flavourMode: 'free', me: { ...tastingView().me, state: 'invited' } })]) {
      view = other;
      const page = renderRoom();
      await screen.findByText('Friday flight');
      page.unmount();
    }
    expect(session.flavourWords).not.toHaveBeenCalled();
  });

  test('the host types the words of a sheet in with the same field, for that taster, and is offered that taster\'s own', async () => {
    const OLGA = { id: 't-olga', name: 'Olga', role: 'taster', state: 'joined', guest: true, me: false, paper: true };
    const planned = plannedHostView();
    const paper = { B: words('plum'), C: [] };
    view = {
      ...planned, status: 'running', flavourMode: 'free', can: { ...planned.can, arrange: false, start: false, reveal: true, score: true }, tasters: [...planned.tasters, OLGA],
      glasses: [told({ my: { score: 80, scale: '100', note: '', flavours: words('word of the host') } }), ...HIDDEN.map((g) => ({
        ...g, my: null, scoredBy: [], paper: [{ taster: 't-olga', score: null, scale: '100', note: '', flavours: paper[g.letter] }],
      }))],
    };
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Olga' }));
    const glass = (letter) => within(screen.getByRole('dialog')).getByRole('group', { name: `Wine ${letter}` });
    expect(within(glass('B')).getByRole('button', { name: 'Remove plum' })).toBeTruthy();
    expect([...glass('C').querySelectorAll('.tasting-chip')].map((chip) => chip.textContent)).toEqual(['plum']);
    fireEvent.click(within(glass('C')).getByRole('button', { name: 'plum' }));
    const typing = within(glass('B')).getByRole('combobox');
    act(() => { typing.focus(); });
    fireEvent.change(typing, { target: { value: 'wet dog' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledTimes(2));
    expect(session.saveEntry.mock.calls.map(([, letter, fields, options]) => [letter, fields, options.forTaster]).sort())
      .toEqual([['B', { flavours: ['plum', 'wet dog'], flavoursShown: ['plum', 'wet dog'] }, 't-olga'], ['C', { flavours: ['plum'], flavoursShown: ['plum'] }, 't-olga']]);

    // What can be no flavour is not lost with the sheet: it stands in its field, marked, when the sheet is opened again.
    fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
    fireEvent.change(within(glass('C')).getByRole('combobox'), { target: { value: 'like wet dog and old books' } });
    fireEvent.blur(within(glass('C')).getByRole('combobox'));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(screen.getByRole('button', { name: 'Olga' }));
    expect(['B', 'C'].map((letter) => within(glass(letter)).getByRole('combobox')).map((input) => [input.value, input.getAttribute('aria-invalid')])).toEqual([['', null], ['like wet dog and old books', 'true']]);
  });
});

describe('the results', () => {
  const show = (tasting) => render(<MemoryRouter><TastingResults tasting={tasting} answers={null} /></MemoryRouter>);

  test('the group\'s words stand under the wine, the rest with everyone\'s scores and notes, each taster\'s own by their note', () => {
    show(flavoured());
    const row = screen.getByText('Brovia — Barolo Cannubi 2016').closest('li');
    const all = row.querySelector('details');
    expect(row.querySelector('.tasting-flavours-glance').textContent).toBe('Flavours: cherry');
    expect(before(row.querySelector('.tasting-ranked-mine'), row.querySelector('.tasting-flavours-glance'))).toBe(true);
    expect(all.contains(row.querySelector('.tasting-flavours-glance'))).toBe(false);
    expect([...all.querySelectorAll('.tasting-flavours-told dt')].map((dt) => dt.textContent.trim())).toEqual(['Group', 'You', 'Tasting profile AI-generated']);
    expect([...all.querySelectorAll('li')].map((li) => [li.querySelector('.tasting-ranked-who').textContent, li.querySelector('.tasting-ranked-flavours')?.textContent])).toEqual([['Hanna', undefined], ['Me', 'Cherries'], ['Ben', 'cherry, wet stone']]);
  });

  test('without flavours there is no word of them', () => {
    show(tastingView());
    expect(document.querySelector('[class*="flavour"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/Flavours/);
  });

  test('the question before saving to the journal names the flavours, which go along with the notes', () => {
    const answers = { notes: vi.fn(), bottle: vi.fn() };
    render(<MemoryRouter><TastingResults tasting={flavoured({ prompts: { notes: true, notesSaved: false } })} answers={answers} /></MemoryRouter>);
    expect(screen.getByText('Save your notes to your cellar?').parentElement.textContent).toMatch(/notes, with the flavours and the tasting grid if you filled them in, go into your journal/);
  });
});
