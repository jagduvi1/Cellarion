import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { answer, deferred, memoryStorage, plannedHostView, tastingView } from './__fixtures__/tasting';

// The seats of a tasting and the waiting list for them: the host's number and
// the line beside the people, and the lobby of whoever is asked to come, waits,
// or has a seat.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));

const { default: PeoplePanel } = await import('./PeoplePanel');
const { default: TastingRoom } = await import('./TastingRoom');

const person = (id, name, over = {}) => ({ id, name, role: 'taster', state: 'joined', guest: false, me: false, ...over });
const sent = () => auth.apiFetch.mock.calls.map(([url, options = {}]) => [options.method, url, options.body && JSON.parse(options.body)]);

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  auth = { user: { id: 'u1' }, apiFetch: vi.fn(async () => answer({})) };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the host', () => {
  const act_ = vi.fn(async (call) => { await call; return {}; });
  beforeEach(() => act_.mockClear());
  const seatsField = () => screen.getByLabelText('Seats, you included');
  const type = (text) => { fireEvent.focus(seatsField()); fireEvent.change(seatsField(), { target: { value: text } }); };
  const host = (over = {}) => {
    const view = plannedHostView(over);
    return { ...view, can: { ...view.can, seat: true, ...over.can } };
  };

  test('sets the number of seats by leaving the field, and an empty field is no limit', async () => {
    const { rerender } = render(<PeoplePanel tasting={host()} act={act_} />);
    expect(seatsField().value).toBe('');
    expect(screen.queryByText(/Seats taken/)).toBeNull();
    type('12');
    expect(auth.apiFetch).not.toHaveBeenCalled();
    await act(async () => { fireEvent.blur(seatsField()); });
    expect(sent()).toEqual([['PATCH', '/api/tastings/tasting1', { seats: 12 }]]);
    // What the page shows until the answer is in.
    expect(act_.mock.calls[0][1]).toEqual({ seats: 12 });

    rerender(<PeoplePanel tasting={host({ seats: 12 })} act={act_} />);
    expect(screen.getByRole('status').textContent).toBe('Seats taken: 3 of 12');
    type('');
    await act(async () => { fireEvent.blur(seatsField()); });
    expect(sent()[1]).toEqual(['PATCH', '/api/tastings/tasting1', { seats: null }]);
  });

  test('a number there cannot be gives way to the one there was, and is not sent', async () => {
    render(<PeoplePanel tasting={host({ seats: 12 })} act={act_} />);
    for (const wrong of ['0', '61', 'ab', '-3']) {
      type(wrong);
      await act(async () => { fireEvent.blur(seatsField()); });
      expect(seatsField().value).toBe('12');
    }
    // The same number again is nothing new.
    type('12');
    await act(async () => { fireEvent.blur(seatsField()); });
    expect(auth.apiFetch).not.toHaveBeenCalled();
  });

  test('a number that did not get through stays in the field and is said to be kept', async () => {
    const lost = vi.fn(async () => false);
    render(<PeoplePanel tasting={host()} act={lost} />);
    type('8');
    await act(async () => { fireEvent.blur(seatsField()); });
    expect(seatsField().value).toBe('8');
    expect(screen.getByText(/Kept on this phone/)).toBeTruthy();
  });

  const line = (over = {}) => host({
    seats: 3,
    status: 'running',
    tasters: [
      ...plannedHostView().tasters.slice(0, 2),
      person('t-pia', 'Pia', { guest: true, waited: true }),
      person('t-lea', 'Lea', { state: 'waiting', place: 2 }),
      person('t-gus', 'Gus', { state: 'waiting', place: 1, guest: true }),
    ],
    ...over,
  });

  test('sees the line in its order, apart from the people with a seat, and nobody in it is offered as the helper', () => {
    render(<PeoplePanel tasting={line({ status: 'planned', mode: 'double_blind', keyHolder: 'helper' })} act={act_} />);
    const waiting = screen.getByRole('heading', { name: 'Waiting list' }).parentElement;
    expect(within(waiting).getAllByRole('listitem').map((row) => row.textContent)).toEqual(['1GusGuestGive a seat', '2LeaGive a seat']);
    expect(within(waiting).queryByRole('button', { name: 'Make helper' })).toBeNull();
    const [people] = screen.getAllByRole('list');
    expect(people.textContent).not.toMatch(/Gus|Lea/);
    // A guest has no notification to tell them: the host sees who got their seat from the line.
    expect(within(people).getByText('Pia').closest('li').textContent).toContain('From the waiting list');
  });

  test('gives a seat to anybody in the line, first or not, and takes anybody off it after a question', async () => {
    const slow = deferred();
    auth.apiFetch.mockImplementationOnce(() => slow.promise);
    render(<PeoplePanel tasting={line()} act={act_} />);
    fireEvent.click(screen.getByRole('button', { name: 'Give a seat: Lea' }));
    // The line moves with the answer: until it is in, the next tap would be a guess.
    expect(screen.getByRole('button', { name: 'Give a seat: Gus' }).disabled).toBe(true);
    await act(async () => { slow.resolve(answer({})); });
    expect(sent()).toEqual([['PUT', '/api/tastings/tasting1/tasters/t-lea/seat', undefined]]);

    fireEvent.click(screen.getByRole('button', { name: 'Remove Gus' }));
    expect(auth.apiFetch).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove' })); });
    expect(sent()[1]).toEqual(['DELETE', '/api/tastings/tasting1/tasters/t-gus', undefined]);
  });

  test('once the tasting is closed there is no number to set, and without anybody waiting no list of them', () => {
    render(<PeoplePanel tasting={plannedHostView({ status: 'closed', can: { edit: false } })} act={act_} />);
    expect(screen.queryByLabelText('Seats, you included')).toBeNull();
    expect(screen.queryByText('Waiting list')).toBeNull();
  });
});

describe('everyone else', () => {
  let view;
  let session;
  const lobbyView = (me, over = {}) => tastingView({
    status: 'planned',
    seats: 3,
    glasses: null,
    me: { ...tastingView().me, place: null, offer: null, ...me },
    can: { ...tastingView().can, score: false, respond: me.state === 'invited' },
    tasters: [person('t-host', 'Hanna', { role: 'host' }), person('t-me', 'Me', { me: true, state: me.state })],
    ...over,
  });
  const renderRoom = async () => {
    render(
      <MemoryRouter initialEntries={['/tastings/guest/tasting1']}>
        <TastingRoom session={session} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={vi.fn()} />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { name: 'Friday flight' });
  };
  beforeEach(() => {
    session = { by: 'u1', guest: false, load: vi.fn(async () => answer({ tasting: view })), leave: vi.fn(async () => answer({ left: true })) };
  });

  test('an invitation to a full tasting says that a yes is a place in the line, before it is given', async () => {
    view = lobbyView({ state: 'invited', offer: 'waiting' });
    await renderRoom();
    expect(screen.getByText('Every seat is taken. If you join, you wait in line for a seat.')).toBeTruthy();
    expect(screen.getByText('Seats taken: 3 of 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Join' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Join the waiting list' }));
    expect(sent()).toEqual([['POST', '/api/tastings/tasting1/respond', { accept: true }]]);
  });

  test('a seat that is free for the line is not counted out to somebody who is told every seat is taken', async () => {
    view = lobbyView({ state: 'invited', offer: 'waiting' }, { counts: { wines: 3, flights: 1, tasters: 2, revealed: 0 } });
    await renderRoom();
    expect(screen.getByText(/^Every seat is taken/)).toBeTruthy();
    expect(screen.queryByText(/Seats taken/)).toBeNull();
  });

  test('an invitation with a seat to it reads as it does without a limit, and how many are taken', async () => {
    view = lobbyView({ state: 'invited', offer: 'seat' }, { seats: 5 });
    await renderRoom();
    expect(screen.getByRole('button', { name: 'Join' })).toBeTruthy();
    expect(screen.getByText('Seats taken: 3 of 5')).toBeTruthy();
    expect(screen.queryByText(/Every seat is taken/)).toBeNull();
  });

  test.each(['planned', 'running'])('somebody waiting sees their number, can leave, and has nothing to score or bring (%s)', async (status) => {
    view = lobbyView({ state: 'waiting', place: 2 }, { status, bring: true });
    await renderRoom();
    expect(screen.getByRole('status').textContent).toBe('You are number 2 on the waiting list. This page shows it when a seat is yours.');
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText('Your bottle')).toBeNull();
    // Nobody is named to them, and nothing asks them to answer.
    expect(screen.queryByRole('heading', { name: 'People' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(screen.queryByText(/Nobody can notify a guest/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Leave this tasting' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Leave' })); });
    expect(session.leave).toHaveBeenCalledWith('tasting1');
  });

  test.each([
    ['is told where to sign in', null, true],
    ['and who has signed in is not sent there again', { id: 'u1' }, false],
  ])('a waiting guest is told that nobody can notify them, %s', async (_, user, offered) => {
    auth.user = user;
    session = { ...session, by: 'guest', guest: true };
    view = lobbyView({ state: 'waiting', place: 1, guest: true });
    await renderRoom();
    expect(screen.getByText('Nobody can notify a guest, so open this page again before the evening.')).toBeTruthy();
    const link = screen.queryByRole('link', { name: 'Sign in to join with it' });
    expect(link && link.getAttribute('href')).toBe(offered ? '/login' : null);
  });

  test('the seat they waited for turns the page into the lobby of somebody who comes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    view = lobbyView({ state: 'waiting', place: 1 });
    await renderRoom();
    view = { ...lobbyView({ state: 'joined' }), version: 6 };
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(screen.queryByText(/on the waiting list/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'People' })).toBeTruthy();
    expect(screen.getByText('Seats taken: 3 of 3')).toBeTruthy();
  });
});
