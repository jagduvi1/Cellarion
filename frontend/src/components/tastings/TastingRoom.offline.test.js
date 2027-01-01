import { render, screen, fireEvent, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, tastingView, answer, memoryStorage } from './__fixtures__/tasting';
import { memberSession } from '../../utils/tastingSession';

// What the page says of a lost connection, "what you enter is kept on this
// phone and sent when it is back", is true of the forms too: what a bottle
// cost or a wine is, and the evening's name, place and date. Nor is a form lost
// where the page takes it away with somebody still typing in it.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: TastingRoom } = await import('./TastingRoom');

const NO_ANSWER = { country: null, region: null, appellation: '', grapes: [], producer: '', vintage: '', price: null, currency: null };
const KEPT = 'Kept on this phone. It is sent as soon as there is a connection.';
/** Anna's running blind tasting: she brought the wine in glass C, and the price is guessed. */
const bringing = (over = {}) => tastingView({
  bring: true, keyHolder: 'bringers', guessFields: [{ field: 'price', points: 10 }], currency: 'SEK', can: { ...tastingView().can, bring: true },
  myWines: [{ id: 'my-1', letter: 'C', wine: { name: 'Gran Reserva', producer: 'Tondonia', vintage: '2011' }, answer: { ...NO_ANSWER, vintage: '2011' } }],
  ...over,
});

// The tasting as the server has it, whether it is reached at all, and what it was sent.
let view;
let online;
let refuse;
let sent;
let page;
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const openPage = async (onGone = vi.fn()) => {
  page = render(
    <MemoryRouter>
      <TastingRoom session={memberSession(auth.apiFetch, 'u1')} id="tasting1" backTo="/tastings" backLabel="All tastings" onGone={onGone} />
    </MemoryRouter>,
  );
  await tick(0);
};
const reconnect = async () => {
  online = true;
  await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
};
const enter = async (field, value) => {
  act(() => { field.focus(); });
  fireEvent.change(field, { target: { value } });
  await act(async () => { field.blur(); await vi.advanceTimersByTimeAsync(0); });
};
const price = () => within(screen.getByRole('heading', { name: 'Your bottle' }).closest('section')).getByLabelText('Price (SEK)');
const onPhone = () => localStorage.keys().map((key) => localStorage.getItem(key)).join();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('localStorage', memoryStorage());
  online = true;
  refuse = null;
  sent = [];
  view = bringing();
  auth = {
    user: { id: 'u1', preferences: {} },
    apiFetch: vi.fn(async (path, options = {}) => {
      if (!online) throw new TypeError('Failed to fetch');
      if (options.method === 'PATCH') {
        const body = JSON.parse(options.body);
        if (refuse) return answer(...refuse);
        sent.push([path.replace('/api/tastings/tasting1', ''), body]);
        view = body.answer
          ? { ...view, version: view.version + 1, myWines: view.myWines.map((row) => ({ ...row, answer: { ...row.answer, ...body.answer, currency: 'SEK' } })) }
          : { ...view, version: view.version + 1, ...body };
        return answer({ tasting: view });
      }
      if (options.method === 'DELETE') return answer(path.endsWith('/me') ? { left: true } : { deleted: true });
      if (path.endsWith('/vocabulary')) return answer({ countries: [], regions: [], grapes: [] });
      const held = /[?&]v=(\d+)/.exec(path);
      return held && Number(held[1]) === view.version ? answer({ unchanged: true }) : answer({ tasting: view });
    }),
  };
});
afterEach(() => { page.unmount(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('what a bottle cost, typed in without a connection', () => {
  test('stays in the field, which says it is kept, and is sent when the connection is back', async () => {
    await openPage();
    online = false;
    await tick(4100);
    expect(screen.getByText(/What you enter is kept on this phone and sent when it is back/)).toBeTruthy();
    await enter(price(), '45');
    expect(price().value).toBe('45');
    expect(within(price().closest('details')).getByText(KEPT)).toBeTruthy();
    // It is not lost, so nothing says it has to be done again.
    expect(screen.queryByRole('alert')).toBeNull();
    await tick(20000);
    expect(price().value).toBe('45');

    await reconnect();
    expect(sent).toEqual([['/my-wines/my-1', { answer: { price: 45 } }]]);
    expect(price().value).toBe('45');
    expect(screen.queryByText(KEPT)).toBeNull();
    expect(onPhone()).toBe('');
    await tick(20000);
    expect(sent).toHaveLength(1);
  });

  test('is sent from another tab too, and also where the browser never says that the connection is back', async () => {
    await openPage();
    online = false;
    await enter(price(), '45');
    fireEvent.click(screen.getByRole('tab', { name: 'Results 1' }));
    await tick(0);
    online = true;
    await tick(6100);
    expect(sent).toEqual([['/my-wines/my-1', { answer: { price: 45 } }]]);
    fireEvent.click(screen.getByRole('tab', { name: 'Score' }));
    await tick(0);
    expect(price().value).toBe('45');
  });

  test('survives the page being closed: the next visit shows it and sends it', async () => {
    await openPage();
    online = false;
    await enter(price(), '45');
    page.unmount();
    await tick(0);
    expect(onPhone()).toContain('45');
    online = true;
    await openPage();
    expect(sent).toEqual([['/my-wines/my-1', { answer: { price: 45 } }]]);
    expect(price().value).toBe('45');
    expect(onPhone()).toBe('');
  });

  test('is sent as it was typed last, not as it stood when the connection went', async () => {
    await openPage();
    online = false;
    await enter(price(), '45');
    await enter(price(), '54');
    await reconnect();
    expect(sent).toEqual([['/my-wines/my-1', { answer: { price: 54 } }]]);
  });

  test('gives way to what is on record when the server says no, and the page says why', async () => {
    await openPage();
    online = false;
    await enter(price(), '45');
    refuse = [{ error: 'That wine is revealed already.', code: 'tasting_wine_revealed' }, 409];
    await reconnect();
    expect(price().value).toBe('');
    expect(screen.getByRole('alert').textContent).toContain('That wine is revealed already.');
    expect(onPhone()).toBe('');
    await tick(20000);
    expect(sent).toEqual([]);
  });

  test('is kept as well while the server is in trouble or asks to wait: that is no answer to it', async () => {
    await openPage();
    for (const status of [503, 429]) {
      refuse = [{ error: 'Try later' }, status];
      await enter(price(), String(status));
      expect([price().value, screen.queryByRole('alert')]).toEqual([String(status), null]);
    }
    refuse = null;
    await tick(6100);
    expect(sent).toEqual([['/my-wines/my-1', { answer: { price: 429 } }]]);
  });

  test('does not stay on the phone of somebody who left, nor once the tasting is closed', async () => {
    const onGone = vi.fn();
    await openPage(onGone);
    online = false;
    await enter(price(), '45');
    // Closed on the host's phone before this one found its way back.
    auth.apiFetch.mockImplementation(async () => answer({ tasting: { ...view, version: 9, status: 'closed' } }));
    await tick(4100);
    expect(onPhone()).toBe('');
    page.unmount();

    view = bringing();
    auth.apiFetch.mockImplementation(async (path, options = {}) => {
      if (options.method === 'PATCH') throw new TypeError('Failed to fetch');
      if (path.endsWith('/vocabulary')) return answer({ countries: [], regions: [], grapes: [] });
      return options.method === 'DELETE' ? answer({ left: true }) : answer({ tasting: view });
    });
    await openPage(onGone);
    await enter(price(), '45');
    expect(onPhone()).toContain('45');
    fireEvent.click(screen.getByRole('button', { name: 'Leave this tasting' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Leave' })); await vi.advanceTimersByTimeAsync(0); });
    expect(onGone).toHaveBeenCalled();
    expect(onPhone()).toBe('');
  });
});

describe('setting a tasting up without a connection', () => {
  const field = (name) => screen.getByLabelText(name);
  beforeEach(() => { view = plannedHostView({ showPrices: true, currency: 'SEK', place: 'At home' }); });

  test('a text stays in its field and is sent when the connection is back; a choice goes back to what it was, and says so', async () => {
    await openPage();
    online = false;
    await enter(field('Theme'), 'Nebbiolo under 400 kr ');
    await enter(field('When'), '2027-01-15T19:00');
    await enter(field('Prices are in'), 'eur');
    expect([field('Theme').value, field('When').value, field('Prices are in').value]).toEqual(['Nebbiolo under 400 kr', '2027-01-15T19:00', 'EUR']);
    expect(screen.getAllByText(KEPT)).toHaveLength(3);
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('radio', { name: /^Double blind/ })); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByRole('radio', { name: /^Blind/ }).checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toMatch(/could not be reached/);

    await reconnect();
    expect(sent).toEqual([['', { theme: 'Nebbiolo under 400 kr' }], ['', { date: new Date('2027-01-15T19:00').toISOString() }], ['', { currency: 'EUR' }]]);
    expect(field('Theme').value).toBe('Nebbiolo under 400 kr');
    expect(screen.queryByText(KEPT)).toBeNull();
    expect(onPhone()).toBe('');
  });

  test('the page promises no more than that: what is chosen here is not kept', async () => {
    await openPage();
    online = false;
    await tick(6100);
    expect(screen.queryByText(/What you enter is kept on this phone/)).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/could not be reached/);
  });

  test('a text the server refuses gives way to the one there was, and an emptied name is never sent', async () => {
    await openPage();
    refuse = [{ error: 'place too long' }, 400];
    await enter(field('Where'), 'Far away');
    expect(field('Where').value).toBe('At home');
    expect(screen.getByRole('alert').textContent).toContain('place too long');
    refuse = null;
    const [name] = screen.getAllByLabelText('Name'); // the evening's: people on paper are added by theirs, further down
    await enter(name, '  ');
    expect(name.value).toBe('Friday flight');
    expect(sent).toEqual([]);
  });
});

describe('the bill of a closed evening, kept without a connection', () => {
  const amount = () => screen.getByLabelText('Cost of the evening', { selector: 'input' });
  const NO_COST = { total: null, heads: 3, share: null, gone: 0, mine: { inSplit: true, paid: false }, people: plannedHostView().tasters.map(({ id }) => ({ id, inSplit: true, paid: false })) };

  const toHost = async () => { fireEvent.click(screen.getByRole('tab', { name: 'Host' })); await tick(0); };
  const noted = (total) => ({ ...view, version: view.version + 1, cost: { ...view.cost, total, share: total / 3 } });

  beforeEach(() => {
    view = plannedHostView({ status: 'closed', currency: 'SEK', glasses: [], can: { cost: true, delete: true }, cost: NO_COST });
    // As the server has it (backend services/tastingCost.planCost): a total its writer has not seen is not written over.
    auth.apiFetch.mockImplementation(async (path, options = {}) => {
      if (!online) throw new TypeError('Failed to fetch');
      if (options.method !== 'PATCH') return answer({ tasting: view });
      const body = JSON.parse(options.body);
      sent.push([path.replace('/api/tastings/tasting1', ''), body]);
      if (body.shown && ![...body.shown.totals, body.total].includes(view.cost.total)) return answer({ error: 'The tasting changed while you were working.', code: 'tasting_changed' }, 409);
      view = noted(body.total);
      return answer({ tasting: view });
    });
  });

  test('is sent when it is back, also on the next visit, though every other form is done with', async () => {
    await openPage();
    await toHost();
    online = false;
    await enter(amount(), '300');
    expect([amount().value, screen.getByText(KEPT) !== null]).toEqual(['300', true]);
    page.unmount();
    online = true;
    await openPage();
    await toHost();
    expect(sent).toEqual([['/cost', { total: 300, shown: { totals: [null], currencies: ['SEK'] } }]]);
    expect(screen.getByText('300 SEK between 3 people, 100 SEK each')).toBeTruthy();
    expect(onPhone()).toBe('');
  });

  test('gives way to the total that was noted on another screen meanwhile, and the page says so', async () => {
    await openPage();
    await toHost();
    online = false;
    await enter(amount(), '2940');
    page.unmount();
    // At home, on the laptop: the right one. Everybody has read their share of it by now.
    view = noted(3120);
    online = true;
    await openPage();
    await toHost();
    await tick(0);
    expect(amount().value).toBe('3120');
    expect(screen.getByRole('alert').textContent).toMatch(/changed while you were working/);
    expect([view.cost.total, onPhone()]).toEqual([3120, '']);
    await tick(20000);
    expect(sent).toHaveLength(1);
  });

  test('corrected before the connection is back goes in over the one that was typed first, whether that got through or not', async () => {
    await openPage();
    await toHost();
    online = false;
    await enter(amount(), '290');
    // It did, and only the answer was lost.
    view = noted(290);
    await enter(amount(), '300');
    await reconnect();
    expect(sent).toEqual([['/cost', { total: 300, shown: { totals: [null, 290], currencies: ['SEK'] } }]]);
    expect([amount().value, screen.queryByRole('alert')]).toEqual(['300', null]);
  });
});

describe('what is still being typed when the stage turns on another device', () => {
  const type = (field, value) => { act(() => { field.focus(); }); fireEvent.change(field, { target: { value } }); };
  const turn = async (status, more) => { view = { ...view, ...more, status, version: view.version + 1 }; await tick(6100); };
  const hidden = tastingView().glasses.map((g) => ({ letter: g.letter, flight: 1, revealed: false, wine: null, my: null, scoredBy: [] }));
  const cost = { total: null, heads: 3, share: null, gone: 0, mine: { inSplit: true, paid: false }, people: [] };

  test('an amount in the cost field is saved, though the results take the place of the card it stood in', async () => {
    view = plannedHostView({ status: 'running', currency: 'SEK', glasses: hidden, cost, can: { ...plannedHostView().can, cost: true, start: false } });
    await openPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
    await tick(0);
    type(screen.getByLabelText('Cost of the evening', { selector: 'input' }), '2940');
    await turn('revealed', { glasses: [] });
    expect(screen.getByRole('tab', { name: 'Results' }).getAttribute('aria-selected')).toBe('true');
    expect(sent).toEqual([['/cost', { total: 2940, shown: { totals: [null], currencies: ['SEK'] } }]]);
    // One they only stood in, or typed back to what it was, is nothing they said.
    fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
    await tick(0);
    type(screen.getByLabelText('Cost of the evening', { selector: 'input' }), '');
    await turn('closed');
    expect(sent).toHaveLength(1);
  });

  test('so is what the evening is called, though the setup is over', async () => {
    view = plannedHostView();
    await openPage();
    type(screen.getAllByLabelText('Name')[0], 'Barolo night');
    await turn('running', { glasses: hidden, can: { ...plannedHostView().can, start: false } });
    expect(sent).toEqual([['', { name: 'Barolo night' }]]);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Barolo night');
  });
});

describe('what the page says of a lost connection once the evening is over', () => {
  const banner = () => document.querySelector('.tasting-banner').textContent;
  const writeup = { text: '', published: false, token: null, publishedAt: null, editedAt: null, takenDown: false, page: { name: 'Friday flight', date: null, mode: 'blind', method: 'score', scale: '100', text: '', wines: [] } };
  const cost = { total: null, heads: 3, share: null, gone: 0, mine: { inSplit: true, paid: false }, people: [] };
  const over = (status, more) => plannedHostView({ status, currency: 'SEK', glasses: [], can: { cost: true, delete: true, ...more.can }, cost, ...more });
  const lose = async () => {
    await openPage();
    online = false;
    fireEvent.click(screen.getByRole('tab', { name: 'Host' }));
    await tick(0);
  };

  test('in a closed tasting it promises to send nothing: a write-up goes out when its host presses the button, and by no connection', async () => {
    view = over('closed', { can: { writeup: true, publish: true }, writeup });
    await lose();
    fireEvent.change(screen.getByRole('textbox', { name: /^How the evening went/ }), { target: { value: 'What an evening' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); await vi.advanceTimersByTimeAsync(0); });
    expect(banner()).toMatch(/could not be reached/);
    expect(screen.queryByText(/sent when it is back/)).toBeNull();
    await reconnect();
    await tick(20000);
    expect(auth.apiFetch.mock.calls.filter(([, options = {}]) => options.method === 'PUT')).toHaveLength(1);
  });

  test('with the results in, what a host still enters is sent when it is back, and that is said', async () => {
    view = over('revealed', {});
    await lose();
    expect(banner()).toMatch(/kept on this phone and sent when it is back/);
  });
});
