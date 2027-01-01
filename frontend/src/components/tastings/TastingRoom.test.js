import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { tastingView, answer, memoryStorage, deferred } from './__fixtures__/tasting';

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
const { GUEST, countUnsent, forgetAccountsUnsent, forgetUnsent, keepUnsent, readUnsent } = await import('../../utils/tastingStore');
const { announceSignOut } = await import('../../utils/signedOut');
const { resetBackToCloseForTests } = await import('../../utils/useBackToClose');

let view;
let session;
let onGone;
let onSeatGone;
const renderRoom = (props) => render(
  <MemoryRouter>
    <TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={onGone} onSeatGone={onSeatGone} {...props} />
  </MemoryRouter>,
);
// The server for a poll: the whole tasting, or "nothing moved" for a screen that holds the version it has.
const serve = async (id, { version } = {}) => (version === view.version ? answer({ unchanged: true, version }) : answer({ tasting: view }));
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const readout = () => screen.getByRole('button', { name: /Type a score$/ });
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
  onSeatGone = vi.fn();
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) };
  session = {
    by: 'u1',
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
    fireEvent.click(screen.getByRole('button', { name: 'Wine A, revealed' }));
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
    expect(readout().textContent).toBe('85pts');
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 85 }), { timeout: 3000 });
    expect(await screen.findByText('Saved')).toBeTruthy();
  });

  test('a revealed glass is named, shows the group and the taster side by side, and takes no score', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Wine A, revealed' }));
    expect(screen.getByText('Brovia — Barolo Cannubi 2016')).toBeTruthy();
    expect(screen.getByText('Revealed. Scores are locked.')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
  });
});

describe('the results', () => {
  test('a revealed wine with the group\'s average, the taster against the group, and everybody\'s scores and notes', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('tab', { name: 'Results 1' }));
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
    auth.user = null;
    view = tastingView({ status: 'closed', guestsDeletedAt: '2027-02-09T20:00:00.000Z', me: { ...tastingView().me, guest: true }, prompts: { notes: false, notesSaved: false } });
    renderRoom();
    expect(await screen.findByText(/You joined as a guest\. Your name and what you entered are deleted on/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Create an account' })).toBeTruthy();
    expect(screen.queryByText('Save your notes to your cellar?')).toBeNull();
  });
});

describe('each taster brings a bottle', () => {
  const mine = { id: 'my-1', letter: null, wine: { name: 'Gran Reserva', producer: 'Tondonia', vintage: '2011' }, answer: {} };
  const canBring = { ...tastingView().can, bring: true };

  test('the lobby asks a taster for theirs, and an invited member only once they have joined', async () => {
    view = tastingView({ bring: true, keyHolder: 'bringers', status: 'planned', glasses: null, can: { ...canBring, score: false } });
    const first = renderRoom();
    expect(await screen.findByRole('heading', { name: 'Your bottle' })).toBeTruthy();
    expect(screen.getByLabelText('wine search')).toBeTruthy();
    first.unmount();
    view = { ...view, me: { ...view.me, state: 'invited' }, can: { ...view.can, bring: false, respond: true } };
    renderRoom();
    expect(await screen.findByText('Hanna invites you to this tasting.')).toBeTruthy();
    expect(screen.queryByText('Your bottle')).toBeNull();
  });

  test('an invitation says that there is a bottle to bring, and one to a tasting where there is none does not', async () => {
    const invited = { me: { ...tastingView().me, state: 'invited' }, can: { ...tastingView().can, score: false, respond: true } };
    view = tastingView({ bring: true, keyHolder: 'bringers', status: 'planned', glasses: null, ...invited });
    const first = renderRoom();
    await screen.findByText('Hanna invites you to this tasting.');
    expect(screen.getByText('Each taster brings a bottle')).toBeTruthy();
    first.unmount();
    view = tastingView({ status: 'planned', glasses: null, ...invited });
    renderRoom();
    await screen.findByText('Hanna invites you to this tasting.');
    expect(screen.queryByText('Each taster brings a bottle')).toBeNull();
  });

  test('in the lobby a long name without a space breaks, so the list of people stays on a phone', async () => {
    const name = 'Wolfeschlegelsteinhausenbergerdorffmaier';
    view = tastingView({ status: 'planned', glasses: null, tasters: tastingView().tasters.map((one) => (one.id === 't-ben' ? { ...one, name } : one)) });
    renderRoom();
    const people = (await screen.findByRole('heading', { name: 'People' })).nextElementSibling;
    expect([people.textContent, people.className]).toEqual([`Hanna, Me, ${name}`, 'tasting-breaks']);
  });

  test('whoever has joined finds themselves among the people, by the name the others read, also as the first', async () => {
    const me = tastingView().tasters.filter((one) => one.id === 't-me').map((one) => ({ ...one, name: 'Nora' }));
    view = tastingView({ status: 'planned', glasses: null, tasters: [...tastingView().tasters.filter((one) => one.role === 'host'), ...me] });
    renderRoom();
    const people = (await screen.findByRole('heading', { name: 'People' })).nextElementSibling;
    expect([people.textContent, people.querySelector('strong').textContent]).toEqual(['Hanna, Nora', 'Nora']);
  });

  test('the lobby says what there will be to guess, and nothing of it to a helper who holds the key', async () => {
    const asked = { status: 'planned', glasses: null, guessFields: [{ field: 'grape', points: 10 }, { field: 'vintage', points: 10 }] };
    view = tastingView(asked);
    const first = renderRoom();
    expect(await screen.findByText('Your guess: Grape, Vintage')).toBeTruthy();
    first.unmount();
    for (const over of [{ ...asked, mode: 'double_blind', keyHolder: 'helper', me: { ...tastingView().me, role: 'helper' } }, { ...asked, guessFields: [] }]) {
      view = tastingView(over);
      const shown = renderRoom();
      await screen.findByRole('heading', { name: 'People' });
      expect(screen.queryByText(/^Your guess/)).toBeNull();
      shown.unmount();
    }
  });

  test('the lobby has no heading over wines nobody has put in yet: it counts them', async () => {
    const counts = { wines: 0, flights: 0, tasters: 3, revealed: 0 };
    for (const mode of ['semi_blind', 'open']) {
      view = tastingView({ bring: true, mode, keyHolder: mode === 'open' ? 'host' : 'bringers', status: 'planned', glasses: null, flight: [], counts });
      const shown = renderRoom();
      expect(await screen.findByText('0 wines')).toBeTruthy();
      expect(screen.queryByText(/^The wines, in no particular order$|^The flight$/)).toBeNull();
      shown.unmount();
    }
  });

  test('a bottle sent from a lobby that has not heard of the start is not added, and the page looks again at once: there is the table', async () => {
    view = tastingView({ bring: true, keyHolder: 'bringers', myWines: [], status: 'planned', glasses: null, can: { ...tastingView().can, bring: true, score: false } });
    session.bringWines = vi.fn(async () => {
      // The host has started meanwhile.
      view = tastingView({ bring: true, keyHolder: 'bringers', myWines: [], version: 6, can: { ...tastingView().can, bring: true } });
      return answer({ error: 'The tasting changed while you were working. Look again, then try once more.', code: 'tasting_changed' }, 409);
    });
    renderRoom();
    fireEvent.change(await screen.findByLabelText('wine search'), { target: { value: 'Rioja' } });
    fireEvent.click(screen.getByRole('button', { name: /as typed$/ }));
    expect(await screen.findByText('Wine C')).toBeTruthy();
    expect(session.bringWines).toHaveBeenCalledWith('tasting1', [{ name: 'Rioja' }], { status: 'planned', mode: 'blind' });
    expect(session.load).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toContain('The tasting changed while you were working');
  });

  test('at the table their letter stands above the glass, and their own glass is named', async () => {
    view = tastingView({ bring: true, keyHolder: 'bringers', can: canBring, myWines: [{ ...mine, letter: 'C' }] });
    view.glasses[2] = { ...view.glasses[2], wine: mine.wine };
    renderRoom();
    expect(await screen.findByText('Bag your bottle and write C on it.')).toBeTruthy();
    expect(screen.getByText('Wine C').closest('.tasting-table').textContent).toContain('Tondonia — Gran Reserva 2011');
  });

  test('the results say who brought a revealed wine, where one is named', async () => {
    view = tastingView({ bring: true, keyHolder: 'bringers', can: canBring });
    view.glasses[0] = { ...view.glasses[0], broughtBy: 'Ben' };
    view.glasses[1] = { ...view.glasses[0], letter: 'B', broughtBy: null };
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Results 1' }));
    expect(screen.getAllByText(/^Brought by/).map((line) => line.textContent)).toEqual(['Brought by Ben']);
  });

  test('the host of a semi-blind one is asked which wine a glass is like everyone, from the line-up, which says of none whose it is', async () => {
    const guessFields = [{ field: 'wine', points: 10 }, { field: 'vintage', points: 10 }];
    session.vocabulary = vi.fn(async () => answer({ countries: [], regions: [], grapes: [] }));
    const lineup = [{ id: 'pick-a', wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' } }, { id: 'pick-b', wine: { name: 'Rioja', producer: 'Tondonia', vintage: '2011' } }];
    const offered = async () => [...(await screen.findByLabelText('Which wine')).options].map((option) => [option.value, option.textContent]);
    const everyones = [['', '–'], ['pick-a', 'Brovia — Barolo Cannubi 2016'], ['pick-b', 'Tondonia — Rioja 2011']];

    view = hostView({ mode: 'semi_blind', bring: true, keyHolder: 'bringers', guessFields, lineup });
    view.flight = [view.flight[0], { revealed: false, letter: null, wine: null, broughtBy: 'Ben' }];
    const first = renderRoom();
    expect(await offered()).toEqual(everyones);
    expect(screen.getByLabelText('Vintage')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Which wine'), { target: { value: 'pick-b' } });
    expect(screen.getByLabelText('Which wine').value).toBe('pick-b');
    first.unmount();

    view = tastingView({ mode: 'semi_blind', bring: true, keyHolder: 'bringers', guessFields, flight: lineup });
    renderRoom();
    expect(await offered()).toEqual(everyones);
  });

  test('at a semi-blind table everyone who matches the glasses reads the list of the wines, the host of a bring tasting and a host with the key too', async () => {
    const lineup = [{ wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' }, letters: ['A'] }, { wine: { name: 'Rioja', producer: 'Tondonia', vintage: '2011' } }];
    const listed = async () => {
      const list = (await screen.findByText('The wines, in no particular order')).closest('details');
      return within(list).getAllByRole('listitem').map((li) => li.textContent);
    };
    for (const seen of [
      hostView({ mode: 'semi_blind', bring: true, keyHolder: 'bringers', me: { ...hostView().me, holdsKey: false }, lineup, flight: [{ revealed: false, letter: null, wine: null, broughtBy: 'Ben' }] }),
      hostView({ mode: 'semi_blind', lineup }),
      tastingView({ mode: 'semi_blind', flight: lineup }),
    ]) {
      view = seen;
      const shown = renderRoom();
      // A wine that is revealed says which glass it was, and nobody is named beside one that is not.
      expect(await listed()).toEqual(['A Brovia — Barolo Cannubi 2016', 'Tondonia — Rioja 2011']);
      shown.unmount();
    }
  });

  test('when the host shows the prices with the results in, whoever brought a wine can still say what it cost, and reads that everyone may be shown it', async () => {
    const done = tastingView().glasses.map((g) => ({ ...tastingView().glasses[0], letter: g.letter }));
    view = tastingView({ bring: true, keyHolder: 'bringers', status: 'revealed', showPrices: true, currency: 'SEK', can: { ...canBring, bring: false, score: false }, glasses: done, myWines: [{ ...mine, letter: 'B', answer: { country: null, region: null, appellation: '', grapes: [], producer: '', vintage: '', price: null, currency: null } }] });
    session.answerForWine = vi.fn(async () => answer({ tasting: { ...view, version: 6 } }));
    renderRoom();
    const card = (await screen.findByRole('heading', { name: 'Your bottle' })).closest('section');
    const price = within(card).getByLabelText('Price (SEK)');
    expect(within(card).getByText('Everyone in the tasting may be shown this price with the results.').id).toBe(price.getAttribute('aria-describedby'));
    act(() => { price.focus(); });
    fireEvent.change(price, { target: { value: '450' } });
    await act(async () => { price.blur(); });
    expect(session.answerForWine).toHaveBeenCalledWith('tasting1', 'my-1', { price: 450 });
  });

  test('with the prices not shown, or the tasting closed, nothing is asked below the results', async () => {
    const done = tastingView().glasses.map((g) => ({ ...tastingView().glasses[0], letter: g.letter }));
    for (const over of [{ status: 'revealed' }, { status: 'closed', showPrices: true, currency: 'SEK' }]) {
      view = tastingView({ bring: true, keyHolder: 'bringers', can: { ...canBring, bring: false, score: false }, glasses: done, myWines: [{ ...mine, letter: 'B' }], ...over });
      const shown = renderRoom();
      expect(await screen.findAllByText('Everyone\'s scores and notes')).toHaveLength(3);
      expect(screen.queryByText('Your bottle')).toBeNull();
      shown.unmount();
    }
  });

  test('leaving says what goes with the taster, a bottle they were bringing included', async () => {
    view = tastingView({ bring: true, keyHolder: 'bringers', status: 'planned', glasses: null, can: { ...canBring, score: false } });
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Leave this tasting' }));
    expect(screen.getByText(/^You are taken out of the tasting, and what you entered for each wine is deleted\. Before the start, a bottle you were bringing/)).toBeTruthy();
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
    expect(screen.getByText('2 of 3 done')).toBeTruthy();
    expect(screen.getByText('Waiting for Ben')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal all wines' }));
    expect(screen.getByText('B: not scored yet by Ben')).toBeTruthy();
    expect(screen.getByText('C: not scored yet by Hanna, Me, Ben')).toBeTruthy();
    expect(auth.apiFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    await waitFor(() => expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/reveal', expect.objectContaining({ method: 'POST', body: JSON.stringify({ all: true }) })));
  });

  describe('is told who is not done as the server has it when they ask, not as it was at the last poll', () => {
    const done = (letter, who) => { view = { ...view, version: view.version + 1, glasses: view.glasses.map((g) => (g.letter === letter ? { ...g, scoredBy: who } : g)) }; };
    const press = async (name, role = 'button') => { fireEvent.click(screen.getByRole(role, { name })); };
    beforeEach(() => {
      vi.useFakeTimers();
      view = hostView();
      session.load = vi.fn(serve);
      session.saveEntry = vi.fn(async (id, letter, fields) => {
        done(letter, [...view.glasses.find((g) => g.letter === letter).scoredBy, 't-host']);
        return answer({ entry: { letter, note: '', guess: null, ...fields, scale: '100' }, version: view.version });
      });
    });

    test('opening the host\'s side sends the host\'s own score and then looks', async () => {
      renderRoom();
      await tick(0);
      await press('Higher');
      await press('Host', 'tab');
      await tick(0);
      expect(session.saveEntry).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Waiting for Me, Ben')).toBeTruthy();
    });

    test.each([['Reveal all wines', 'Reveal'], ['Close the tasting', 'Close it']])('the question of "%s" is there at once, and its list follows by itself', async (asked, yes) => {
      renderRoom();
      await tick(0);
      await press('Host', 'tab');
      await tick(0);
      // Two are done since, and the next poll is seconds away.
      done('C', ['t-host', 't-ben']);
      await press(asked);
      expect(screen.getByText('C: not scored yet by Hanna, Me, Ben')).toBeTruthy();
      await tick(0);
      expect(screen.getByText('C: not scored yet by Me')).toBeTruthy();
      expect(screen.getByRole('button', { name: yes }).disabled).toBe(false);
    });

    test('without a connection the question stands and can be answered', async () => {
      auth.apiFetch = vi.fn(async () => answer({ tasting: { ...view, version: 99 } }));
      renderRoom();
      await tick(0);
      await press('Host', 'tab');
      await tick(0);
      session.load.mockImplementation(async () => { throw new TypeError('Failed to fetch'); });
      await press('Reveal all wines');
      await tick(0);
      expect(screen.getByText('C: not scored yet by Hanna, Me, Ben')).toBeTruthy();
      await press('Reveal');
      await tick(0);
      expect(auth.apiFetch).toHaveBeenCalledWith('/api/tastings/tasting1/reveal', expect.objectContaining({ method: 'POST' }));
    });

    test('a reveal that got through with its answer lost, asked for again, does not turn into one of the next wine', async () => {
      view = hostView({ revealStep: 'wine' });
      auth.apiFetch = vi.fn(async (path, options) => {
        const { letters } = JSON.parse(options.body);
        view = { ...view, version: view.version + 1, glasses: view.glasses.map((g) => (letters.includes(g.letter) ? { ...tastingView().glasses[0], letter: g.letter } : g)) };
        throw new TypeError('Failed to fetch');
      });
      renderRoom();
      await tick(0);
      await press('Host', 'tab');
      await tick(0);
      await press('Reveal wine B');
      await tick(0);
      await press('Reveal');
      await tick(0);
      // The page has not heard, and offers it again.
      await press('Reveal wine B');
      expect(screen.getByRole('dialog', { name: 'Reveal wine B' })).toBeTruthy();
      await tick(0);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('button', { name: 'Reveal wine C' })).toBeTruthy();
      expect(auth.apiFetch).toHaveBeenCalledTimes(1);
    });

    test('a closed tasting is asked about once more when the host turns to their side, where its cost is settled, and by no clock', async () => {
      view = hostView({ status: 'closed', can: { ...hostView().can, reveal: false, close: false } });
      renderRoom();
      await tick(0);
      session.load.mockClear();
      await tick(60000);
      expect(session.load).not.toHaveBeenCalled();
      await press('Host', 'tab');
      await tick(60000);
      expect(session.load).toHaveBeenCalledTimes(1);
    });
  });

  test('the host who holds the key sees which letter goes on which bottle', async () => {
    view = hostView();
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    const key = screen.getByText('The key').closest('.tasting-key');
    expect(key.textContent).toContain('BDauvissat — Chablis Les Clos 2020');
    expect(key.textContent).not.toContain('Barolo'); // revealed already
  });

  test('a helper with the key finds it folded above the glasses, and no other name of a hidden wine on the page they score on', async () => {
    const helper = { ...tastingView().me, role: 'helper', holdsKey: true };
    view = tastingView({ mode: 'double_blind', keyHolder: 'helper', me: helper, glasses: hostView().glasses });
    renderRoom();
    const key = (await screen.findByText('The key')).closest('details');
    expect(key.open).toBe(false);
    expect(within(key).getAllByRole('listitem', { hidden: true }).map((li) => li.textContent)).toEqual(['BDauvissat — Chablis Les Clos 2020', 'CTondonia — Rioja 2011']);
    const besideTheKey = () => {
      const page = document.body.cloneNode(true);
      [...page.querySelectorAll('details')].find((one) => one.textContent.startsWith('The key')).remove();
      return page.textContent;
    };
    for (const letter of ['B', 'C']) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^Wine ${letter}`) }));
      expect(screen.getByText('Served blind')).toBeTruthy();
      expect(besideTheKey()).not.toMatch(/Dauvissat|Chablis|Tondonia|Rioja/);
    }
  });

  test('the card of a helper who turns bag numbers into letters stays open: it names no wine', async () => {
    view = tastingView({ mode: 'double_blind', keyHolder: 'split', me: { ...tastingView().me, role: 'helper' }, card: [{ bag: 1, letter: 'B' }] });
    renderRoom();
    expect((await screen.findByRole('heading', { name: 'Your card' })).closest('details')).toBeNull();
  });

  test('can delete the tasting at every stage after the start too, from the foot of their side, and only on a yes', async () => {
    const calls = () => auth.apiFetch.mock.calls.filter(([, options]) => options && options.method === 'DELETE').map(([url]) => url);
    auth.apiFetch = vi.fn(async (url, options = {}) => (options.method === 'DELETE' ? answer({ deleted: true }) : answer({ tasting: view })));
    for (const status of ['running', 'closed']) {
      view = hostView(status === 'running' ? {} : { status, can: { ...hostView().can, edit: false, addWines: false, invite: false, reveal: false, close: false, score: false } });
      const shown = renderRoom();
      const hosts = await screen.findByRole('tab', { name: 'Host' });
      // A closed tasting opens on its results, just after it is drawn: that has to be over before the host turns to their side.
      await act(async () => {});
      fireEvent.click(hosts);
      expect([status, hosts.getAttribute('aria-selected')]).toEqual([status, 'true']);
      fireEvent.click(screen.getByRole('button', { name: 'Delete this tasting' }));
      expect(screen.getByText('The tasting and everything in it is deleted for everyone. Bottles in your cellar are not touched.')).toBeTruthy();
      expect(onGone).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
      expect(calls()).toEqual(['/api/tastings/tasting1']);
      shown.unmount();
      onGone.mockClear();
      auth.apiFetch.mockClear();
    }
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

describe('nothing typed for one glass lands on another', () => {
  test('a score still being typed when the taster moves on goes to the glass it was typed for', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(readout());
    fireEvent.change(screen.getByRole('textbox', { name: 'Your score' }), { target: { value: '92' } });
    // On to another glass with the field still open, as a swipe leaves it.
    fireEvent.click(screen.getByRole('button', { name: 'Wine B, scored' }));
    expect(screen.getByText('Wine B')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Your score' })).toBeNull();
    expect(readout().textContent).toBe('87pts');
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 92 }));
    expect(session.saveEntry.mock.calls.filter(([, letter]) => letter === 'B')).toEqual([]);
  });

  test('a year or a price half typed for one glass is not in the fields of the next, and is saved for neither', async () => {
    vi.useFakeTimers();
    view = tastingView({ guessFields: [{ field: 'vintage', points: 10 }, { field: 'price', points: 10 }], currency: 'SEK' });
    session.load = vi.fn(serve);
    session.vocabulary = vi.fn(async () => answer({ countries: [], regions: [], grapes: [] }));
    renderRoom();
    await tick(0);
    expect(screen.getByText('Wine C')).toBeTruthy();
    // Half a year and a number that is none: the fields keep them to themselves.
    fireEvent.change(screen.getByLabelText('Vintage'), { target: { value: '201' } });
    fireEvent.change(screen.getByLabelText('Price (SEK)'), { target: { value: '1.2.3' } });
    expect(screen.getByLabelText('Vintage').value).toBe('201');

    fireEvent.click(screen.getByRole('button', { name: 'Wine B, scored' }));
    expect(screen.getByText('Wine B')).toBeTruthy();
    expect(screen.getByLabelText('Vintage').value).toBe('');
    expect(screen.getByLabelText('Price (SEK)').value).toBe('');
    await tick(3000);
    expect(session.saveEntry).not.toHaveBeenCalled();
  });

  test('a year typed with two figures is the whole year of the glass it was typed for', async () => {
    view = tastingView({ guessFields: [{ field: 'vintage', points: 10 }] });
    session.vocabulary = vi.fn(async () => answer({ countries: [], regions: [], grapes: [] }));
    renderRoom();
    await screen.findByText('Wine C');
    screen.getByLabelText('Vintage').focus();
    fireEvent.change(screen.getByLabelText('Vintage'), { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Wine B, scored' }));
    expect(screen.getByLabelText('Vintage').value).toBe('');
    await waitFor(() => expect(session.saveEntry).toHaveBeenCalled());
    expect(session.saveEntry.mock.calls.map(([, letter, fields]) => [letter, fields.guess.vintage])).toEqual([['C', '2018']]);
  });

  test('a wine taken out ahead of the taster\'s glass leaves them on their glass', async () => {
    vi.useFakeTimers();
    view = tastingView({ glasses: [...tastingView().glasses, { letter: 'D', flight: 1, revealed: false, wine: null, my: null }] });
    session.load = vi.fn(serve);
    renderRoom();
    await tick(0);
    expect(screen.getByText('Wine C')).toBeTruthy();
    view = { ...view, version: 6, glasses: view.glasses.filter((g) => g.letter !== 'B') };
    await tick(4100);
    expect(screen.queryByRole('button', { name: /^Wine B/ })).toBeNull();
    expect(screen.getByText('Wine C')).toBeTruthy();
    expect(screen.getByText('2 of 3')).toBeTruthy();
  });
});

describe('on a phone, where a page is longer than the screen', () => {
  let scrollTo;
  beforeEach(() => {
    vi.useFakeTimers();
    scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    session.load = vi.fn(serve);
  });
  const moveOn = async (next) => { view = { ...next, version: view.version + 1 }; await tick(20000); };
  const lobby = () => tastingView({ status: 'planned', glasses: null, can: { ...tastingView().can, score: false } });
  const over = (status) => tastingView({ status, can: { ...tastingView().can, score: false } });

  test('a scroll that starts on the slider sends nothing, and keeps nothing on the phone', async () => {
    renderRoom();
    await tick(0);
    for (const [glass, shown] of [['Wine C', '–pts'], ['Wine B, scored', '87pts']]) {
      fireEvent.click(screen.getByRole('button', { name: glass }));
      const slider = screen.getByRole('slider');
      fireEvent.pointerDown(slider);
      fireEvent.change(slider, { target: { value: '64' } });
      fireEvent.pointerCancel(slider);
      fireEvent.touchEnd(slider);
      await tick(3000);
      expect(readout().textContent).toBe(shown);
    }
    expect(session.saveEntry).not.toHaveBeenCalled();
    expect(countUnsent('u1')).toBe(0);
  });

  test('the start and the reveal open at the top, for who waited in the lobby too; opening a page and closing the tasting move nobody', async () => {
    view = lobby();
    renderRoom();
    await tick(0);
    expect(scrollTo).not.toHaveBeenCalled();
    await moveOn(tastingView());
    expect(screen.getByText('Wine C')).toBeTruthy();
    expect(scrollTo.mock.calls).toEqual([[0, 0]]);
    // Something else moved, not the stage.
    await moveOn(tastingView({ place: 'At home' }));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    await moveOn(over('revealed'));
    expect(scrollTo).toHaveBeenCalledTimes(2);
    await moveOn(over('closed'));
    expect(screen.getByText('Closed')).toBeTruthy();
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  const settled = (status, can) => hostView({
    status,
    glasses: hostView().glasses.map((g) => ({ ...tastingView().glasses[0], letter: g.letter })),
    can: { ...hostView().can, reveal: false, score: false, addWines: false, ...can },
  });
  const closedByHost = () => ({
    ...settled('closed', { close: false, edit: false, writeup: true, publish: true }),
    writeup: { text: '', published: false, token: null, publishedAt: null, editedAt: null, takenDown: false, page: { name: 'Friday flight', date: null, mode: 'blind', method: 'score', scale: '100', text: '', wines: [] } },
  });

  test('a host who closes the tasting from their own side stays there, at the top, where the write-up now is', async () => {
    view = settled('revealed', {});
    renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
    expect(screen.getByText(/Afterwards you can write a page about the evening here\.$/)).toBeTruthy();
    await moveOn(closedByHost());
    expect(screen.getByRole('tab', { name: 'Host' }).getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.tasting-host h2').textContent).toBe('Write-up');
    expect(scrollTo.mock.calls).toEqual([[0, 0]]);
  });

  test('the page goes to its top once more when the dialog that closed the tasting has left the history, where the browser puts it back', async () => {
    vi.useRealTimers();
    resetBackToCloseForTests();
    window.history.replaceState({ usr: null, key: 'page', idx: 0 }, '');
    const onDialogEntry = [];
    scrollTo.mockImplementation(() => onDialogEntry.push(Boolean(window.history.state.cellarionDialog)));
    view = settled('revealed', {});
    auth.apiFetch = vi.fn(async () => { view = { ...closedByHost(), version: view.version + 1 }; return answer({ tasting: view }); });
    renderRoom();
    fireEvent.click(await screen.findByRole('tab', { name: 'Host' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close the tasting' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close it' }));
    expect(await screen.findByRole('heading', { name: 'Write-up' })).toBeTruthy();
    await waitFor(() => expect(onDialogEntry).toEqual([true, false]));
    expect(scrollTo.mock.calls).toEqual([[0, 0], [0, 0]]);
    window.history.replaceState(null, '');
  });

  test('from the foot of one wine to the next the page goes up to its name, and stays where it is when that is in sight', async () => {
    renderRoom();
    await tick(0);
    const table = document.querySelector('.tasting-table');
    table.scrollIntoView = vi.fn();
    table.getBoundingClientRect = () => ({ top: 120 });
    fireEvent.click(screen.getByRole('button', { name: 'Wine B, scored' }));
    expect(table.scrollIntoView).not.toHaveBeenCalled();
    table.getBoundingClientRect = () => ({ top: -416 });
    fireEvent.click(screen.getByRole('button', { name: 'Wine C' }));
    expect(screen.getByText('3 of 3')).toBeTruthy();
    expect(table.scrollIntoView.mock.calls).toEqual([[{ block: 'start' }]]);
  });

  test('the Results tab counts the wines that are revealed, for who is on another wine by then', async () => {
    view = tastingView({ counts: { ...tastingView().counts, revealed: 0 } });
    renderRoom();
    await tick(0);
    expect(screen.getByRole('tab', { name: 'Results' })).toBeTruthy();
    await moveOn(tastingView());
    expect(screen.getByRole('tab', { name: 'Results 1' }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('Wine C')).toBeTruthy();
  });

  test('a message goes with the tab it came up in', async () => {
    view = hostView();
    auth.apiFetch = vi.fn(async () => answer({ error: 'The server said no.' }, 409));
    renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
    await tick(0);
    fireEvent.click(screen.getByRole('button', { name: 'Reveal wine B' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reveal' }));
    await tick(0);
    expect(screen.getByText('The server said no.')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Score' }));
    expect(screen.queryByText('The server said no.')).toBeNull();
  });

  test('before the first reveal the results lead the host to where it is done, and tell a taster to wait', async () => {
    const hidden = (one) => ({ ...one, counts: { ...one.counts, revealed: 0 }, glasses: one.glasses.map((g) => ({ ...g, revealed: false, result: undefined, scores: undefined })) });
    view = hidden(hostView());
    const { unmount } = renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    expect(screen.queryByText(/when the host reveals them/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(screen.getByRole('tab', { name: 'Host' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Reveal wine A' })).toBeTruthy();
    unmount();

    view = hidden(tastingView());
    renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Results' }));
    expect(screen.getByText(/when the host reveals them/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reveal' })).toBeNull();
  });

  test.each([
    ['its tab', () => fireEvent.click(screen.getByRole('tab', { name: 'Results 1' }))],
    ['a revealed wine', () => {
      fireEvent.click(screen.getByRole('button', { name: 'Wine A, revealed' }));
      fireEvent.click(screen.getByRole('button', { name: 'See the results' }));
    }],
  ])('Back from a wine\'s page is back on the results, opened by %s', async (by, open) => {
    const Wine = () => { const navigate = useNavigate(); return <button type="button" onClick={() => navigate(-1)}>back</button>; };
    render(
      <MemoryRouter initialEntries={[{ pathname: '/tastings/tasting1', state: { from: 'elsewhere' } }]}>
        <Routes>
          <Route path="/tastings/:id" element={<TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={onGone} />} />
          <Route path="/wines/:id" element={<><Wine /><Link to="/">home</Link></>} />
        </Routes>
      </MemoryRouter>,
    );
    await tick(0);
    open();
    fireEvent.click(screen.getByRole('link', { name: 'Brovia — Barolo Cannubi 2016' }));
    fireEvent.click(screen.getByRole('button', { name: 'back' }));
    await tick(0);
    expect(screen.getByRole('tab', { name: 'Results 1' }).getAttribute('aria-selected')).toBe('true');
  });
});

describe('what a screen reader is told', () => {
  test('the row of letters says which glasses are scored and which revealed, not by colour alone', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    expect(screen.getByRole('button', { name: 'Wine A, revealed' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wine B, scored' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Wine C' }).getAttribute('aria-current')).toBe('true');
  });

  test('the line that says whether a score is saved is announced on its own, not the whole table with it', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    expect(screen.getByRole('status').textContent).toBe('Saving…');
    expect(document.querySelector('.tasting-table').closest('[aria-live]')).toBeNull();
  });

  test('the number a taster taps to type a score says the score it shows', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Wine B, scored' }));
    expect(screen.getByRole('button', { name: '87 pts. Type a score' })).toBeTruthy();
  });

  test('the tabs are tied to their panels, and the arrow keys move between them', async () => {
    view = hostView();
    renderRoom();
    const score = await screen.findByRole('tab', { name: 'Score' });
    expect(score.getAttribute('aria-selected')).toBe('true');
    expect(score.getAttribute('aria-controls')).toBe(screen.getByRole('tabpanel').id);
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(score.id);

    fireEvent.keyDown(score, { key: 'ArrowRight' });
    const results = screen.getByRole('tab', { name: 'Results 1' });
    expect(results.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(results);
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(results.id);
    fireEvent.keyDown(results, { key: 'ArrowLeft' });
    expect(screen.getByRole('tab', { name: 'Score' }).getAttribute('aria-selected')).toBe('true');
  });

  test('results with no tabs above them are no tab panel', async () => {
    view = tastingView({ status: 'revealed', can: { ...tastingView().can, score: false } });
    renderRoom();
    await screen.findByText('Brovia — Barolo Cannubi 2016');
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
  });
});

describe('what cannot be sent goes back to what the server has', () => {
  const planned = () => hostView({ status: 'planned', mode: 'open', glasses: null, can: { ...hostView().can, arrange: true, start: true, reveal: false, score: false } });

  test('a setting chosen while the connection is gone does not stay shown as chosen, and the next poll asks for the whole tasting', async () => {
    vi.useFakeTimers();
    view = planned();
    session.load = vi.fn(serve);
    auth.apiFetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    renderRoom();
    await tick(0);
    // No connection: the change is not sent, and the reload after it fails too.
    session.load = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    fireEvent.click(screen.getByRole('radio', { name: /^Blind/ }));
    await tick(0);
    expect(screen.getByRole('radio', { name: /^Blind/ }).checked).toBe(false);
    expect(screen.getByRole('radio', { name: /^Open/ }).checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/could not be reached/);

    session.load = vi.fn(serve);
    await tick(6100);
    expect(session.load).toHaveBeenCalledTimes(1);
    expect(session.load.mock.calls[0][1].version).toBeUndefined();
    await tick(6100);
    expect(session.load).toHaveBeenLastCalledWith('tasting1', expect.objectContaining({ version: 5 }));
  });

  test('a setting the server refused goes back at once', async () => {
    view = planned();
    const refusal = deferred();
    auth.apiFetch = vi.fn(() => refusal.promise);
    renderRoom();
    fireEvent.click(await screen.findByRole('radio', { name: /^Blind/ }));
    // Shown as chosen while the request is on its way.
    expect(screen.getByRole('radio', { name: /^Blind/ }).checked).toBe(true);
    await act(async () => { refusal.resolve(answer({ error: 'That can only be changed before the tasting starts.', code: 'tasting_not_planned' }, 409)); });
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Blind/ }).checked).toBe(false));
    expect(screen.getByRole('alert').textContent).toContain('before the tasting starts');
  });
});

describe('a session that ran out, and a seat that is gone', () => {
  test('a member whose session ran out is shown the ordinary error with Retry, not that the tasting is gone', async () => {
    session.load = vi.fn(async () => answer({ error: 'Unauthorized' }, 401));
    renderRoom();
    expect((await screen.findByRole('alert')).textContent).toBe('Unauthorized');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText(/not here any more/)).toBeNull();
    expect(onSeatGone).not.toHaveBeenCalled();
  });

  test('a guest whose seat is gone is told, and so is the page that keeps their key', async () => {
    session.guest = true;
    session.load = vi.fn(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
    renderRoom();
    expect(await screen.findByText(/not here any more/)).toBeTruthy();
    await waitFor(() => expect(onSeatGone).toHaveBeenCalledTimes(1));
  });

  test('nothing entered and not sent stays on the phone once the seat is gone, also what an earlier visit left', async () => {
    keepUnsent('u1', 'tasting1', 't-me', 'C', { note: 'mine', at: 1 });
    keepUnsent('u1', 'tasting1', 'paper', 'olga/C', { note: 'hers', at: 2 });
    keepUnsent('u1', 'tasting1', 'forms', 'setting.name', 'Barolo night');
    keepUnsent('u1', 'tasting2', 't-me', 'A', { score: 80, at: 3 });
    session.load = vi.fn(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
    renderRoom();
    await waitFor(() => expect(onSeatGone).toHaveBeenCalledTimes(1));
    expect(countUnsent()).toBe(1);
    expect(readUnsent('u1', 'tasting2', 't-me')).toEqual({ A: { score: 80, at: 3 } });
  });

  test('an account that has no seat here clears nothing another one left: its session ran out, and its seat is still there', async () => {
    keepUnsent('u-host', 'tasting1', 'paper', 'olga/C', { note: 'her words', at: 1 });
    session.load = vi.fn(async () => answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404));
    renderRoom();
    await waitFor(() => expect(onSeatGone).toHaveBeenCalledTimes(1));
    expect(readUnsent('u-host', 'tasting1', 'paper')).toEqual({ 'olga/C': { note: 'her words', at: 1 } });
  });

  test('a seat taken away while a note waits for a connection takes the note along, and it does not come back', async () => {
    vi.useFakeTimers();
    let there = true;
    session.load = vi.fn(async (...args) => (there ? serve(...args) : answer({ error: 'Tasting not found', code: 'tasting_not_found' }, 404)));
    session.saveEntry = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    await tick(1000);
    expect(countUnsent()).toBe(1);
    there = false;
    await tick(5000);
    expect(onSeatGone).toHaveBeenCalledTimes(1);
    expect(countUnsent()).toBe(0);
    await tick(20000);
    expect(countUnsent()).toBe(0);
  });

  test('the page around it is told of the seat before what was entered from it goes, so it can hand that on', async () => {
    session.by = GUEST;
    session.guest = true;
    session.load = vi.fn(async () => answer({ error: 'Not a guest here' }, 401));
    keepUnsent(GUEST, 'tasting1', 't-me', 'C', { note: 'mine', at: 1 });
    let found = null;
    onSeatGone.mockImplementation(() => { found = readUnsent(GUEST, 'tasting1', 't-me'); });
    renderRoom();
    await waitFor(() => expect(onSeatGone).toHaveBeenCalledTimes(1));
    expect(found).toEqual({ C: { note: 'mine', at: 1 } });
    expect(readUnsent(GUEST, 'tasting1', 't-me')).toEqual({});
  });

  test('a server that no longer has tastings says nothing about the seat: what was not sent stays', async () => {
    keepUnsent('u1', 'tasting1', 't-me', 'C', { note: 'mine', at: 1 });
    session.load = vi.fn(async () => answer({ error: 'Route not found' }, 404));
    renderRoom();
    expect(await screen.findByText(/not here any more/)).toBeTruthy();
    expect(countUnsent()).toBe(1);
  });
});

describe('signing out while a tasting is open, on this page or in another tab', () => {
  // What a sign-out does to the storage every tab shares, and how it is told (contexts/AuthContext logout).
  const signOut = async () => { await act(async () => { forgetAccountsUnsent(); announceSignOut(); await vi.advanceTimersByTimeAsync(0); }); };
  beforeEach(() => {
    vi.useFakeTimers();
    session.load = vi.fn(serve);
    session.saveEntry = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
  });

  test('what waits for a connection there is not put back, nor sent any more', async () => {
    renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    await tick(1000);
    expect(countUnsent()).toBe(1);
    await signOut();
    expect(countUnsent()).toBe(0);
    session.saveEntry.mockClear();
    await tick(20000);
    expect([countUnsent(), session.saveEntry.mock.calls]).toEqual([0, []]);
  });

  test('nor is what a form says as it goes off the screen with the page', async () => {
    view = hostView({ status: 'planned', glasses: null, date: '2027-01-15T18:00:00.000Z', can: { ...hostView().can, arrange: true, start: true, reveal: false } });
    auth.apiFetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const { unmount } = renderRoom();
    await tick(0);
    const when = screen.getByLabelText('When');
    act(() => { when.focus(); });
    fireEvent.change(when, { target: { value: '2027-02-20T19:00' } });
    await signOut();
    unmount();
    await tick(0);
    expect(countUnsent()).toBe(0);
  });

  test('a guest has no account to sign out of: theirs goes on waiting for the connection', async () => {
    session.by = GUEST;
    session.guest = true;
    renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    await tick(1000);
    await signOut();
    session.saveEntry.mockClear();
    await tick(7000);
    expect(session.saveEntry).toHaveBeenCalled();
    expect(readUnsent(GUEST, 'tasting1', 't-me').C).toMatchObject({ score: 85 });
    forgetUnsent(GUEST, 'tasting1');
  });
});

describe('what a taster is told', () => {
  test('before anyone writes, the lobby says that scores and notes are shown to everyone at the reveal', async () => {
    view = tastingView({ status: 'planned', glasses: null, me: { ...tastingView().me, state: 'invited' }, can: { ...tastingView().can, score: false, respond: true } });
    renderRoom();
    expect(await screen.findByText(/Your score and note for a wine are shown to everyone in the tasting when the host reveals it/)).toBeTruthy();
  });

  test('one who never answered is not asked to join once every wine is revealed: nobody would let them in', async () => {
    const invited = { ...tastingView().me, state: 'invited' };
    view = tastingView({ status: 'running', glasses: null, me: invited, can: { ...tastingView().can, score: false, respond: true } });
    const { unmount } = renderRoom();
    expect(await screen.findByRole('button', { name: 'Join' })).toBeTruthy();
    unmount();
    view = { ...view, status: 'revealed', can: { ...view.can, respond: false } };
    renderRoom();
    // They read why, and not how the wines will be scored under a heading that says the results are in.
    expect(await screen.findByText('The tasting is not running.')).toBeTruthy();
    expect(screen.getByText('Results are in')).toBeTruthy();
    for (const said of [/^A blind tasting/, /^Scored on/, /^\d+ wines$/]) expect(screen.queryByText(said)).toBeNull();
    for (const name of ['Join', 'Decline']) expect(screen.queryByRole('button', { name })).toBeNull();
    // Nor told who was there.
    expect(screen.queryByRole('heading', { name: 'People' })).toBeNull();
  });

  test('at the table, by the note, every taster is told the same: whoever came in without passing the lobby too', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    const note = screen.getByRole('textbox', { name: 'Your note' });
    const told = screen.getByText('What you enter for a wine is shown to everyone in the tasting when the host reveals it.');
    expect(note.closest('.tasting-glass-entry').contains(told)).toBe(true);
    // Nothing is left to say it about once the wine is revealed.
    fireEvent.click(screen.getByRole('button', { name: 'Wine A, revealed' }));
    expect(screen.queryByText(/are shown to everyone in the tasting/)).toBeNull();
  });

  test('while an edit is on its way the glass says saving, never that there is no connection', async () => {
    vi.useFakeTimers();
    session.load = vi.fn(serve);
    renderRoom();
    await tick(0);
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(screen.queryByText(/Kept on this phone/)).toBeNull();
  });

  test('a score for a wine the host took out is named as taken out', async () => {
    session.saveEntry = vi.fn(async () => answer({ error: 'This tasting has no wine C.', code: 'tasting_no_such_glass', letter: 'C' }, 404));
    renderRoom();
    await screen.findByText('Wine C');
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    expect(await screen.findByText(/Wine C was taken out of the tasting/, {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByText(/came after it was revealed/)).toBeNull();
  });
});

describe('the page around a tasting', () => {
  test('is handed a way to send what is still kept on the phone', async () => {
    let handed = null;
    render(
      <MemoryRouter>
        <TastingRoom session={session} id="tasting1" backTo="/" backLabel="Back" onGone={onGone}>
          {(room) => { handed = room; return <p>from the page</p>; }}
        </TastingRoom>
      </MemoryRouter>,
    );
    expect(await screen.findByText('from the page')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
    expect(session.saveEntry).not.toHaveBeenCalled();
    await act(async () => { await handed.flushEntries(); });
    expect(session.saveEntry).toHaveBeenCalledWith('tasting1', 'C', { score: 85 });
  });
});

describe('what the page offers to print', () => {
  const sheets = () => screen.queryByRole('button', { name: 'Print scoring sheets' });
  const planned = (over = {}) => tastingView({ status: 'planned', glasses: null, can: { ...tastingView().can, score: false }, ...over });

  test('a taster at the table gets the scoring sheets, and the results once a wine is revealed', async () => {
    renderRoom();
    await screen.findByText('Wine C');
    expect(sheets()).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Print the results' })).toBeTruthy();
  });

  test('the host gets the sheets before the start, to have them ready, and so does a taster who has joined', async () => {
    view = hostView({ status: 'planned', glasses: null, can: { ...hostView().can, arrange: true, start: true, reveal: false, score: false } });
    const { unmount } = renderRoom();
    await screen.findByText('The evening');
    expect(sheets()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Print the results' })).toBeNull();
    unmount();

    view = planned();
    renderRoom();
    await screen.findByText(/The host has not started yet/);
    expect(sheets()).toBeTruthy();
  });

  test('somebody who is only invited gets none: they are not in the tasting yet', async () => {
    view = planned({ me: { ...tastingView().me, state: 'invited' }, can: { ...tastingView().can, score: false, respond: true } });
    renderRoom();
    await screen.findByText('Hanna invites you to this tasting.');
    expect(sheets()).toBeNull();
  });
});

describe('a tasting of a group', () => {
  test('says whose evening it is, with a way to the group for who is in it, and only the name for a guest', async () => {
    view = tastingView({ group: { id: 'g1', name: 'Tuesday Club' } });
    const { unmount } = renderRoom();
    expect((await screen.findByRole('link', { name: 'Tuesday Club' })).getAttribute('href')).toBe('/tastings/groups/g1');
    unmount();
    view = tastingView({ group: { name: 'Tuesday Club' } });
    renderRoom();
    expect(await screen.findByText('Tuesday Club')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Tuesday Club' })).toBeNull();
  });
});
