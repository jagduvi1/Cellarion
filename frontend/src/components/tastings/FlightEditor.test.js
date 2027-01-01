import { useCallback, useState } from 'react';
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react';
import { plannedHostView, answer, deferred } from './__fixtures__/tasting';

// The host's flight: a wine's answer is typed in peace and sent once, the
// buttons cannot be tapped into two requests, and a wine the server would
// not let go is not offered to be taken out.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
// The wine search has its own tests; here it is a text field, and two bottles that can be picked from it.
vi.mock('../WinePicker', () => ({
  default: ({ onChange }) => (
    <>
      <input aria-label="wine search" onChange={(e) => onChange({ bottle: null, wine: null, vintage: '', wineName: e.target.value })} />
      {['b1', 'b2'].map((id) => (
        <button key={id} type="button" onClick={() => onChange({ bottle: id, wine: null, vintage: '', wineName: id })}>{`pick ${id}`}</button>
      ))}
    </>
  ),
}));

const { default: FlightEditor } = await import('./FlightEditor');

// The page around the editor: runs a request and shows the tasting its answer carried (TastingRoom's act).
function Room({ start }) {
  const [tasting, setTasting] = useState(start);
  const run = useCallback(async (call) => {
    try {
      const res = await call;
      const body = await res.json().catch(() => null);
      if (!res.ok) return null;
      if (body && body.tasting) setTasting(body.tasting);
      return body || {};
    } catch {
      return null;
    }
  }, []);
  return <FlightEditor tasting={tasting} act={run} vocabulary={null} />;
}

const GUESSING = [{ field: 'producer', points: 10 }, { field: 'appellation', points: 10 }, { field: 'price', points: 10 }];
let server;
// The server's side of an answer: only the fields sent change, text is stored trimmed, and a price sent is in the tasting's currency.
const patchAnswer = (url, options) => {
  const wineId = url.split('/').pop();
  const sent = JSON.parse(options.body).answer;
  const stored = Object.fromEntries(Object.entries(sent).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]));
  if ('price' in sent) stored.currency = sent.price === null ? null : server.currency;
  server = { ...server, version: server.version + 1, flight: server.flight.map((row) => (row.id === wineId ? { ...row, answer: { ...row.answer, ...stored } } : row)) };
  return answer({ tasting: server });
};
const rowOf = (text) => screen.getByText(text).closest('li');
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const sentAnswers = () => auth.apiFetch.mock.calls.filter(([, options]) => options && options.method === 'PATCH').map(([url, options]) => [url, JSON.parse(options.body).answer]);

beforeEach(() => {
  server = plannedHostView({ guessFields: GUESSING, currency: 'SEK' });
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async (url, options = {}) => (options.method === 'PATCH' ? patchAnswer(url, options) : answer({ tasting: server }))) };
});
afterEach(() => { vi.useRealTimers(); });

describe('a wine\'s answer', () => {
  test('is sent a moment after the host stops typing: once, only the field that changed, and the field keeps what was typed', async () => {
    vi.useFakeTimers();
    render(<Room start={server} />);
    const field = within(rowOf('Dauvissat — Chablis Les Clos 2020')).getByLabelText('Appellation');
    act(() => { field.focus(); });
    for (const text of ['C', 'Ch', 'Cha', 'Chablis ', 'Chablis G']) fireEvent.change(field, { target: { value: text } });
    expect(field.value).toBe('Chablis G');
    expect(auth.apiFetch).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: 'Chablis Grand ' } });
    await tick(1000);
    expect(sentAnswers()).toEqual([['/api/tastings/tasting1/wines/w-b', { appellation: 'Chablis Grand ' }]]);
    // What the server stored is trimmed; the space typed before the next word stays in the field.
    expect(server.flight[1].answer.appellation).toBe('Chablis Grand');
    expect(field.value).toBe('Chablis Grand ');
    fireEvent.change(field, { target: { value: 'Chablis Grand Cru' } });
    expect(field.value).toBe('Chablis Grand Cru');
    await tick(1000);
    expect(sentAnswers()).toHaveLength(2);
    expect(sentAnswers()[1][1]).toEqual({ appellation: 'Chablis Grand Cru' });
  });

  test('is sent at once when the host leaves the field', async () => {
    render(<Room start={server} />);
    const field = within(rowOf('Tondonia — Rioja 2011')).getByLabelText('Price (SEK)');
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: '349,5' } });
    expect(auth.apiFetch).not.toHaveBeenCalled();
    await act(async () => { field.blur(); });
    expect(sentAnswers()).toEqual([['/api/tastings/tasting1/wines/w-c', { price: 349.5 }]]);
  });

  test('follows the tasting again once the host has left the field', async () => {
    render(<Room start={server} />);
    const field = within(rowOf('Tondonia — Rioja 2011')).getByLabelText('Appellation');
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: 'Rioja Alta ' } });
    await act(async () => { field.blur(); });
    expect(sentAnswers()).toEqual([['/api/tastings/tasting1/wines/w-c', { appellation: 'Rioja Alta ' }]]);
    expect(field.value).toBe('Rioja Alta');
  });

  test('a field left as it was sends nothing', async () => {
    vi.useFakeTimers();
    render(<Room start={server} />);
    const field = within(rowOf('Brovia — Barolo Cannubi 2016')).getByLabelText('Producer');
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: 'Brovia ' } });
    act(() => { field.blur(); });
    await tick(2000);
    expect(auth.apiFetch).not.toHaveBeenCalled();
  });

  test('typing in one wine\'s answer never shows in another\'s', () => {
    render(<Room start={server} />);
    fireEvent.change(within(rowOf('Tondonia — Rioja 2011')).getByLabelText('Appellation'), { target: { value: 'Rioja Alta' } });
    expect(within(rowOf('Brovia — Barolo Cannubi 2016')).getByLabelText('Appellation').value).toBe('');
  });

  test('a grape or a region typed in and left is sent, like one chosen from the list', async () => {
    server = plannedHostView({ guessFields: [{ field: 'grape', points: 10 }, { field: 'region', points: 10 }] });
    render(<Room start={server} />);
    const row = rowOf('Tondonia — Rioja 2011');
    expect(row.textContent).toContain('Missing: Grape, Region');

    const grape = within(row).getByLabelText('Grape');
    act(() => { grape.focus(); });
    fireEvent.change(grape, { target: { value: 'Tempranillo' } });
    // The host taps elsewhere on the page: the focus leaves the form.
    await act(async () => { grape.blur(); });
    expect(sentAnswers()).toEqual([['/api/tastings/tasting1/wines/w-c', { grapes: [{ id: null, name: 'Tempranillo' }] }]]);

    const region = within(row).getByLabelText('Region');
    act(() => { region.focus(); });
    fireEvent.change(region, { target: { value: 'Rioja' } });
    await act(async () => { region.blur(); });
    expect(sentAnswers()).toHaveLength(2);
    expect(sentAnswers()[1]).toEqual(['/api/tastings/tasting1/wines/w-c', { region: { id: null, name: 'Rioja' } }]);
    expect(server.flight[2].answer).toMatchObject({ grapes: [{ id: null, name: 'Tempranillo' }], region: { id: null, name: 'Rioja' } });
    expect(row.textContent).not.toContain('Missing');
  });

  test('one request at a time: what is typed while an answer is on its way waits for it, then goes out once with the newest text', async () => {
    vi.useFakeTimers();
    const onItsWay = deferred();
    let first = true;
    auth.apiFetch = vi.fn(async (url, options = {}) => {
      if (first) { first = false; await onItsWay.promise; }
      return patchAnswer(url, options);
    });
    render(<Room start={server} />);
    const field = within(rowOf('Tondonia — Rioja 2011')).getByLabelText('Producer');
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: 'Lopez' } });
    await tick(1000);
    expect(sentAnswers()).toEqual([['/api/tastings/tasting1/wines/w-c', { producer: 'Lopez' }]]);

    // A letter fixed and the field left, with the first request still on its way.
    fireEvent.change(field, { target: { value: 'López de Heredia' } });
    act(() => { field.blur(); });
    await tick(3000);
    expect(sentAnswers()).toHaveLength(1);

    await act(async () => { onItsWay.resolve(); await vi.advanceTimersByTimeAsync(0); });
    expect(sentAnswers()).toHaveLength(2);
    expect(sentAnswers()[1][1]).toEqual({ producer: 'López de Heredia' });
    await tick(3000);
    expect(sentAnswers()).toHaveLength(2);
    expect(server.flight[2].answer.producer).toBe('López de Heredia');
  });
});

describe('a price on record in another currency than the tasting\'s', () => {
  // The bottle was bought in euros; the tasting guesses in kronor.
  const boughtInEuros = () => {
    const view = plannedHostView({ guessFields: GUESSING, currency: 'SEK' });
    view.flight[2] = { ...view.flight[2], answer: { ...view.flight[2].answer, appellation: 'Rioja', price: 300, currency: 'EUR' } };
    return view;
  };

  test('is shown with its own currency and named as missing, not passed off as a price in the tasting\'s', () => {
    server = boughtInEuros();
    render(<Room start={server} />);
    const row = rowOf('Tondonia — Rioja 2011');
    expect(row.textContent).toContain('Missing: Price');
    expect(within(row).getByText(/On record as 300 EUR/)).toBeTruthy();
    expect(within(row).getByLabelText('Price (SEK)').value).toBe('');
  });

  test('is put right by typing the price, the same number included', async () => {
    server = boughtInEuros();
    render(<Room start={server} />);
    const row = rowOf('Tondonia — Rioja 2011');
    const field = within(row).getByLabelText('Price (SEK)');
    act(() => { field.focus(); });
    fireEvent.change(field, { target: { value: '300' } });
    await act(async () => { field.blur(); });
    expect(sentAnswers()).toEqual([['/api/tastings/tasting1/wines/w-c', { price: 300 }]]);
    expect(server.flight[2].answer).toMatchObject({ price: 300, currency: 'SEK' });
    expect(field.value).toBe('300');
    expect(within(row).queryByText(/On record as/)).toBeNull();
    expect(row.textContent).not.toContain('Missing');
  });

  test('a price in the tasting\'s own currency is shown as it is, with nothing missing', () => {
    server = boughtInEuros();
    server.flight[2].answer.currency = 'sek';
    render(<Room start={server} />);
    const row = rowOf('Tondonia — Rioja 2011');
    expect(within(row).getByLabelText('Price (SEK)').value).toBe('300');
    expect(within(row).queryByText(/On record as/)).toBeNull();
    expect(row.textContent).not.toContain('Missing');
  });

  test('before the tasting has a currency, a bottle\'s price is shown with its own and waits for one', () => {
    server = boughtInEuros();
    server.currency = null;
    render(<Room start={server} />);
    const row = rowOf('Tondonia — Rioja 2011');
    expect(row.textContent).toContain('Missing: Price');
    expect(within(row).getByText(/On record as 300 EUR/)).toBeTruthy();
  });
});

describe('the buttons of the flight cannot be tapped into two requests', () => {
  test('a second tap on "add as typed" adds nothing more, and the other buttons wait', async () => {
    const onItsWay = deferred();
    auth.apiFetch = vi.fn(() => onItsWay.promise);
    render(<Room start={server} />);
    fireEvent.change(screen.getByLabelText('wine search'), { target: { value: 'Dad\'s Rioja' } });
    const add = screen.getByRole('button', { name: /as typed$/ });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(auth.apiFetch).toHaveBeenCalledTimes(1);
    expect(add.disabled).toBe(true);
    expect(screen.getAllByRole('button', { name: 'Move down' })[0].disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Remove Tondonia — Rioja 2011' }).disabled).toBe(true);
    await act(async () => { onItsWay.resolve(answer({ tasting: server, skipped: [] })); });
    expect(screen.getAllByRole('button', { name: 'Move down' })[0].disabled).toBe(false);
  });

  test('a wine picked from the search while another change is on its way is added when that one is answered', async () => {
    const first = deferred();
    const adds = [];
    auth.apiFetch = vi.fn((url, options = {}) => {
      adds.push(JSON.parse(options.body).wines[0]);
      return adds.length === 1 ? first.promise : Promise.resolve(answer({ tasting: server, skipped: [] }));
    });
    render(<Room start={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'pick b1' }));
    fireEvent.click(screen.getByRole('button', { name: 'pick b2' }));
    expect(adds).toEqual([{ bottleId: 'b1', flight: 1 }]);

    await act(async () => { first.resolve(answer({ tasting: server, skipped: [] })); });
    await waitFor(() => expect(adds).toEqual([{ bottleId: 'b1', flight: 1 }, { bottleId: 'b2', flight: 1 }]));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Move down' })[0].disabled).toBe(false));
  });

  test('two quick taps on "move down" send one new order', async () => {
    const onItsWay = deferred();
    auth.apiFetch = vi.fn(() => onItsWay.promise);
    render(<Room start={server} />);
    const down = screen.getAllByRole('button', { name: 'Move down' })[0];
    fireEvent.click(down);
    fireEvent.click(down);
    expect(auth.apiFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(auth.apiFetch.mock.calls[0][1].body).order.map((row) => row.id)).toEqual(['w-b', 'w-a', 'w-c']);
    await act(async () => { onItsWay.resolve(answer({ tasting: server })); });
  });
});

describe('where each taster brings a bottle', () => {
  // What the server sends the host of somebody else's bottle: whose it is, and no wine.
  const hidden = (id, bag, broughtBy) => ({ id, bag, flight: 1, revealed: false, letter: null, wine: null, broughtBy });
  // The same once the letters are dealt: nothing that ties a row to a glass.
  const dealt = (broughtBy) => ({ revealed: false, letter: null, wine: null, broughtBy });
  const bringing = (over = {}) => {
    const view = plannedHostView({ mode: 'blind', keyHolder: 'bringers', bring: true, guessFields: GUESSING, currency: 'SEK', ...over });
    return { ...view, flight: [view.flight[0], hidden('w-b', 2, 'Anna'), hidden('w-c', 3, null)] };
  };

  test('the host sees whose bottle a row is, can move it and take it out, and has no answer to fill in for it', async () => {
    server = bringing();
    render(<Room start={server} />);
    const annas = rowOf('Anna\'s bottle');
    expect(within(annas).queryByText('The answer')).toBeNull();
    expect(within(rowOf('Brovia — Barolo Cannubi 2016')).getByText('The answer')).toBeTruthy();
    // Its bringer has left the tasting: the row is still there to order and take out.
    expect(screen.getByText('A taster\'s bottle')).toBeTruthy();
    expect(within(annas).getByLabelText('Flight of Anna\'s bottle')).toBeTruthy();
    fireEvent.click(within(annas).getByRole('button', { name: 'Move up' }));
    await waitFor(() => expect(JSON.parse(auth.apiFetch.mock.calls[0][1].body).order.map((row) => row.id)).toEqual(['w-b', 'w-a', 'w-c']));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Remove Anna\'s bottle' }).disabled).toBe(false));
  });

  test('a bottle somebody else brought is taken out only on a yes: the host cannot put it back; their own goes at once', async () => {
    server = bringing();
    render(<Room start={server} />);
    const removals = () => auth.apiFetch.mock.calls.filter(([, options]) => options && options.method === 'DELETE').map(([url]) => url);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Anna\'s bottle' }));
    expect(screen.getByRole('dialog', { name: 'Remove Anna\'s bottle' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    expect(removals()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Anna\'s bottle' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removals()).toEqual(['/api/tastings/tasting1/wines/w-b']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Remove Brovia — Barolo Cannubi 2016' }));
    await waitFor(() => expect(removals()).toHaveLength(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('a long name without a space breaks in the question about their bottle, so the dialog stays on a phone', () => {
    server = bringing();
    server.flight[1] = hidden('w-b', 2, 'Wolfeschlegelsteinhausenbergerdorffmaier');
    render(<Room start={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Wolfeschlegelsteinhausenbergerdorffmaier\'s bottle' }));
    expect(within(screen.getByRole('dialog')).getByText(/^Remove Wolfe/).className).toBe('tasting-breaks');
  });

  test('once the letters are dealt the row of somebody else\'s bottle has no number to put on a bag, and none can be taken out', () => {
    const view = bringing({ status: 'running', can: { ...plannedHostView().can, arrange: false } });
    view.flight = [{ ...view.flight[0], letter: 'B' }, dealt('Anna'), dealt(null)];
    render(<Room start={view} />);
    expect(rowOf('Anna\'s bottle').textContent).toBe('?Anna\'s bottle');
    expect(rowOf('Brovia — Barolo Cannubi 2016').textContent).toMatch(/^BBrovia/);
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
  });

  test('a revealed bottle is named, with who brought it', () => {
    const view = bringing({ status: 'running' });
    view.flight[1] = { ...view.flight[1], letter: 'A', revealed: true, wine: { name: 'Chablis', producer: 'Dauvissat', vintage: '2020' }, answer: {} };
    render(<Room start={view} />);
    expect(screen.getByText('Brought by Anna').closest('li').textContent).toContain('Dauvissat — Chablis 2020');
  });

  test('where the prices are shown the host sets their own, and never the one of a bottle somebody else brought', () => {
    const view = bringing({ status: 'running', guessFields: [], showPrices: true });
    view.flight[1] = { ...view.flight[1], letter: 'A', revealed: true, wine: { name: 'Chablis', producer: 'Dauvissat', vintage: '2020' }, answer: { price: 300, currency: 'SEK' } };
    render(<Room start={view} />);
    expect(within(rowOf('Brovia — Barolo Cannubi 2016')).getByLabelText('Price (SEK)')).toBeTruthy();
    expect(within(rowOf('Dauvissat — Chablis 2020')).queryByLabelText('Price (SEK)')).toBeNull();
  });
});

describe('a late bottle of the host\'s', () => {
  const running = (over) => plannedHostView({
    status: 'running', can: { ...plannedHostView().can, arrange: false, start: false }, glasses: [{ letter: 'A', flight: 1, revealed: false }, { letter: 'B', flight: 2, revealed: false }], ...over,
  });
  const posted = () => auth.apiFetch.mock.calls.filter(([, options]) => options && options.method === 'POST').map(([, options]) => JSON.parse(options.body));
  const added = () => posted().map((body) => body.wines);
  // The server's own answer to an add: the tasting, and nothing skipped.
  beforeEach(() => { auth.apiFetch = vi.fn(async () => answer({ tasting: server, added: 1, skipped: [] })); });

  test.each(['bringers', 'helper', 'split'])('asks first where it cannot be taken out again (%s), and goes in the last flight there is', async (keyHolder) => {
    server = running({ mode: keyHolder === 'bringers' ? 'blind' : 'double_blind', keyHolder, bring: keyHolder === 'bringers' });
    // The rows of the others' bottles do not say their flight; the glasses do.
    if (keyHolder === 'bringers') server.flight = [server.flight[0], { revealed: false, letter: null, wine: null, broughtBy: 'Anna' }];
    render(<Room start={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'pick b1' }));
    expect(await screen.findByText(/^b1 gets the next letter, and cannot be taken out again\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(added()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'pick b2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Bottle' }));
    await waitFor(() => expect(added()).toEqual([[{ bottleId: 'b2', flight: 2 }]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('is sent with the stage and the mode this screen shows, for the server to say no to a screen that is behind', async () => {
    server = plannedHostView({ mode: 'blind', keyHolder: 'bringers', bring: true });
    render(<Room start={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'pick b1' }));
    await waitFor(() => expect(posted()).toEqual([{ wines: [{ bottleId: 'b1', flight: 1 }], shown: { status: 'planned', mode: 'blind' } }]));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Move down' })[0].disabled).toBe(false));
  });

  test('where the wines are ranked it goes in the last flight that is still hidden, also where only the glasses say which that is', async () => {
    server = running({
      mode: 'blind', keyHolder: 'bringers', bring: true, method: 'rank',
      glasses: [{ letter: 'A', flight: 1, revealed: false }, { letter: 'B', flight: 2, revealed: false }, { letter: 'C', flight: 3, revealed: true }],
    });
    server.flight = [{ ...server.flight[0], letter: 'C', flight: 3, revealed: true }, { revealed: false, letter: null, wine: null, broughtBy: 'Anna' }];
    render(<Room start={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'pick b1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Bottle' }));
    await waitFor(() => expect(added()).toEqual([[{ bottleId: 'b1', flight: 2 }]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('in a semi-blind tasting asks first too, though the host holds the key: everyone reads at once which wine the new glass is', async () => {
    server = running({ mode: 'semi_blind', keyHolder: 'host' });
    render(<Room start={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'pick b1' }));
    const told = await screen.findByText(/^b1 gets the next letter\. The others see the new glass and the new wine in their list at the same moment/);
    // It can be taken out again here: nothing says that it cannot.
    expect(told.textContent).not.toMatch(/cannot be taken out/);
    fireEvent.click(screen.getByRole('button', { name: 'common.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(added()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'pick b2' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Bottle' }));
    await waitFor(() => expect(added()).toEqual([[{ bottleId: 'b2', flight: 2 }]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('goes in at once where the host holds the key, and before the start: there it can be taken out again', async () => {
    server = running({ mode: 'blind', keyHolder: 'host' });
    const first = render(<Room start={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'pick b1' }));
    await waitFor(() => expect(added()).toHaveLength(1));
    first.unmount();
    for (const [i, mode] of ['blind', 'semi_blind'].entries()) {
      server = plannedHostView({ mode, keyHolder: 'bringers', bring: true });
      const planned = render(<Room start={server} />);
      fireEvent.click(screen.getByRole('button', { name: 'pick b1' }));
      await waitFor(() => expect(added()).toHaveLength(2 + i));
      expect(screen.queryByRole('dialog')).toBeNull();
      planned.unmount();
    }
  });
});

describe('taking a wine out', () => {
  const running = (over) => plannedHostView({
    status: 'running',
    can: { ...plannedHostView().can, arrange: false, start: false, reveal: true, score: true },
    ...over,
  });

  test('is offered in a running tasting whose host holds the key', () => {
    render(<Room start={running({ mode: 'blind', keyHolder: 'host' })} />);
    expect(screen.getByRole('button', { name: 'Remove Tondonia — Rioja 2011' })).toBeTruthy();
  });

  test('asks first once the tasting runs, and says of the last one still hidden that it ends the evening; before the start a wine goes at once', async () => {
    const removals = () => auth.apiFetch.mock.calls.filter(([, options]) => options && options.method === 'DELETE').map(([url]) => url);
    const hiddenBut = (...revealed) => plannedHostView().flight.map((row) => ({ ...row, revealed: revealed.includes(row.id) }));
    const remove = () => fireEvent.click(screen.getByRole('button', { name: 'Remove Tondonia — Rioja 2011' }));
    server = running({ mode: 'blind', keyHolder: 'host', flight: hiddenBut('w-a', 'w-b') });
    const last = render(<Room start={server} />);
    remove();
    const dialog = screen.getByRole('dialog', { name: 'Remove Tondonia — Rioja 2011' });
    expect(within(dialog).getByText('Every wine is then revealed and the results are final. This cannot be undone.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'common.cancel' }));
    expect(removals()).toEqual([]);
    remove();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removals()).toEqual(['/api/tastings/tasting1/wines/w-c']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    last.unmount();

    // Added again it would get the next letter, so this one asks too; the evening goes on, so nothing is said of that.
    server = running({ mode: 'blind', keyHolder: 'host', flight: hiddenBut('w-a') });
    const other = render(<Room start={server} />);
    remove();
    expect(removals()).toHaveLength(1);
    expect(within(screen.getByRole('dialog')).queryByText(/This cannot be undone/)).toBeNull();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(removals()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    other.unmount();

    render(<Room start={plannedHostView({ flight: [plannedHostView().flight[2]] })} />);
    remove();
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(removals()).toHaveLength(3));
  });

  test('names whoever waits for a seat where it ends the evening: they drop out untold', () => {
    const lea = { id: 't-lea', name: 'Lea Waits', role: 'taster', state: 'waiting', place: 1, guest: true, me: false };
    render(<Room start={running({
      mode: 'blind', keyHolder: 'host', seats: 3, tasters: [...plannedHostView().tasters, lea],
      flight: plannedHostView().flight.map((row) => ({ ...row, revealed: row.id !== 'w-c' })),
    })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove Tondonia — Rioja 2011' }));
    expect(within(screen.getByRole('dialog')).getByText('Waiting list: Lea Waits')).toBeTruthy();
  });

  test('is not offered in a running double-blind tasting: the server lets no wine go there', () => {
    render(<Room start={running({ mode: 'double_blind', keyHolder: 'helper' })} />);
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    render(<Room start={running({ mode: 'double_blind', keyHolder: 'split' })} />);
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
  });

  test('is offered before the start, also in a double-blind tasting', () => {
    render(<Room start={plannedHostView({ mode: 'double_blind', keyHolder: 'helper' })} />);
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(3);
  });
});
