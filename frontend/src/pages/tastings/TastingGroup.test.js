import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { answer, deferred, memoryStorage } from '../../components/tastings/__fixtures__/tasting';

// The page of a tasting group: who has not said yes sees what it means and
// nothing else, only the organiser is offered to decide about it, and the next
// evening is started with what the server gave its name.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('../../components/tastings/__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
let flagOn = true;
vi.mock('../../utils/featureFlags', () => ({ useFeature: () => flagOn }));

const { default: TastingGroup } = await import('./TastingGroup');

const row = (n, over = {}) => ({
  id: `t${n}`, name: `Evening ${n}`, date: '2026-01-15T18:00:00Z', status: 'closed', mode: 'blind', method: 'score', host: { name: 'Hanna' },
  wines: 6, tasters: 5, mine: 'joined', canJoin: false, winners: [], ...over,
});
const member = (id, name, over = {}) => ({ id, name, state: 'joined', owner: false, me: false, tastings: 3, hosted: 1, ...over });
const ORGANISER = { startTasting: true, leave: false, rename: true, invite: true, remove: true, handOver: true, delete: true, removeTasting: true };

/** A group as GET /api/tasting-groups/:id answers a member of it. */
const groupView = (over = {}) => ({
  id: 'g1', name: 'Tuesday Club', owner: { name: 'Hanna' }, counts: { members: 2, tastings: 1 }, me: { memberId: 'm-anna', state: 'joined' },
  can: { startTasting: true, leave: true }, nextName: 'Tuesday Club 2',
  members: [member('m-hanna', 'Hanna', { owner: true }), member('m-anna', 'Anna', { me: true, tastings: 2 })],
  history: { page: 1, pages: 1, rows: [row(1)] }, best: [], guessers: [], ...over,
});
const organisersView = (over = {}) => groupView({
  can: ORGANISER, me: { memberId: 'm-hanna', state: 'joined' }, candidates: [{ userId: 'u-olle', name: 'Olle' }],
  members: [
    member('m-hanna', 'Hanna', { owner: true, me: true, userId: 'u-hanna' }), member('m-anna', 'Anna', { userId: 'u-anna' }),
    { ...member('m-ben', 'Ben', { userId: 'u-ben' }), state: 'invited', tastings: undefined }, { ...member('m-dan', 'Dan', { userId: 'u-dan' }), state: 'declined', tastings: undefined },
  ],
  ...over,
});

let now;
const calls = () => auth.apiFetch.mock.calls.map(([url, options]) => [options?.method || 'GET', url, options?.body ? JSON.parse(options.body) : undefined]);
const sent = () => calls().filter(([method]) => method !== 'GET');
const Where = () => <p data-testid="at">{useLocation().pathname}</p>;
const renderPage = () => render(
  <MemoryRouter initialEntries={['/tastings/groups/g1']}>
    <Where />
    <Routes>
      <Route path="/tastings/groups/:id" element={<TastingGroup />} />
      <Route path="*" element={<p>elsewhere</p>} />
    </Routes>
  </MemoryRouter>,
);
const at = () => screen.getByTestId('at').textContent;
const card = (title) => screen.getByRole('heading', { name: title }).closest('.tasting-card');

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  flagOn = true;
  now = groupView();
  auth = { user: { id: 'u-me' }, apiFetch: vi.fn(async (url, options) => answer(options?.method === 'POST' && url === '/api/tastings' ? { tasting: { id: 't9' } } : { group: now })) };
});
afterEach(() => vi.unstubAllGlobals());

describe('somebody who is invited', () => {
  const invited = (state, decline) => ({ id: 'g1', name: 'Tuesday Club', owner: { name: 'Hanna' }, counts: { members: 4, tastings: 7 }, me: { memberId: 'm-me', state }, can: { respond: true, decline } });

  test('reads who asks and what the members see of each other, and nothing else of the group', async () => {
    now = invited('invited', true);
    renderPage();
    expect(await screen.findByText(/^Hanna invites you to this group\. Its members are invited to its tastings and see its history: who took part, the winning wines and each member's points/)).toBeTruthy();
    expect(screen.getByText('4 members')).toBeTruthy();
    expect(screen.queryByText('New tasting')).toBeNull();
    expect(screen.queryByText('People')).toBeNull();
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Join', 'Decline']);
  });

  test('Join makes them a member on the spot; Decline goes back to the list', async () => {
    now = invited('invited', true);
    const { unmount } = renderPage();
    const join = await screen.findByRole('button', { name: 'Join' });
    // The answer to the yes is the group as a member sees it.
    now = groupView();
    fireEvent.click(join);
    expect(await screen.findByText('People')).toBeTruthy();
    expect(sent()).toEqual([['POST', '/api/tasting-groups/g1/respond', { accept: true }]]);
    unmount();

    now = invited('invited', true);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(at()).toBe('/tastings'));
    expect(sent().at(-1)).toEqual(['POST', '/api/tasting-groups/g1/respond', { accept: false }]);
  });

  test('one who said no can still say yes, and is not asked to say no again', async () => {
    now = invited('declined', false);
    renderPage();
    expect(await screen.findByRole('button', { name: 'Join' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Decline' })).toBeNull();
  });
});

describe('a member', () => {
  test('is offered nothing the organiser decides', async () => {
    renderPage();
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('Tuesday Club');
    expect(screen.queryByRole('searchbox')).toBeNull();
    for (const name of [/^Remove/, 'Make organiser', 'Delete this group']) expect(screen.queryByRole('button', { name })).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave this group' })).toBeTruthy();
    // Who organises it is said, and how many evenings each took part in.
    expect(within(card('People')).getByText('Organiser').closest('li').textContent).toMatch(/^Hanna/);
    expect(within(card('People')).getByText('2 tastings').closest('li').textContent).toMatch(/^Anna/);
  });

  test('starts the next evening: the name the group gives it, when and where', async () => {
    renderPage();
    const form = (await screen.findByRole('button', { name: 'New tasting' })).closest('form');
    expect(within(form).getByLabelText('Name of a new tasting').value).toBe('Tuesday Club 2');
    expect(within(form).getByText(/^Every member is invited/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('When'), { target: { value: '2027-02-06T19:00' } });
    fireEvent.change(within(form).getByLabelText('Where'), { target: { value: ' At mine ' } });
    fireEvent.submit(form);
    await waitFor(() => expect(at()).toBe('/tastings/t9'));
    expect(sent()).toEqual([['POST', '/api/tastings', { group: 'g1', name: 'Tuesday Club 2', date: new Date('2027-02-06T19:00').toISOString(), place: 'At mine', requestKey: expect.stringMatching(/^[0-9a-f]{32}$/) }]]);
  });

  test('starts one evening however often they tap: a start that was never answered is sent again as the same one, and the next time the page is opened it is another', async () => {
    let connected = false;
    auth.apiFetch = vi.fn(async (url, options) => {
      if (options?.method !== 'POST') return answer({ group: now });
      if (!connected) throw new TypeError('Failed to fetch');
      return answer({ tasting: { id: 't9' }, already: true }, 201);
    });
    const { unmount } = renderPage();
    const button = await screen.findByRole('button', { name: 'New tasting' });
    fireEvent.submit(button.closest('form'));
    await screen.findByRole('alert');
    await waitFor(() => expect(button.disabled).toBe(false));
    connected = true;
    fireEvent.submit(button.closest('form'));
    await waitFor(() => expect(at()).toBe('/tastings/t9'));
    unmount();
    renderPage();
    fireEvent.submit((await screen.findByRole('button', { name: 'New tasting' })).closest('form'));
    await waitFor(() => expect(sent()).toHaveLength(3));
    const [first, second, third] = sent().map(([, , body]) => body.requestKey);
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  test('is told why an evening could not be started, and what was typed stays; without the flag none is offered', async () => {
    auth.apiFetch = vi.fn(async (url, options) => (options?.method === 'POST' ? answer({ error: 'This group has been invited to 6 tastings today. Try again tomorrow.', code: 'tasting_group_sends' }, 429) : answer({ group: now })));
    const { unmount } = renderPage();
    const form = (await screen.findByRole('button', { name: 'New tasting' })).closest('form');
    fireEvent.change(within(form).getByLabelText('Name of a new tasting'), { target: { value: 'Barolo night' } });
    fireEvent.submit(form);
    expect((await screen.findByRole('alert')).textContent).toMatch(/6 tastings today/);
    expect(within(form).getByLabelText('Name of a new tasting').value).toBe('Barolo night');
    expect(at()).toBe('/tastings/groups/g1');
    unmount();

    flagOn = false;
    renderPage();
    expect(await screen.findByText('People')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New tasting' })).toBeNull();
  });
});

describe('the evenings', () => {
  const won = (over = {}) => ({ wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016', wineId: 'w1' }, average: 92.5, scale: '100', ...over });

  test('one the reader was at opens; one they missed is a line that names its winner', async () => {
    now = groupView({ history: { page: 1, pages: 1, rows: [row(1), row(2, { mine: null, host: null, winners: [won()] })] } });
    renderPage();
    expect((await screen.findByText('Evening 1')).closest('a').getAttribute('href')).toBe('/tastings/t1');
    const missed = screen.getByText('Evening 2').closest('li');
    expect(screen.getByText('Evening 2').closest('a')).toBeNull();
    expect(within(missed).getByRole('link', { name: 'Brovia — Barolo Cannubi 2016' }).getAttribute('href')).toBe('/wines/w1');
    expect(within(missed).queryByText(/Hosted by/)).toBeNull();
    expect(screen.getByText('Evening 1').closest('li').textContent).toMatch(/Hosted by Hanna/);
  });

  test('a winner reads as it was judged: a score on its scale, an average rank with its flight, and one taster\'s own score not at all', async () => {
    const rows = [
      row(1, { winners: [won({ scale: '20', average: 17.8 })] }),
      row(2, { method: 'rank', winners: [won({ scale: null, average: 1.5, flight: 2 })] }),
      row(3, { winners: [won({ average: null })] }),
      row(4, { status: 'running', winners: [] }),
    ];
    now = groupView({ history: { page: 1, pages: 1, rows } });
    renderPage();
    const figure = (name) => screen.getByText(name).closest('li').querySelector('.tasting-won-figure');
    await screen.findByText('Evening 1');
    expect(figure('Evening 1').textContent).toBe('17.8/20');
    expect(figure('Evening 2').textContent).toBe('Average rank 1.5');
    expect(within(screen.getByText('Evening 2').closest('li')).getByText('Flight 2')).toBeTruthy();
    expect(figure('Evening 3').textContent).toBe('');
    expect(figure('Evening 4')).toBeNull();
  });

  test('an evening to come says whether they have a seat or wait for one, and before a tap on Join what it gets them', async () => {
    now = groupView({ history: { page: 1, pages: 1, rows: [
      row(1, { status: 'planned' }), row(2, { status: 'running', mine: 'waiting' }), row(3, { status: 'planned', mine: 'invited', canJoin: true, offer: 'seat' }),
      row(4, { status: 'planned', mine: null, canJoin: true, offer: 'waiting' }), row(5, { status: 'planned', mine: null }), row(6),
    ] } });
    renderPage();
    await screen.findByText('Evening 1');
    const line = (n) => screen.getByText(`Evening ${n}`).closest('li');
    expect(line(1).textContent).toMatch(/You have a seatPlanned$/);
    expect(line(2).querySelector('.tasting-status').textContent).toBe('Waiting list');
    expect(line(3).textContent).toMatch(/InvitedPlannedJoin$/);
    // The words of a join link and of an invitation, before the tap.
    expect(line(4).textContent).toMatch(/PlannedEvery seat is taken\. If you join, you wait in line for a seat\.Join the waiting list$/);
    for (const n of [5, 6]) expect(line(n).textContent).not.toMatch(/seat|Waiting|Invited|Join/);
    fireEvent.click(within(line(4)).getByRole('button', { name: 'Join the waiting list' }));
    await waitFor(() => expect(at()).toBe('/tastings/t4'));
    expect(sent()).toEqual([['POST', '/api/tastings/t4/seat', undefined]]);
  });

  test('Join takes the seat and goes to the table; where it cannot be had the reader is told and the list is read again', async () => {
    now = groupView({ history: { page: 1, pages: 1, rows: [row(1, { status: 'running', mine: null, canJoin: true, offer: 'seat' })] } });
    const { unmount } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Join' }));
    await waitFor(() => expect(at()).toBe('/tastings/t1'));
    expect(sent()).toEqual([['POST', '/api/tastings/t1/seat', undefined]]);
    unmount();

    auth.apiFetch = vi.fn(async (url, options) => (options?.method === 'POST' ? answer({ error: 'This tasting is full.', code: 'tasting_full' }, 409) : answer({ group: now })));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Join' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/full/);
    await waitFor(() => expect(calls().filter(([method]) => method === 'GET')).toHaveLength(2));
  });

  test('older ones are a page away', async () => {
    now = groupView({ history: { page: 1, pages: 2, rows: [row(1)] } });
    renderPage();
    expect((await screen.findByRole('button', { name: 'Previous' })).disabled).toBe(true);
    now = groupView({ history: { page: 2, pages: 2, rows: [row(31)] } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Evening 31')).toBeTruthy();
    expect(calls().at(-1)[1]).toBe('/api/tasting-groups/g1?page=2');
    expect(screen.getByRole('button', { name: 'Next' }).disabled).toBe(true);
  });

  test('the tables are there once there is something in them: the best wines with the evening each is from, and the best guessers with the same share in the same place', async () => {
    const { unmount } = renderPage();
    await screen.findByText('People');
    expect(screen.queryByText('Best wines')).toBeNull();
    expect(screen.queryByText('Best guessers')).toBeNull();
    unmount();
    // Nor a table in which nobody has a point, as on the results of an evening.
    now = groupView({ guessers: [{ memberId: 'm-hanna', name: 'Hanna', me: false, points: 0, of: 40, tastings: 2 }] });
    const nothing = renderPage();
    await screen.findByText('People');
    expect(screen.queryByText('Best guessers')).toBeNull();
    nothing.unmount();
    now = groupView({
      best: [{ ...won({ scale: '5', average: 4.8 }), scores: 4, tasting: { name: 'Barolo night', date: null } }],
      guessers: [{ memberId: 'm-hanna', name: 'Hanna', me: false, points: 20, of: 40, tastings: 2 }, { memberId: 'm-anna', name: 'Anna', me: true, points: 30, of: 60, tastings: 3 }],
    });
    renderPage();
    expect((await screen.findByText('Barolo night')).closest('li').textContent).toMatch(/Barolo Cannubi 2016.*4\.8★$/);
    const rows = [...card('Best guessers').querySelectorAll('li')];
    expect(rows.map((one) => [one.dataset.place, one.className, one.textContent])).toEqual([['1', '', 'Hanna2 tastings20 of 40 points'], ['1', 'me', 'Anna3 tastings30 of 60 points']]);
  });
});

describe('the organiser', () => {
  beforeEach(() => { now = organisersView(); });
  const gets = () => calls().filter(([method]) => method === 'GET');

  test('sees what a change did from its answer: the page is not worked out a second time', async () => {
    renderPage();
    const olle = await screen.findByRole('button', { name: 'Olle' });
    now = organisersView({ candidates: [], members: [...now.members, { ...member('m-olle', 'Olle', { userId: 'u-olle' }), state: 'invited', tastings: undefined }] });
    fireEvent.click(olle);
    expect(await screen.findByRole('button', { name: 'Remove Olle' })).toBeTruthy();
    expect(gets()).toHaveLength(1);
  });

  test('where a change is answered with another page of the history than the one that is open, or refused, the page is read again', async () => {
    now = organisersView({ history: { page: 1, pages: 2, rows: [row(1)] } });
    renderPage();
    now = organisersView({ history: { page: 2, pages: 2, rows: [row(31)] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await screen.findByText('Evening 31');
    const answers = { POST: () => answer({ group: organisersView({ history: { page: 1, pages: 2, rows: [row(1)] } }), invited: 1, skipped: [] }), GET: () => answer({ group: now }) };
    auth.apiFetch.mockImplementation(async (url, options) => answers[options?.method || 'GET']());
    fireEvent.click(screen.getByRole('button', { name: 'Olle' }));
    await waitFor(() => expect(gets()).toHaveLength(3));
    expect(gets().at(-1)[1]).toBe('/api/tasting-groups/g1?page=2');
    expect(screen.getByText('Evening 31')).toBeTruthy();

    answers.POST = () => answer({ error: 'A group holds at most 40 members.', code: 'tasting_group_full' }, 409);
    fireEvent.click(screen.getByRole('button', { name: 'Olle' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/at most 40/);
    await waitFor(() => expect(gets()).toHaveLength(4));
  });

  test('a page turned while a change is on its way is the one that stays', async () => {
    now = organisersView({ history: { page: 1, pages: 2, rows: [row(1)] } });
    renderPage();
    const olle = await screen.findByRole('button', { name: 'Olle' });
    const slow = deferred();
    auth.apiFetch.mockImplementationOnce(() => slow.promise);
    fireEvent.click(olle);
    const second = organisersView({ history: { page: 2, pages: 2, rows: [row(31)] } });
    now = second;
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Evening 31');
    await act(async () => { slow.resolve(answer({ group: organisersView({ history: { page: 1, pages: 2, rows: [row(1)] } }), invited: 1, skipped: [] })); });
    await waitFor(() => expect(gets().at(-1)[1]).toBe('/api/tasting-groups/g1?page=2'));
    expect(screen.getByText('Evening 31')).toBeTruthy();
  });

  test('a question about somebody whose name is one long word stays on a phone', async () => {
    const name = 'Wolfeschlegelsteinhausenbergerdorffmaier';
    now = organisersView({ members: now.members.map((one) => (one.id === 'm-anna' ? { ...one, name } : one)) });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: `Remove ${name}` }));
    const dialog = () => within(screen.getByRole('dialog'));
    expect(dialog().getByText(`Remove ${name}`).className).toBe('tasting-breaks');
    expect(dialog().getByText(new RegExp(`^${name} is taken out`)).className).toBe('tasting-breaks');
    fireEvent.click(dialog().getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make organiser' }));
    expect(dialog().getByText(new RegExp(`^${name} takes over`)).className).toBe('tasting-breaks');
  });

  test('is offered the people of the group\'s table before anything is typed, and one tap invites', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Olle' }));
    await waitFor(() => expect(sent()).toEqual([['POST', '/api/tasting-groups/g1/invitations', { userIds: ['u-olle'] }]]));
  });

  test('may take out a member or an invitation, never one who said no, and hands the group to a member who has joined', async () => {
    renderPage();
    await screen.findByText('People');
    expect(screen.getAllByRole('button', { name: /^Remove/ }).map((button) => button.getAttribute('aria-label'))).toEqual(['Remove Anna', 'Remove Ben']);
    expect(screen.getAllByRole('button', { name: 'Make organiser' }).map((button) => button.closest('li').textContent)).toEqual([expect.stringMatching(/^Anna/)]);
    fireEvent.click(screen.getByRole('button', { name: 'Make organiser' }));
    expect(screen.getByText('Anna takes over the group and decides who is in it. You stay as a member.')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Make organiser' }));
    await waitFor(() => expect(sent()).toEqual([['PUT', '/api/tasting-groups/g1/owner', { memberId: 'm-anna' }]]));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a question asks for the group as it is now, and closes when the one it is about has gone', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ben' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Ben is taken out of the group. The tastings they were in are not changed.')).toBeTruthy();
    await waitFor(() => expect(calls().filter(([method]) => method === 'GET')).toHaveLength(2));
    // Ben has said yes since: taking him out is another thing than taking the invitation back.
    now = organisersView({ members: now.members.map((one) => (one.id === 'm-ben' ? member('m-ben', 'Ben', { userId: 'u-ben' }) : one)) });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'common.cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove Ben' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toEqual([]);
  });

  test('deletes the group only after typing what it is called', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete this group' }));
    const dialog = screen.getByRole('dialog');
    const yes = within(dialog).getByRole('button', { name: 'Delete' });
    expect(yes.disabled).toBe(true);
    fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'Tuesday Club' } });
    fireEvent.click(yes);
    await waitFor(() => expect(at()).toBe('/tastings'));
    expect(sent()).toEqual([['DELETE', '/api/tasting-groups/g1', undefined]]);
  });

  test('gives it another name by leaving the field, and one that got no answer waits in it', async () => {
    renderPage();
    const field = (await screen.findAllByLabelText('Name'))[0];
    expect(field.value).toBe('Tuesday Club');
    let connected = false;
    auth.apiFetch.mockImplementation(async (url, options) => {
      if (options?.method === 'PATCH' && !connected) throw new TypeError('Failed to fetch');
      if (options?.method === 'PATCH') now = organisersView({ name: JSON.parse(options.body).name });
      return answer({ group: now });
    });
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'Wednesday Club' } });
    fireEvent.blur(field);
    expect(await screen.findByText(/^Kept on this phone/)).toBeTruthy();
    expect(field.value).toBe('Wednesday Club');
    connected = true;
    // Said again until it is heard: the page starts to listen just after the text is there.
    await waitFor(() => {
      window.dispatchEvent(new Event('online'));
      expect(screen.queryByText(/^Kept on this phone/)).toBeNull();
    });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Wednesday Club');
    expect(field.value).toBe('Wednesday Club');
  });
});

describe('a group that cannot be shown', () => {
  test('one that is gone says so in the server\'s words, with the way back', async () => {
    auth.apiFetch = vi.fn(async () => answer({ error: 'This group is not here any more, or you are no longer in it.', code: 'tasting_group_not_found' }, 404));
    renderPage();
    expect(await screen.findByText('This group is not here any more, or you are no longer in it.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /All tastings/ }).getAttribute('href')).toBe('/tastings');
  });

  test('where the server has no tastings at all the page goes to the list, which knows what to do', async () => {
    auth.apiFetch = vi.fn(async () => answer({ error: 'Route not found' }, 404));
    renderPage();
    await waitFor(() => expect(at()).toBe('/tastings'));
  });

  test('one that could not be fetched can be asked for again', async () => {
    let connected = false;
    auth.apiFetch = vi.fn(async () => { if (!connected) throw new TypeError('Failed to fetch'); return answer({ group: now }); });
    renderPage();
    const again = await screen.findByRole('button', { name: 'Retry' });
    connected = true;
    fireEvent.click(again);
    expect(await screen.findByText('People')).toBeTruthy();
  });

  test('an answer that arrives after a newer one changes nothing', async () => {
    const slow = deferred();
    now = groupView({ history: { page: 1, pages: 2, rows: [row(1)] } });
    renderPage();
    await screen.findByText('Evening 1');
    auth.apiFetch.mockImplementationOnce(() => slow.promise);
    fireEvent.click(screen.getByRole('button', { name: 'Leave this group' }));
    now = groupView({ history: { page: 2, pages: 2, rows: [row(31)] } });
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Evening 31')).toBeTruthy();
    await act(async () => { slow.resolve(answer({ group: groupView() })); });
    expect(screen.getByText('Evening 31')).toBeTruthy();
  });
});
