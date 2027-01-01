import { useCallback, useState } from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { tastingView, answer, deferred } from './__fixtures__/tasting';
import { guestSession, memberSession } from '../../utils/tastingSession';

// "Your bottle", where each taster brings one: a member and a guest each say
// which wine they bring, take it out again before the start, and read the
// letter to write on it once the tasting runs.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
// How a person reaches the server is their session's: the card asks for no account.
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => { throw new Error('a guest has no account'); } }));
// The wine search has its own tests; here it is a text field, and a bottle that can be picked from it.
vi.mock('../WinePicker', () => ({
  default: ({ onChange, smartSearch }) => (
    <>
      <input aria-label="wine search" data-smart={String(smartSearch)} onChange={(e) => onChange({ bottle: null, wine: null, vintage: '', wineName: e.target.value })} />
      <button type="button" onClick={() => onChange({ bottle: 'b1', wine: 'w1', vintage: '2016', wineName: 'Brovia Barolo' })}>pick a bottle</button>
    </>
  ),
}));

const { default: YourBottle } = await import('./YourBottle');

const BAROLO = { id: 'my-1', letter: null, wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016' }, answer: { country: null, region: null, appellation: '', grapes: [], producer: 'Brovia', vintage: '2016', price: null, currency: null } };
const lobby = (over = {}) => tastingView({
  bring: true, keyHolder: 'bringers', status: 'planned', glasses: null, myWines: [], counts: { wines: 1, flights: 1, tasters: 3, revealed: 0 },
  can: { ...tastingView().can, bring: true, score: false }, ...over,
});
const SHOWN = 'Everyone in the tasting may be shown this price with the results.';
// Glass A is revealed; B is the taster's own.
const atTable = (over = {}) => tastingView({
  bring: true, keyHolder: 'bringers', myWines: [{ ...BAROLO, letter: 'B' }], can: { ...tastingView().can, bring: true }, ...over,
});

let server;
let apiFetch;
let notices;
// The page around the card: runs a request and shows the tasting its answer carried (TastingRoom's act).
function Room({ start, session }) {
  const [tasting, setTasting] = useState(start);
  const run = useCallback(async (call) => {
    const res = await call;
    const body = await res.json();
    if (!res.ok) { notices.push(body.error); return null; }
    if (body.tasting) setTasting(body.tasting);
    return body;
  }, []);
  return <YourBottle tasting={tasting} session={session} act={run} vocabulary={null} />;
}
const asMember = (start) => render(<Room start={start} session={memberSession((...args) => apiFetch(...args))} />);
const sent = () => apiFetch.mock.calls.map(([url, options]) => [options.method, url, options.body ? JSON.parse(options.body) : null]);

beforeEach(() => {
  notices = [];
  server = lobby({ myWines: [BAROLO] });
  apiFetch = vi.fn(async () => answer({ tasting: server, added: 1, skipped: [] }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('before the start', () => {
  test('a member picks a bottle of theirs, sees it, and can take it out again', async () => {
    asMember(lobby());
    expect(screen.getByRole('heading', { name: 'Your bottle' })).toBeTruthy();
    // True of a semi-blind tasting too, where everyone reads the wine in the list.
    expect(screen.getByText('Say which wine you bring. The host sees that you brought a bottle, and until the reveal nobody is told which wine is yours.')).toBeTruthy();
    // The search never offers the AI lookup here.
    expect(screen.getByLabelText('wine search').dataset.smart).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'pick a bottle' }));
    expect(await screen.findByText('Brovia — Barolo Cannubi 2016')).toBeTruthy();
    // With what the lobby says of the tasting: one that has started, or was opened, since then does not take it.
    expect(sent()).toEqual([['POST', '/api/tastings/tasting1/my-wines', { wines: [{ bottleId: 'b1' }], shown: { status: 'planned', mode: 'blind' } }]]);
    // No letter is dealt yet, so there is none to write on it.
    expect(screen.queryByText(/Bag your bottle/)).toBeNull();

    server = lobby();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Brovia — Barolo Cannubi 2016' }));
    await waitFor(() => expect(screen.queryByText('Brovia — Barolo Cannubi 2016')).toBeNull());
    expect(sent()[1]).toEqual(['DELETE', '/api/tastings/tasting1/my-wines/my-1', null]);
  });

  test('a guest types the wine: there is no cellar to search, and it goes out with their key', async () => {
    const fetched = vi.fn(async () => answer({ tasting: server, added: 1, skipped: [] }));
    vi.stubGlobal('fetch', fetched);
    const key = `ctg_${'a'.repeat(64)}`;
    render(<Room start={lobby()} session={guestSession(key)} />);
    expect(screen.queryByLabelText('wine search')).toBeNull();
    // What to write, since two bottles are the same wine only if they read alike.
    expect(screen.getByLabelText('Which wine').placeholder).toBe('Producer, wine and year');
    fireEvent.change(screen.getByLabelText('Which wine'), { target: { value: ' Dad\'s Rioja ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add “Dad\'s Rioja” as typed' }));
    expect(await screen.findByText('Brovia — Barolo Cannubi 2016')).toBeTruthy();
    const [url, options] = fetched.mock.calls[0];
    expect(url).toMatch(/\/api\/tasting-guest\/tasting1\/my-wines$/);
    expect([options.method, JSON.parse(options.body), options.headers.Authorization]).toEqual(['POST', { wines: [{ name: 'Dad\'s Rioja' }], shown: { status: 'planned', mode: 'blind' } }, `Bearer ${key}`]);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  test('two quick taps bring one bottle, not two', async () => {
    const onItsWay = deferred();
    apiFetch = vi.fn(() => onItsWay.promise);
    asMember(lobby());
    fireEvent.change(screen.getByLabelText('wine search'), { target: { value: 'Rioja' } });
    const add = screen.getByRole('button', { name: /as typed$/ });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await act(async () => { onItsWay.resolve(answer({ tasting: server, added: 1, skipped: [] })); });
  });

  test('a bottle that was not added says why, and four is the most a taster brings', async () => {
    apiFetch = vi.fn(async () => answer({ tasting: lobby(), added: 0, skipped: [{ index: 0, reason: 'already_in_flight' }] }));
    const first = asMember(lobby());
    fireEvent.click(screen.getByRole('button', { name: 'pick a bottle' }));
    expect(await screen.findByText('That bottle is already in the flight.')).toBeTruthy();
    first.unmount();

    const four = Array.from({ length: 4 }, (_, i) => ({ ...BAROLO, id: `my-${i}` }));
    const second = asMember(lobby({ myWines: four.slice(1) }));
    expect(screen.getByText('Add another bottle')).toBeTruthy();
    second.unmount();
    asMember(lobby({ myWines: four }));
    expect(screen.getAllByText('Brovia — Barolo Cannubi 2016')).toHaveLength(4);
    expect(screen.queryByText('Add another bottle')).toBeNull();
    expect(screen.queryByLabelText('wine search')).toBeNull();
  });

  test('where the tasters guess, the one who brought the wine says what it is', async () => {
    asMember(lobby({ myWines: [BAROLO], guessFields: [{ field: 'wine', points: 10 }, { field: 'appellation', points: 10 }] }));
    expect(screen.getByText('Missing: Appellation')).toBeTruthy();
    const field = screen.getByLabelText('Appellation');
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: 'Barolo' } });
    await act(async () => { field.blur(); });
    expect(sent()).toEqual([['PATCH', '/api/tastings/tasting1/my-wines/my-1', { answer: { appellation: 'Barolo' } }]]);
  });

  test('a price is asked for once the host has said in which currency, which is not the taster\'s to choose', () => {
    const guessFields = [{ field: 'price', points: 10 }, { field: 'vintage', points: 10 }];
    const first = asMember(lobby({ myWines: [BAROLO], guessFields }));
    expect(screen.queryByLabelText(/^Price/)).toBeNull();
    expect(screen.getByLabelText('Vintage')).toBeTruthy();
    expect(screen.queryByText(/currency/)).toBeNull();
    first.unmount();
    const second = asMember(lobby({ myWines: [BAROLO], guessFields: guessFields.slice(0, 1) }));
    expect(screen.queryByText('The answer')).toBeNull();
    second.unmount();
    asMember(lobby({ myWines: [BAROLO], guessFields, currency: 'EUR' }));
    expect(screen.getByLabelText('Price (EUR)')).toBeTruthy();
    expect(screen.getByText('Missing: Price')).toBeTruthy();
    // Where they say it, they read who may.
    expect(screen.getByText(SHOWN)).toBeTruthy();
  });

  test('where the host shows the prices it is asked for too, never as missing, with a word on who may read it', async () => {
    asMember(lobby({ myWines: [BAROLO], showPrices: true, currency: 'SEK' }));
    const field = screen.getByLabelText('Price (SEK)');
    expect(screen.queryByText(/^Missing/)).toBeNull();
    expect(document.getElementById(field.getAttribute('aria-describedby')).textContent).toBe(SHOWN);
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: '450' } });
    await act(async () => { field.blur(); });
    expect(sent()).toEqual([['PATCH', '/api/tastings/tasting1/my-wines/my-1', { answer: { price: 450 } }]]);
  });

  test('where nobody is told the prices nobody is asked for one', () => {
    asMember(lobby({ myWines: [BAROLO], currency: 'SEK', guessFields: [{ field: 'vintage', points: 10 }] }));
    expect(screen.queryByLabelText(/^Price/)).toBeNull();
    expect(screen.queryByText(SHOWN)).toBeNull();
  });
});

describe('once the tasting runs', () => {
  test('the taster reads the letter to write on their bottle, and can no longer take it out', () => {
    asMember(atTable());
    expect(screen.getByText('Bag your bottle and write B on it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
  });

  test('a price that is shown can be put right after the reveal, and nothing else of the wine', () => {
    asMember(atTable({ myWines: [{ ...BAROLO, letter: 'A' }], showPrices: true, currency: 'SEK', guessFields: [{ field: 'vintage', points: 10 }] }));
    expect(screen.getByLabelText('Price (SEK)')).toBeTruthy();
    expect(screen.queryByLabelText('Vintage')).toBeNull();
  });

  test('a bottle already revealed, and one of an open tasting, needs no bag', () => {
    const first = asMember(atTable({ myWines: [{ ...BAROLO, letter: 'A' }] }));
    expect(screen.getByText('Brovia — Barolo Cannubi 2016')).toBeTruthy();
    expect(screen.queryByText(/Bag your bottle/)).toBeNull();
    first.unmount();
    asMember(atTable({ mode: 'open', keyHolder: 'host' }));
    expect(screen.queryByText(/Bag your bottle/)).toBeNull();
  });

  test('a late bottle asks first, since it gets its letter at once and stays; a no brings nothing', async () => {
    asMember(atTable({ myWines: [] }));
    // The host is not told whose a late bottle is, so nothing here says they see who brought it.
    expect(screen.queryByText(/The host sees that you brought a bottle/)).toBeNull();
    server = atTable({ myWines: [{ ...BAROLO, letter: 'D' }] });
    fireEvent.click(screen.getByRole('button', { name: 'pick a bottle' }));
    expect(await screen.findByText('Brovia Barolo gets the next letter, and cannot be taken out again. The others see the new glass at once, but not which wine it is.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => expect(screen.queryByText(/gets the next letter/)).toBeNull());
    expect(apiFetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'pick a bottle' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Bottle' }));
    expect(await screen.findByText('Bag your bottle and write D on it.')).toBeTruthy();
    expect(sent()).toEqual([['POST', '/api/tastings/tasting1/my-wines', { wines: [{ bottleId: 'b1' }], shown: { status: 'running', mode: 'blind' } }]]);
  });

  test('where the others read the wines too, the question about a late one says that they see which it is', async () => {
    for (const over of [{ mode: 'semi_blind' }, { mode: 'open', keyHolder: 'host' }]) {
      const { unmount } = asMember(atTable({ myWines: [], ...over }));
      fireEvent.click(screen.getByRole('button', { name: 'pick a bottle' }));
      expect(await screen.findByText('Brovia Barolo gets the next letter, and cannot be taken out again. The others see the new glass at once, and which wine it is.')).toBeTruthy();
      unmount();
    }
  });

  test('the host reads the letters of their own bottles here, and adds in the flight', () => {
    const host = { ...tastingView().me, role: 'host' };
    const first = asMember(atTable({ me: host }));
    expect(screen.getByText('Bag your bottle and write B on it.')).toBeTruthy();
    expect(screen.queryByText('Add another bottle')).toBeNull();
    first.unmount();
    const { container } = asMember(atTable({ me: host, myWines: [] }));
    expect(container.textContent).toBe('');
  });
});
