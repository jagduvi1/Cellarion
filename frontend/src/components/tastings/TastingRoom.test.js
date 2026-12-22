import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { tastingView, answer, memoryStorage } from './__fixtures__/tasting';

// One tasting on screen, stage by stage: what a blind taster sees at the
// table, the results once a wine is revealed, the host's setup and reveal,
// and what happens when the connection or the tasting goes away.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
// The flight's wine search has its own tests; here it is a text field.
vi.mock('../WinePicker', () => ({
  default: ({ onChange, placeholder }) => <input aria-label="wine search" placeholder={placeholder} onChange={(e) => onChange({ bottle: null, wine: null, vintage: '', wineName: e.target.value })} />,
}));

const { default: TastingRoom } = await import('./TastingRoom');

let view;
let session;
let onGone;
const renderRoom = () => render(
  <MemoryRouter>
    <TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={onGone} />
  </MemoryRouter>,
);
const hostView = (over = {}) => tastingView({
  me: { tasterId: 't-host', role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: true },
  can: { edit: true, arrange: false, addWines: true, invite: true, start: false, reveal: true, close: true, delete: true, score: true, respond: false, leave: false },
  tasters: tastingView().tasters.map((taster) => ({ ...taster, me: taster.id === 't-host' })),
  flight: [
    { id: 'w-a', bag: 1, flight: 1, wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' }, hasBottle: true, letter: 'A', revealed: true },
    { id: 'w-b', bag: 2, flight: 1, wine: { name: 'Chablis Les Clos', producer: 'Dauvissat', vintage: '2020' }, hasBottle: false, letter: 'B', revealed: false },
    { id: 'w-c', bag: 3, flight: 1, wine: { name: 'Rioja', producer: 'Tondonia', vintage: '2011' }, hasBottle: false, letter: 'C', revealed: false },
  ],
  glasses: tastingView().glasses.map((g) => (g.revealed ? g : {
    ...g,
    wine: g.letter === 'B' ? { name: 'Chablis Les Clos', producer: 'Dauvissat', vintage: '2020' } : { name: 'Rioja', producer: 'Tondonia', vintage: '2011' },
    scoredBy: g.letter === 'B' ? ['t-host', 't-me'] : [],
  })),
  join: { open: false, code: null },
  ...over,
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  view = tastingView();
  onGone = vi.fn();
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) };
  session = {
    guest: false,
    load: vi.fn(async () => answer({ tasting: view })),
    saveEntry: vi.fn(async (id, letter, fields) => answer({ entry: { letter, ...fields, scale: '100' }, version: view.version })),
    leave: vi.fn(async () => answer({ left: true })),
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a blind taster at the table', () => {
  test('opens on the first glass still to score, by its letter, and a hidden glass is not given the name of another', async () => {
    renderRoom();
    expect(await screen.findByText('Wine C')).toBeTruthy();
    expect(screen.getByText('3 of 3')).toBeTruthy();
    expect(screen.getByText('Served blind')).toBeTruthy();
    expect(screen.getByRole('slider')).toBeTruthy();
    // What a hidden wine is, the server keeps to itself (backend services/tastingView.test.js). What the page
    // can get wrong is which glass a name belongs to: glass A is revealed, and its name is not on glass C.
    expect(document.body.textContent).not.toMatch(/Barolo|Brovia/);
    fireEvent.click(screen.getByRole('button', { name: 'Wine A' }));
    await waitFor(() => expect(document.body.textContent).toMatch(/Barolo Cannubi/));
    fireEvent.click(screen.getByRole('button', { name: 'Wine C' }));
    await waitFor(() => expect(document.body.textContent).not.toMatch(/Barolo|Brovia/));
    // No host tab for a taster.
    expect(screen.queryByRole('tab', { name: 'Host' })).toBeNull();
  });

  test('a score is shown at once and sent by its letter', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    expect(screen.getByRole('button', { name: 'Type a score' }).textContent).toBe('85pts');
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 85, note: '' }), { timeout: 3000 });
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  test('a revealed glass is named, shows the group and the taster side by side, and takes no score', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Wine A' }));
    expect(screen.getByText('Brovia — Barolo Cannubi 2016')).toBeTruthy();
    expect(screen.getByText('Revealed. Scores are locked.')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
  });
});

describe('the results', () => {
  test('a revealed wine with the group\'s average, the taster against the group, and everybody\'s scores and notes', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    const row = screen.getByText('Brovia — Barolo Cannubi 2016').closest('li');
    expect(within(row).getByText('88')).toBeTruthy();
    expect(row.textContent).toContain('3 scores');
    expect(row.textContent).toContain('you 92');
    expect(row.textContent).toContain('4 above the group');
    expect(within(row).getByText('A bit closed')).toBeTruthy();
    expect(screen.getByText('2 wines not revealed yet: B, C')).toBeTruthy();
  });

  test('when everything is revealed the page opens on the results, and a member is asked once to save their notes', async () => {
    view = tastingView({ status: 'revealed', prompts: { notes: true, notesSaved: false }, can: { ...tastingView().can, score: false } });
    auth.apiFetch = vi.fn(async () => answer({ saved: true, journalEntries: ['j1'], bottlesRated: 0 }));
    renderRoom();
    expect(await screen.findByText('Save your notes to your cellar?')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Score' })).toBeNull();
    view = { ...view, version: 6, prompts: { notes: false, notesSaved: true } };
    fireEvent.click(screen.getByRole('button', { name: 'Save my notes' }));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/notes', expect.objectContaining({ body: JSON.stringify({ save: true }) })));
    expect(await screen.findByText('Saved to your journal.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Save your notes to your cellar?')).toBeNull());
  });

  test('a guest is told how long their scores are kept, and is never asked about a cellar', async () => {
    session.guest = true;
    view = tastingView({ status: 'closed', guestsDeletedAt: '2027-02-09T20:00:00.000Z', me: { ...tastingView().me, guest: true }, prompts: { notes: false, notesSaved: false } });
    renderRoom();
    expect(await screen.findByText(/You joined as a guest\. Your name and scores are deleted on/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create an account' })).toBeTruthy();
    expect(screen.queryByText('Save your notes to your cellar?')).toBeNull();
  });
});

describe('the host', () => {
  test('before the start: the setup, and the start waits for a wine', async () => {
    view = hostView({ status: 'planned', flight: [], glasses: null, counts: { wines: 0, flights: 0, tasters: 3, revealed: 0 }, can: { ...hostView().can, arrange: true, start: true, reveal: false, score: false } });
    renderRoom();
    expect(await screen.findByText('The evening')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start the tasting' }).disabled).toBe(true);
    expect(screen.getByText('Add at least one wine first.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Score' })).toBeNull();
  });

  test('a setting is saved the moment it is chosen', async () => {
    view = hostView({ status: 'planned', mode: 'open', glasses: null, can: { ...hostView().can, arrange: true, start: true, reveal: false, score: false } });
    auth.apiFetch = vi.fn(async () => answer({ tasting: { ...view, mode: 'blind', version: 6 } }));
    renderRoom();
    fireEvent.click(await screen.findByRole('radio', { name: /^Blind/ }));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ mode: 'blind' }) })));
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Blind/ }).checked).toBe(true));
  });

  test('a reveal names who has not scored yet, and happens only on yes', async () => {
    view = hostView();
    auth.apiFetch = vi.fn(async () => answer({ tasting: { ...view, version: 6 }, revealed: ['B', 'C'], complete: true }));
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    expect(screen.getByText('2 of 3 have scored')).toBeTruthy();
    expect(screen.getByText('Waiting for Ben')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
    expect(screen.getByText('B: not scored yet by Ben')).toBeTruthy();
    expect(screen.getByText('C: not scored yet by Hanna, Me, Ben')).toBeTruthy();
    expect(auth.apiFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/reveal', expect.objectContaining({ method: 'POST', body: JSON.stringify({ all: true }) })));
  });

  test('the host who holds the key sees which letter goes on which bottle', async () => {
    view = hostView();
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    const key = screen.getByText('The key').closest('.tasting-key');
    expect(key.textContent).toContain('B→Dauvissat — Chablis Les Clos 2020');
    expect(key.textContent).not.toContain('Barolo'); // revealed already
  });

  test('a refusal from the server is said on the page', async () => {
    view = hostView();
    auth.apiFetch = vi.fn(async () => answer({ error: 'This tasting is closed.', code: 'tasting_closed' }, 409));
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal wine B' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect((await screen.findByRole('alert')).textContent).toContain('This tasting is closed.');
  });
});

describe('when things go away', () => {
  test('a tasting that is not there for this person says so, with the way back', async () => {
    session.load = vi.fn(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
    renderRoom();
    expect(await screen.findByText(/not here any more/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /All tastings/ }).getAttribute('href')).toBe('/tastings');
  });

  test('a lost connection keeps the tasting on screen and says what happens to the scores', async () => {
    vi.useFakeTimers();
    renderRoom();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('Wine C')).toBeTruthy();
    session.load = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    expect(screen.getByText(/No connection\. What you enter is kept on this phone/)).toBeTruthy();
    expect(screen.getByText('Wine C')).toBeTruthy();
  });

  test('leaving asks first, then tells the page the person is gone', async () => {
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Leave this tasting' }));
    expect(session.leave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(onGone).toHaveBeenCalled());
    expect(session.leave).toHaveBeenCalledWith('tasting1');
  });
});
