import { render, screen, fireEvent, act as settle, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { plannedHostView, tastingView, answer, deferred } from './__fixtures__/tasting';

// What the evening cost: the host's card, where one total is noted, who shares
// it and who has paid, and "your share" above everybody's results. The figures
// and who may read them are the server's (backend services/tastingCost).

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

let auth;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../WinePicker', () => ({ default: () => <input aria-label="wine search" /> }));

const { default: CostPanel } = await import('./TastingCost');
const { default: HostPanel } = await import('./HostPanel');
const { default: TastingResults } = await import('./TastingResults');

const COST = {
  total: 2940, heads: 3, share: 980, gone: 0, mine: { inSplit: true, paid: false },
  people: [{ id: 't-host', inSplit: true, paid: false }, { id: 't-me', inSplit: true, paid: true }, { id: 't-ben', inSplit: false, paid: false }],
};
/** The host's tasting with the results in; `cost` is laid over the figures above. */
const hosted = ({ cost = {}, ...over } = {}) => plannedHostView({
  status: 'revealed', currency: 'SEK', can: { ...plannedHostView().can, arrange: false, start: false, cost: true },
  glasses: [], cost: { ...COST, ...cost }, ...over,
});
const priced = (prices) => plannedHostView().flight.map((row, i) => ({ ...row, answer: { ...row.answer, ...prices[i] } }));

let act;
let lookAgain;
const sent = () => auth.apiFetch.mock.calls.map(([path, { method, body }]) => [method, path.replace('/api/tastings/tasting1', ''), JSON.parse(body)]);
const show = (tasting) => <CostPanel tasting={tasting} act={act} lookAgain={lookAgain} />;
const amount = () => screen.getByLabelText('Cost of the evening', { selector: 'input' });
const enter = async (field, value) => {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  await settle(async () => { fireEvent.blur(field); });
};
const press = (name) => settle(async () => { fireEvent.click(screen.getByRole('button', { name })); });

beforeEach(() => {
  auth = { user: { id: 'u1', preferences: { currency: 'EUR' } }, apiFetch: vi.fn(async () => answer({})) };
  act = vi.fn(async (call) => { await call; return {}; });
  lookAgain = vi.fn();
});

describe('the total', () => {
  test('is read with spaces, with a comma or a point, and with either of them between the thousands', async () => {
    render(show(hosted()));
    for (const [text, total] of [['2 940,50', 2940.5], ['2940.5', 2940.5], ['2,940', undefined], ['3,120', 3120], ['3.120,75', 3120.75], ['1 234 567', 1234567], ['0', null], ['', null]]) {
      auth.apiFetch.mockClear();
      await enter(amount(), text);
      expect([text, sent()]).toEqual([text, total === undefined ? [] : [['PATCH', '/cost', { total, shown: { totals: [2940], currencies: ['SEK'] } }]]]);
    }
  });

  test('one that says no amount, or more than there can be, gives way to the one there was', async () => {
    render(show(hosted()));
    for (const text of ['about 300', '12,345.6.7', '-5', '99999999']) {
      await enter(amount(), text);
      expect(amount().value).toBe('2940');
    }
    expect(sent()).toEqual([]);
  });

  test('Enter saves it too, and a field somebody only stood in saves nothing over what it has become', async () => {
    const { rerender } = render(show(hosted()));
    fireEvent.focus(amount());
    rerender(show(hosted({ cost: { total: 3000 } })));
    await settle(async () => { fireEvent.blur(amount()); });
    expect(sent()).toEqual([]);
    expect(amount().value).toBe('3000');
    amount().focus();
    fireEvent.change(amount(), { target: { value: '3100' } });
    await settle(async () => { fireEvent.keyDown(amount(), { key: 'Enter' }); });
    expect(sent()).toEqual([['PATCH', '/cost', { total: 3100, shown: { totals: [3000], currencies: ['SEK'] } }]]);
    // One that becomes another while they type is not what they found there: the server is told so, and refuses.
    amount().focus();
    fireEvent.change(amount(), { target: { value: '3200' } });
    rerender(show(hosted({ cost: { total: 3050 } })));
    await settle(async () => { fireEvent.blur(amount()); });
    expect(sent()[1]).toEqual(['PATCH', '/cost', { total: 3200, shown: { totals: [3000], currencies: ['SEK'] } }]);
  });

  test('brings along the currency beside it where the tasting has none, the host\'s own until they choose another', async () => {
    render(show(hosted({ currency: null, cost: { total: null, share: null } })));
    const currency = () => screen.getByLabelText('Prices are in');
    expect(currency().value).toBe('EUR');
    await enter(amount(), '100');
    await enter(currency(), 'sek');
    await enter(currency(), 'kronor');
    // The field offers the host's own; that the tasting has none is what they were shown of it.
    const shown = { totals: [null], currencies: [null] };
    expect(sent().map(([, , body]) => body)).toEqual([{ total: 100, currency: 'EUR', shown }, { currency: 'SEK', shown }]);
  });

  test('typed and corrected before there is an answer, both go in one piece and in their order', async () => {
    const first = deferred();
    auth.apiFetch.mockImplementationOnce(() => first.promise);
    render(show(hosted({ currency: null, cost: { total: null, share: null } })));
    await enter(amount(), '100');
    await enter(screen.getByLabelText('Prices are in'), 'NOK');
    expect(sent()).toHaveLength(1);
    await settle(async () => { first.resolve(answer({})); });
    // The first may have got through or not: either is what the second was typed over.
    expect(sent().map(([, , body]) => body)).toEqual([
      { total: 100, currency: 'EUR', shown: { totals: [null], currencies: [null] } },
      { total: 100, currency: 'NOK', shown: { totals: [null, 100], currencies: [null, 'EUR'] } },
    ]);
  });

  test('is in the currency that stands: the one a price was guessed in, and the one the closed results show', () => {
    const field = () => screen.queryByLabelText('Prices are in');
    const { rerender } = render(show(hosted()));
    expect(field()).not.toBeNull();
    rerender(show(hosted({ guessFields: [{ field: 'price', points: 10 }] })));
    expect(field()).toBeNull();
    rerender(show(hosted({ status: 'closed', showPrices: true })));
    expect(field()).toBeNull();
    rerender(show(hosted({ status: 'closed' })));
    expect(field()).not.toBeNull();
  });
});

describe('the wines\' prices', () => {
  const flight = priced([{ price: 600, currency: 'SEK' }, { price: 900.5, currency: null }, { price: 70, currency: 'EUR' }]);

  test('are added up on a tap: the ones in the tasting\'s currency, and never a bottle somebody else brought', async () => {
    const { rerender } = render(show(hosted({ flight })));
    await press("Use the wines' prices: 1,500.50 SEK");
    expect(sent()).toEqual([['PATCH', '/cost', { total: 1500.5, shown: { totals: [2940], currencies: ['SEK'] } }]]);
    // A bottle that was faulty was paid for like the others.
    rerender(show(hosted({ flight: flight.map((row, i) => (i ? row : { ...row, faulty: true })) })));
    expect(screen.getByRole('button', { name: "Use the wines' prices: 1,500.50 SEK" })).toBeTruthy();
    rerender(show(hosted({ bring: true, flight: flight.map((row, i) => (i ? { ...row, broughtBy: i === 1 ? 'Ben' : null } : row)) })));
    expect(screen.getByRole('button', { name: "Use the wines' prices: 600 SEK" })).toBeTruthy();
  });

  test('are not offered where they are the total already, or no wine has one', () => {
    const offered = () => screen.queryByRole('button', { name: /^Use the wines/ });
    const { rerender } = render(show(hosted({ flight, cost: { total: 1500.5 } })));
    expect(offered()).toBeNull();
    rerender(show(hosted()));
    expect(offered()).toBeNull();
    // Rows of other people's bottles hold nothing to add.
    rerender(show(hosted({ flight: [{ revealed: false, letter: null, wine: null, broughtBy: 'Ben' }] })));
    expect(offered()).toBeNull();
  });
});

describe('who shares it, and who has paid', () => {
  test('a person is ticked in or out by a tap that waits for the server\'s figures', async () => {
    const first = deferred();
    auth.apiFetch.mockImplementationOnce(() => first.promise);
    render(show(hosted()));
    expect(screen.getByText('2,940 SEK between 3 people, 980 SEK each')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ben' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hanna' }));
    expect([sent(), screen.getByRole('checkbox', { name: 'Ben' }).checked]).toEqual([[['PATCH', '/cost', { people: [{ id: 't-ben', inSplit: true }] }]], false]);
    // The second tap is not lost: it goes when the first is answered.
    await settle(async () => { first.resolve(answer({})); });
    expect(sent()[1]).toEqual(['PATCH', '/cost', { people: [{ id: 't-host', inSplit: false }] }]);
  });

  test('"Paid" sends that one person, shows at once, and goes back when it did not get through', async () => {
    const onItsWay = deferred();
    act = vi.fn(() => onItsWay.promise);
    render(show(hosted()));
    const paid = (name) => screen.getByRole('button', { name: `${name} Paid` });
    expect([paid('Hanna'), paid('Me')].map((chip) => chip.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    fireEvent.click(paid('Hanna'));
    fireEvent.click(paid('Hanna'));
    expect(sent()).toEqual([['PATCH', '/cost', { people: [{ id: 't-host', paid: true }] }]]);
    expect(paid('Hanna').getAttribute('aria-pressed')).toBe('true');
    await settle(async () => { onItsWay.resolve(null); });
    expect(paid('Hanna').getAttribute('aria-pressed')).toBe('false');
  });

  test('somebody who does not share it has no "Paid", and nobody has while there is no total', () => {
    const { rerender } = render(show(hosted()));
    expect(screen.getAllByRole('button', { name: /Paid$/ }).map((chip) => chip.textContent)).toEqual(['Paid', 'Paid']);
    expect(screen.queryByRole('button', { name: 'Ben Paid' })).toBeNull();
    rerender(show(hosted({ cost: { total: null, share: null } })));
    expect(screen.queryByRole('button', { name: /Paid$/ })).toBeNull();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
  });

  test('only people with a seat are listed', () => {
    const tasters = [...plannedHostView().tasters, { id: 't-ivo', name: 'Ivo', role: 'taster', state: 'invited', guest: false }];
    render(show(hosted({ tasters })));
    expect(screen.queryByText('Ivo')).toBeNull();
  });
});

describe('the shares of people who have left', () => {
  const remove = () => screen.getByRole('button', { name: 'Remove No longer in the tasting: 3' });

  test('are named by their number, and taken out only on a yes, as many as the host was asked about', async () => {
    const { rerender } = render(show(hosted()));
    expect(screen.queryByText(/No longer in the tasting/)).toBeNull();
    rerender(show(hosted({ cost: { gone: 3 } })));
    fireEvent.click(remove());
    expect(lookAgain).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
    await settle(async () => { fireEvent.click(within(screen.getByRole('dialog', { name: 'Cost of the evening' })).getByRole('button', { name: 'Remove' })); });
    expect(sent()).toEqual([['PATCH', '/cost', { gone: 0, shown: { gone: 3 } }]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('one more of them while the question stands there closes it: it was not about that one', () => {
    const { rerender } = render(show(hosted({ cost: { gone: 3 } })));
    fireEvent.click(remove());
    rerender(show(hosted({ cost: { gone: 4 } })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('No longer in the tasting: 4')).toBeTruthy();
    rerender(show(hosted({ cost: { gone: 3 } })));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('where it stands', () => {
  const headings = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
  const panel = (tasting) => <HostPanel tasting={tasting} act={act} vocabulary={null} lookAgain={lookAgain} onDeleted={() => {}} />;

  test('first on the host\'s side once the results are in, and while the tasting runs below what the evening needs, just before the closing', () => {
    const { rerender } = render(panel(hosted()));
    expect(headings()[0]).toBe('Cost of the evening');
    rerender(panel(hosted({ status: 'running' })));
    expect(headings().indexOf('Cost of the evening')).toBeGreaterThan(headings().indexOf('People'));
    expect(headings().at(-1)).toBe('Close the tasting');
    expect(headings().at(-2)).toBe('Cost of the evening');
    // A server that says nothing of a cost leaves no empty card.
    rerender(panel(hosted({ cost: undefined, can: plannedHostView().can })));
    expect(headings()).not.toContain('Cost of the evening');
  });

  const results = (tasting) => <MemoryRouter><TastingResults tasting={tasting} answers={null} /></MemoryRouter>;

  test('the host too reads it above the results only once everybody does: the screen they show around between two reveals says no figure of it', () => {
    const { glasses } = tastingView();
    const early = [
      hosted({ status: 'running', glasses }),
      hosted({ status: 'running', glasses: glasses.map((glass) => ({ ...glass, revealed: false })) }),
      // By the glasses as well as the stage, and by the stage as well as the glasses, as the server has it for everybody else.
      hosted({ status: 'revealed', glasses }),
      hosted({ status: 'running', glasses: glasses.filter((glass) => glass.revealed) }),
    ];
    for (const tasting of early) {
      const { container, unmount } = render(results(tasting));
      expect(screen.queryByText(/Your share|directly/)).toBeNull();
      expect(container.textContent).not.toMatch(/2,940|980/);
      unmount();
    }
    for (const status of ['revealed', 'closed']) {
      const { unmount } = render(results(hosted({ status, glasses: glasses.filter((glass) => glass.revealed) })));
      expect(screen.getByText(/^Your share: 980 SEK/)).toBeTruthy();
      unmount();
    }
  });

  test('everybody who shares it reads their own share above the results, and whether the host has ticked it as paid', () => {
    const mine = (paid) => tastingView({ status: 'revealed', currency: 'SEK', glasses: tastingView().glasses.filter((glass) => glass.revealed), cost: { total: 2940, heads: 8, share: 368, mine: { inSplit: true, paid } } });
    const { rerender } = render(results(mine(false)));
    const share = () => screen.getByText(/^Your share: 368 SEK/);
    expect(share().textContent.trim()).toBe('Your share: 368 SEK');
    expect(screen.getByText('2,940 SEK between 8 people, 368 SEK each')).toBeTruthy();
    expect(screen.getByText('You pay each other directly. No money moves through Cellarion.')).toBeTruthy();
    rerender(results(mine(true)));
    expect(within(share()).getByText('Paid')).toBeTruthy();
  });

  test('without a share there is nothing to read', () => {
    const none = [
      tastingView({ status: 'revealed' }), tastingView({ status: 'revealed', cost: undefined }),
      hosted({ glasses: tastingView().glasses, cost: { total: null, share: null } }), hosted({ glasses: tastingView().glasses, cost: { mine: { inSplit: false, paid: false } } }),
    ];
    for (const tasting of none) {
      const shown = render(results(tasting));
      expect(screen.queryByText(/Your share|directly/)).toBeNull();
      shown.unmount();
    }
  });
});
