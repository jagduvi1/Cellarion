import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { answer, memoryStorage, plannedHostView, tastingView } from './__fixtures__/tasting';
import { hiddenGlass, rankedView } from './__fixtures__/ranking';

// A tasting whose wines are ranked instead of scored, on screen: the order a
// taster gives a flight, the results by average rank, and what the host is
// offered while it is set up and while it runs.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({
  default: ({ onChange }) => <button type="button" onClick={() => onChange({ bottle: null, wine: 'w9', vintage: '', wineName: 'Late' })}>pick the late bottle</button>,
}));

const { default: TastingRoom } = await import('./TastingRoom');

let view;
let session;
const renderRoom = () => render(
  <MemoryRouter>
    <TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={() => {}} />
  </MemoryRouter>,
);
const panel = () => screen.getByRole('region', { name: /^Rank the flight/ });
/** The rows of the panel, top to bottom: the place, then the letter. */
const rows = () => within(panel()).getAllByRole('listitem').map((li) => [li.querySelector('.tasting-order-place').textContent, li.querySelector('strong').textContent]);
const button = (name) => screen.getByRole('button', { name });
const host = (over = {}) => rankedView({
  me: { ...tastingView().me, tasterId: 't-host', role: 'host', holdsKey: true },
  can: { ...plannedHostView().can, arrange: false, start: false, reveal: true, score: true },
  tasters: tastingView().tasters.map((taster) => ({ ...taster, me: taster.id === 't-host' })),
  flight: [],
  join: { open: false, code: null },
  ...over,
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  view = rankedView();
  auth = { user: { id: 'u1', preferences: {} }, apiFetch: vi.fn(async () => answer({ tasting: view })) };
  session = {
    by: 'u1',
    guest: false,
    load: vi.fn(async () => answer({ tasting: view })),
    saveEntry: vi.fn(async (id, letter, fields) => answer({ entry: { letter, score: null, rank: null, note: '', guess: null, ...fields, scale: '100' }, version: view.version })),
    saveRanking: vi.fn(async (id, flight, order) => answer({ ranking: { flight, order }, version: view.version })),
    leave: vi.fn(async () => answer({ left: true })),
  };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('at the table', () => {
  test('a glass takes no score: it says that it is not ranked yet, and the flight waits below it by letter', async () => {
    renderRoom();
    expect(await screen.findByText('Wine A')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Ranking' })).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('button', { name: /Type a score/ })).toBeNull();
    expect(rows()).toEqual([['–', 'A'], ['–', 'B'], ['–', 'C']]);
    expect(document.querySelector('.tasting-glass-rank').textContent).toContain('Not ranked yet');
    expect(session.saveRanking).not.toHaveBeenCalled();
    // Told before they enter anything, as where the wines are scored.
    expect(screen.getByText(/Your ranking and notes are shown to everyone in the tasting when the host reveals the flight/)).toBeTruthy();
  });

  test('one move ranks the whole flight, shows the place on the glass, and sends the order', async () => {
    renderRoom();
    await screen.findByText('Wine A');
    fireEvent.click(button('Wine C: Move up'));
    expect(rows()).toEqual([['1', 'A'], ['2', 'C'], ['3', 'B']]);
    fireEvent.click(button('Wine C: Move up'));
    expect(rows()).toEqual([['1', 'C'], ['2', 'A'], ['3', 'B']]);
    expect(document.querySelector('.tasting-glass-rank').textContent).toBe('Ranking2 of 3');
    // The letters say it too, for whoever does not see their colour.
    expect(button('Wine C, 1 of 3')).toBeTruthy();
    await waitFor(() => expect(session.saveRanking).toHaveBeenCalledWith('tasting1', 1, ['C', 'A', 'B']), { timeout: 3000 });
    expect(session.saveRanking).toHaveBeenCalledTimes(1);
    expect(await within(panel()).findByText('Saved')).toBeTruthy();
    expect(rows()).toEqual([['1', 'C'], ['2', 'A'], ['3', 'B']]);
  });

  test('an order that is right as it stands is ranked with one button, and can be cleared again', async () => {
    renderRoom();
    await screen.findByText('Wine A');
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    fireEvent.click(button('Rank them in this order'));
    expect(rows()).toEqual([['1', 'A'], ['2', 'B'], ['3', 'C']]);
    expect(screen.queryByRole('button', { name: 'Rank them in this order' })).toBeNull();
    fireEvent.click(button('Clear'));
    expect(rows()).toEqual([['–', 'A'], ['–', 'B'], ['–', 'C']]);
    await waitFor(() => expect(session.saveRanking).toHaveBeenLastCalledWith('tasting1', 1, []), { timeout: 3000 });
  });

  test('the ends of the order go no further, and the focus follows the wine that was moved', async () => {
    renderRoom();
    await screen.findByText('Wine A');
    expect(button('Wine A: Move up').disabled).toBe(true);
    expect(button('Wine C: Move down').disabled).toBe(true);
    fireEvent.click(button('Wine A: Move down'));
    expect(document.activeElement).toBe(button('Wine A: Move down'));
    // At the bottom it can only go up again.
    fireEvent.click(button('Wine A: Move down'));
    expect(rows().map(([, letter]) => letter)).toEqual(['B', 'C', 'A']);
    expect(document.activeElement).toBe(button('Wine A: Move up'));
  });

  test('only the flight of the glass on screen is ranked, by letter; a wine is named where the taster may know it', async () => {
    view = rankedView({
      mode: 'open', counts: { wines: 4, flights: 2, tasters: 3, revealed: 0 },
      glasses: [hiddenGlass('A'), hiddenGlass('B'), hiddenGlass('C', 2, 2), hiddenGlass('D', 2, 1)].map((g) => ({ ...g, wine: { name: `Wine called ${g.letter}`, producer: '', vintage: '2016' } })),
    });
    renderRoom();
    await screen.findByText('Wine A');
    expect(rows().map(([, letter]) => letter)).toEqual(['A', 'B']);
    expect(within(panel()).getByText('Wine called B 2016')).toBeTruthy();
    fireEvent.click(button('Wine C, 2 of 2'));
    expect(screen.getByRole('region', { name: 'Rank the flight · Flight 2' })).toBeTruthy();
    expect(rows()).toEqual([['1', 'D'], ['2', 'C']]);
  });

  test('whoever holds the key of a blind tasting ranks letters too: the names are on the key', async () => {
    const glasses = ['A', 'B'].map((letter) => hiddenGlass(letter, 1, null, { scoredBy: [], wine: { name: `Wine called ${letter}`, producer: '', vintage: '2016' } }));
    view = host({ glasses, counts: { wines: 2, flights: 1, tasters: 3, revealed: 0 } });
    renderRoom();
    await screen.findByText('Served blind');
    expect(document.body.textContent).not.toMatch(/called/);
    fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
    expect(screen.getByText('The key').parentElement.textContent).toMatch(/Wine called A 2016.*Wine called B 2016/);
  });

  test('in a blind tasting the panel names no wine', async () => {
    renderRoom();
    await screen.findByText('Wine A');
    expect(panel().textContent).not.toMatch(/Barolo|Brovia|called/);
  });

  test('a late bottle stands last without a place, and nothing is saved for the taster until they place it', async () => {
    view = rankedView({ glasses: [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 1), hiddenGlass('C')] });
    renderRoom();
    // The glass that still wants a place is the one the page opens on.
    expect(await screen.findByText('Wine C')).toBeTruthy();
    expect(rows()).toEqual([['1', 'B'], ['2', 'A'], ['–', 'C']]);
    expect(session.saveRanking).not.toHaveBeenCalled();
    fireEvent.click(button('Wine C: Move up'));
    await waitFor(() => expect(session.saveRanking).toHaveBeenCalledWith('tasting1', 1, ['B', 'C', 'A']), { timeout: 3000 });
  });

  test('moving two wines that are placed does not place the late bottle with them: the order waits, and says for what', async () => {
    view = rankedView({ glasses: [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 1), hiddenGlass('C')] });
    renderRoom();
    await screen.findByText('Wine C');
    // Second of the two they have placed, not of the three there are.
    expect(button('Wine A, 2 of 2')).toBeTruthy();
    expect(screen.queryByText('Place every wine of the flight to save your order.')).toBeNull();
    fireEvent.click(button('Wine A: Move up'));
    expect(rows()).toEqual([['1', 'A'], ['2', 'B'], ['–', 'C']]);
    expect(within(panel()).getByText('Place every wine of the flight to save your order.')).toBeTruthy();
    // Longer than an order waits before it is sent.
    await new Promise((resolve) => { setTimeout(resolve, 1200); });
    expect(session.saveRanking).not.toHaveBeenCalled();
    fireEvent.click(button('Wine C: Move up'));
    expect(screen.queryByText('Place every wine of the flight to save your order.')).toBeNull();
    await waitFor(() => expect(session.saveRanking).toHaveBeenCalledWith('tasting1', 1, ['A', 'C', 'B']), { timeout: 3000 });
    expect(session.saveRanking).toHaveBeenCalledTimes(1);
  });

  test('of two late bottles, placing one leaves the other open', async () => {
    const late = [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 1), hiddenGlass('C'), hiddenGlass('D')];
    view = rankedView({ glasses: late, counts: { wines: 4, flights: 1, tasters: 3, revealed: 0 } });
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(button('Wine D: Move up'));
    expect(rows()).toEqual([['1', 'B'], ['2', 'A'], ['3', 'D'], ['–', 'C']]);
    // A wine moved down past the one that is open puts that one above it: it has a place now.
    fireEvent.click(button('Wine D: Move down'));
    expect(rows()).toEqual([['1', 'B'], ['2', 'A'], ['3', 'C'], ['4', 'D']]);
  });

  test('a move is spoken with the place the wine now has, also when the same place comes again', async () => {
    renderRoom();
    await screen.findByText('Wine A');
    const spoken = () => within(panel()).getAllByRole('status').map((el) => el.textContent);
    fireEvent.click(button('Wine C: Move up'));
    expect(spoken()).toContain('Wine C, 2 of 3');
    fireEvent.click(button('Wine C: Move up'));
    expect(spoken()).toContain('Wine C, 1 of 3');
    fireEvent.click(button('Clear'));
    expect(spoken().join()).not.toContain('Wine C');
  });

  test('a button that goes once it is pressed leaves the focus in the list, not on the page', async () => {
    renderRoom();
    await screen.findByText('Wine A');
    button('Rank them in this order').focus();
    fireEvent.click(button('Rank them in this order'));
    expect(document.activeElement).toBe(button('Wine A: Move down'));
    button('Clear').focus();
    fireEvent.click(button('Clear'));
    expect(document.activeElement).toBe(button('Wine A: Move down'));
  });

  test('a flight of one wine, which cannot be moved, hands the focus to the button that is left', async () => {
    view = rankedView({ glasses: [hiddenGlass('A')], counts: { wines: 1, flights: 1, tasters: 3, revealed: 0 } });
    renderRoom();
    await screen.findByText('Wine A');
    fireEvent.click(button('Rank them in this order'));
    expect(document.activeElement).toBe(button('Clear'));
  });

  test('a button pressed in the very moment it is drawn hands the focus on as well', async () => {
    view = rankedView({ glasses: [hiddenGlass('A')], counts: { wines: 1, flights: 1, tasters: 3, revealed: 0 } });
    // As soon as the row is on the page, before React has run the effects of the render that drew it.
    const pressed = new Promise((resolve) => {
      const drawn = new MutationObserver(() => {
        const asIs = screen.queryByRole('button', { name: 'Rank them in this order' });
        if (!asIs) return;
        drawn.disconnect();
        asIs.click();
        resolve();
      });
      drawn.observe(document.body, { childList: true, subtree: true });
    });
    renderRoom();
    await pressed;
    expect(await screen.findByRole('button', { name: 'Clear' })).toBe(document.activeElement);
  });

  test('a note saved for a wine leaves its place on screen', async () => {
    view = rankedView({ glasses: [hiddenGlass('A', 1, 2), hiddenGlass('B', 1, 1)] });
    session.saveEntry = vi.fn(async (id, letter, fields) => answer({ entry: { letter, score: null, scale: '100', guess: null, rank: 2, ...fields }, version: 5 }));
    renderRoom();
    await screen.findByText('Wine A');
    const note = screen.getByRole('textbox', { name: 'Your note' });
    fireEvent.change(note, { target: { value: 'tar' } });
    fireEvent.blur(note);
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'A', { note: 'tar' }));
    await waitFor(() => expect(screen.getAllByText('Saved').length).toBeGreaterThan(0));
    expect(rows()).toEqual([['1', 'B'], ['2', 'A']]);
  });
});

describe('the results', () => {
  const result = (over) => ({ count: 3, spread: 0.8, mostDivisive: false, myDelta: null, ...over });
  const wine = (name) => ({ name, producer: '', vintage: '', wineId: null });
  const revealed = (over = {}) => rankedView({
    status: 'revealed',
    can: { ...tastingView().can, score: false },
    prompts: { notes: true, notesSaved: false },
    glasses: [
      hiddenGlass('A', 1, 3, { revealed: true, wine: wine('Alfa'), askDrunk: true, result: result({ average: 2.4, low: 1, high: 3, rank: 2, myDelta: 0.6 }),
        scores: [{ taster: 't-host', score: null, rank: 1, note: '' }, { taster: 't-me', score: null, rank: 3, note: 'closed' }, { taster: 't-ben', score: null, rank: null, note: 'no idea' }] }),
      hiddenGlass('B', 1, 1, { revealed: true, wine: wine('Bravo'), result: result({ average: 1.8, low: 1, high: 3, rank: 1, myDelta: -0.8 }),
        scores: [{ taster: 't-host', score: null, rank: 3, note: '' }, { taster: 't-me', score: null, rank: 1, note: '' }] }),
      hiddenGlass('C', 1, 2, { revealed: true, wine: wine('Charlie'), result: result({ average: 2.4, low: 2, high: 3, rank: 2, myDelta: -0.4 }), scores: [] }),
    ],
    ...over,
  });
  const row = (name) => screen.getByText(name, { selector: '.tasting-ranked-wine' }).closest('li.tasting-ranked');
  // In the list: the picture of the result, which says the same, comes with code of its own, sooner or later.
  const averages = (text) => screen.findByText(text, { selector: '.tasting-ranked-average' });

  test('the lowest average rank comes first, in words, and closer to first than the group reads as above it', async () => {
    view = revealed();
    renderRoom();
    expect(await averages('Average rank 1.8')).toBeTruthy();
    expect([...document.querySelectorAll('li.tasting-ranked .tasting-ranked-wine')].map((el) => el.textContent)).toEqual(['Bravo', 'Alfa', 'Charlie']);
    expect(row('Bravo').querySelector('.tasting-ranked-mine').textContent).toBe('you 1 · 0.8 above the group');
    expect(row('Alfa').querySelector('.tasting-ranked-mine').textContent).toBe('you 3 · 0.6 below the group');
    expect(document.querySelector('.tasting-ranking').textContent).not.toMatch(/\bscores?\b/i);
    // Everybody's place, and a dash for whoever only wrote a note.
    expect([...row('Alfa').querySelectorAll('.tasting-ranked-score')].map((el) => el.textContent)).toEqual(['1 of 3', '3 of 3', '–']);
  });

  test('the line runs from first place to last: a dot for each rank, first on the left', async () => {
    view = revealed();
    renderRoom();
    await averages('Average rank 1.8');
    const line = row('Alfa').querySelector('.tasting-spread');
    expect([...line.querySelectorAll('.tasting-spread-dot')].map((dot) => dot.style.left)).toEqual(['0%', '100%']);
    expect(parseFloat(line.querySelector('.tasting-spread-mean').style.left)).toBeCloseTo(70);
    expect(row('Alfa').querySelector('.tasting-score-ends').textContent).toBe('13');
  });

  test('a place is one among the wines that taster ranked, and a wine that fewer ranked says so', async () => {
    // Hanna and Ben placed the late bottle; the taster had ranked the three before it came, and did not.
    const scored = (h, me, ben) => [['t-host', h], ['t-me', me], ['t-ben', ben]].filter(([, rank]) => rank).map(([taster, rank]) => ({ taster, score: null, rank, note: '' }));
    const four = (letter, mine, name, scores, figures) => hiddenGlass(letter, 1, mine, { revealed: true, wine: wine(name), scores, result: result(figures) });
    view = revealed({
      counts: { wines: 4, flights: 1, tasters: 3, revealed: 4 },
      glasses: [
        four('A', 2, 'Alfa', scored(2, 2, 2), { average: 2, rank: 2, myDelta: 0 }),
        four('B', 1, 'Bravo', scored(3, 1, 3), { average: 2.33, rank: 3, myDelta: -1.33 }),
        four('C', 3, 'Charlie', scored(4, 3, 4), { average: 3.67, rank: 4, myDelta: -0.67 }),
        four('D', null, 'Late', scored(1, null, 1), { average: 1, count: 2, rank: 1, myDelta: null }),
      ],
    });
    renderRoom();
    await averages('Average rank 3.67');
    const places = (name) => [...row(name).querySelectorAll('.tasting-ranked-score')].map((el) => el.textContent);
    expect(places('Charlie')).toEqual(['4 of 4', '3 of 3', '4 of 4']);
    expect(places('Late')).toEqual(['1 of 4', '1 of 4']);
    expect(row('Late').querySelector('.tasting-ranked-mine').textContent).toBe('Ranked by 2 of 3');
    expect(row('Charlie').querySelector('.tasting-ranked-mine').textContent).toBe('you 3 · 0.67 above the group');
  });

  test('a guest reads that what they entered is deleted, not only scores they never gave', async () => {
    view = revealed({ me: { ...tastingView().me, guest: true } });
    renderRoom();
    expect(await screen.findByText(/^You joined as a guest\. Your name and what you entered are deleted 30 days after the tasting closes\./)).toBeTruthy();
    fireEvent.click(button('Leave this tasting'));
    expect(screen.getByText(/^You are taken out of the tasting, and what you entered for each wine is deleted\./)).toBeTruthy();
  });

  test('"save your notes" promises no rating, since a rank is none', async () => {
    view = revealed();
    renderRoom();
    expect(await screen.findByText('Your ranks and notes go into your journal as one entry. Nothing is saved unless you say so.')).toBeTruthy();
    expect(screen.queryByText(/your score onto your own bottles/)).toBeNull();
  });

  test('with several flights each has its own first place, and the rows say which flight they are of', async () => {
    const { glasses } = revealed();
    view = revealed({ counts: { wines: 4, flights: 2, tasters: 3, revealed: 4 }, glasses: [...glasses, hiddenGlass('D', 2, 1, { revealed: true, wine: wine('Delta'), result: result({ average: 1, low: 1, high: 1, rank: 1, myDelta: 0 }), scores: [] })] });
    renderRoom();
    await averages('Average rank 1.8');
    expect([...document.querySelectorAll('li.tasting-ranked .tasting-ranked-wine')].map((el) => el.textContent)).toEqual(['Bravo', 'Alfa', 'Charlie', 'Delta']);
    expect(within(row('Delta')).getByText('Flight 2')).toBeTruthy();
    expect(row('Delta').querySelector('.count').textContent).toBe('1');
  });
});

describe('the host', () => {
  test('chooses scores or ranking, and a tasting that is ranked asks for no scale and is never revealed after each wine', async () => {
    view = plannedHostView({ method: 'score', revealStep: 'end' });
    renderRoom();
    const judged = (await screen.findByText('How it is judged')).closest('fieldset');
    expect(within(judged).getByRole('button', { name: 'Scores' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Scale')).toBeTruthy();
    expect(button('After each wine')).toBeTruthy();

    view = plannedHostView({ method: 'rank', version: 6 });
    fireEvent.click(within(judged).getByRole('button', { name: 'Ranking' }));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ method: 'rank' }) })));
    expect(screen.queryByText('Scale')).toBeNull();
    expect(screen.queryByText('Each taster may score on the scale they are used to')).toBeNull();
    expect(screen.queryByRole('button', { name: 'After each wine' })).toBeNull();
    expect(button('After each flight')).toBeTruthy();
  });

  test('is offered whole flights to reveal, never one wine of one, and reads who has not ranked', async () => {
    view = host({
      counts: { wines: 4, flights: 2, tasters: 3, revealed: 0 }, revealStep: 'flight',
      glasses: [hiddenGlass('A'), hiddenGlass('B'), hiddenGlass('C', 2), hiddenGlass('D', 2)].map((g) => ({ ...g, scoredBy: ['t-host', 't-me'] })),
    });
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    expect(screen.queryByRole('button', { name: /^Reveal wine/ })).toBeNull();
    expect(button('Reveal all wines')).toBeTruthy();
    fireEvent.click(button('Reveal flight 1'));
    expect(screen.getByText('A: Waiting for Ben')).toBeTruthy();
    fireEvent.click(button('Reveal'));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/reveal', expect.objectContaining({ body: JSON.stringify({ flight: 1 }) })));
  });

  test('reads how many are done with a wine in words that are not those of a place', async () => {
    view = host({ glasses: ['A', 'B', 'C'].map((letter) => ({ ...hiddenGlass(letter, 1, 1), scoredBy: ['t-host', 't-me'] })) });
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    expect(screen.getAllByText('2 of 3 done')).toHaveLength(3);
    expect(screen.queryByText('2 of 3')).toBeNull();
  });

  test('can reveal a flight of one wine', async () => {
    view = host({ glasses: [{ ...hiddenGlass('A'), scoredBy: [] }], counts: { wines: 1, flights: 1, tasters: 3, revealed: 0 } });
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    fireEvent.click(button('Reveal all wines'));
    fireEvent.click(button('Reveal'));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/reveal', expect.objectContaining({ body: JSON.stringify({ all: true }) })));
  });

  test('a late bottle joins the last flight that is still hidden, not one whose ranking is final', async () => {
    const flightRow = (id, flight, revealed) => ({ id, bag: 1, flight, wine: { name: id, producer: '', vintage: '' }, hasBottle: false, letter: 'A', revealed });
    view = host({
      counts: { wines: 2, flights: 2, tasters: 3, revealed: 1 },
      flight: [flightRow('w1', 1, false), flightRow('w2', 2, true)],
      glasses: [{ ...hiddenGlass('A'), scoredBy: [] }, hiddenGlass('B', 2, null, { revealed: true, wine: { name: 'w2', producer: '', vintage: '' }, result: { average: null, count: 0, spread: null, low: null, high: null, rank: null, mostDivisive: false, myDelta: null }, scores: [] })],
    });
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    fireEvent.click(button('pick the late bottle'));
    // A wine of the registry, which holds no vintage: it goes with the year they give it.
    fireEvent.change(screen.getByLabelText('Vintage'), { target: { value: '2016' } });
    fireEvent.click(button('Add Wine'));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/wines', expect.objectContaining({ body: JSON.stringify({ wines: [{ wineId: 'w9', vintage: '2016', flight: 1 }], shown: { status: view.status, mode: view.mode } }) })));
  });
});

test('before the start the lobby says that the wines are ranked, not on which scale they are scored', async () => {
  view = rankedView({ status: 'planned', glasses: null, can: { ...tastingView().can, score: false } });
  renderRoom();
  expect(await screen.findByText(/You put the wines of each flight in order, best first/)).toBeTruthy();
  expect(screen.queryByText(/Scored on/)).toBeNull();
});
