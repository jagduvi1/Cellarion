import { useCallback, useState } from 'react';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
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
// The wine search has its own tests; here it is a text field.
vi.mock('../WinePicker', () => ({
  default: ({ onChange }) => <input aria-label="wine search" onChange={(e) => onChange({ bottle: null, wine: null, vintage: '', wineName: e.target.value })} />,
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
// The server's side of an answer: only the fields sent change, text is stored trimmed.
const patchAnswer = (url, options) => {
  const wineId = url.split('/').pop();
  const sent = JSON.parse(options.body).answer;
  const stored = Object.fromEntries(Object.entries(sent).map(([key, value]) => [key, typeof value === 'string' ? value.trim() : value]));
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
