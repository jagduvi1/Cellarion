import { render, screen, waitFor, act } from '@testing-library/react';

// "Drunk from this vintage" on the vintage page: this cellar's bottles of the
// vintage already drunk, each with its date, rating and note and a link to its
// own page, which leads back here. The card hides itself when there are none.

vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars ? `${key}:${JSON.stringify(vars)}` : key;
  };
  return { useTranslation: () => ({ t }) };
});
vi.mock('../../api/bottles', () => ({ fetchLotHistory: vi.fn() }));
vi.mock('../RatingDisplay', () => ({ default: ({ value }) => <span data-testid="rating">{value}</span> }));
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, state, ...rest }) => <a href={to} data-state={state ? JSON.stringify(state) : undefined} {...rest}>{children}</a>,
}));
const { apiFetch } = vi.hoisted(() => ({ apiFetch: () => {} }));
vi.mock('../../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch, user: { preferences: { ratingScale: '5' } } }),
}));

const { fetchLotHistory } = await import('../../api/bottles');
const { default: LotHistory } = await import('./LotHistory');

const respond = (lots) => fetchLotHistory.mockResolvedValue({ ok: true, json: async () => ({ lots }) });

const lot = (vintage, over = {}) => ({
  wine: { wine_id: 'w1', name: 'Ch. Test' },
  vintage,
  counts: { total: 1, remaining: 1, consumed: 0 },
  consumed_events: [],
  ...over,
});
const event = (id, over = {}) => ({
  bottle_id: id, cellar_id: 'c1', date: '2026-01-10T00:00:00.000Z', reason: 'drank',
  rating: 4, rating_scale: '5', note: 'Singing now', ...over,
});

const PAGE = { cellarId: 'c1', fromPath: '/cellars/c1/vintages/w1/2020', consumedCount: 2 };
const mount = (props = {}) => render(<LotHistory apiFetch={apiFetch} bottleId="b1" vintage="2020" {...PAGE} {...props} />);
// Let the answer land before asserting on what is NOT there.
const settle = () => act(() => new Promise((r) => { setTimeout(r, 0); }));
const nothing = async (props) => {
  const { container } = mount(props);
  await waitFor(() => expect(fetchLotHistory).toHaveBeenCalled());
  await settle();
  expect(container).toBeEmptyDOMElement();
};

beforeEach(() => vi.clearAllMocks());

test('this cellar\'s drunk bottles of the vintage, each with its rating and note, linked to its page with the way back', async () => {
  respond([lot('2020', {
    counts: { total: 4, remaining: 1, consumed: 3 },
    // b8 was drunk from another of the owner's cellars: not this page's.
    consumed_events: [event('b2'), event('b1', { note: 'Still tight', rating: 3 }), event('b8', { cellar_id: 'c9' })],
  })]);
  mount();
  expect(await screen.findByText('lotHistory.drunkTitle')).toBeInTheDocument();
  expect(fetchLotHistory).toHaveBeenCalledWith(apiFetch, 'b1');
  expect(screen.getByText('\u201CSinging now\u201D')).toBeInTheDocument();
  expect(screen.getByText('\u201CStill tight\u201D')).toBeInTheDocument();
  expect(screen.getAllByTestId('rating').map((n) => n.textContent)).toEqual(['4', '3']);
  // b1 is the bottle the page reads through, not a bottle on screen: linked too.
  const links = screen.getAllByRole('link');
  expect(links.map((a) => a.getAttribute('href'))).toEqual(['/cellars/c1/bottles/b2', '/cellars/c1/bottles/b1']);
  expect(links[0]).toHaveAttribute('data-state', '{"fromVintage":"/cellars/c1/vintages/w1/2020"}');
  // Every drunk bottle of this cellar is shown: no "all in the history" link.
  expect(screen.queryByText(/lotHistory.allInHistory/)).toBeNull();
});

test('when the cellar drank more than the rows show, the card leads to the cellar history', async () => {
  respond([lot('2020', { counts: { total: 7, remaining: 1, consumed: 6 }, consumed_events: [event('b2'), event('b3')] })]);
  mount({ consumedCount: 6 });
  const more = await screen.findByText(/lotHistory.allInHistory:\{"count":6\}/);
  expect(more.closest('a')).toHaveAttribute('href', '/cellars/c1/history');
});

test('another vintage\'s drunk bottles are never shown as this one\'s', async () => {
  respond([lot('2019', { consumed_events: [event('b9')] })]);
  await nothing();
});

test('nothing drunk here, or only from another cellar: nothing at all', async () => {
  respond([lot('2020', { counts: { total: 3, remaining: 2, consumed: 1 }, consumed_events: [event('b8', { cellar_id: 'c9' })] })]);
  await nothing({ consumedCount: 0 });
});

test('a bottle in a cellar the viewer does not own asks for nothing and renders nothing', async () => {
  respond([lot('2020', { consumed_events: [event('b2'), event('b3')] })]);
  const { container } = mount({ isOwner: false });
  await settle();
  expect(fetchLotHistory).not.toHaveBeenCalled();
  expect(container).toBeEmptyDOMElement();
});

test('the reason label uses the shared history keys, so it translates like the rest of the page', async () => {
  respond([lot('2020', { consumed_events: [event('b2', { reason: 'gifted' })] })]);
  mount();
  expect(await screen.findByText('history.reasonGifted')).toBeInTheDocument();
});

test.each([
  ['a failed request', () => fetchLotHistory.mockRejectedValue(new Error('offline'))],
  ['an error response', () => fetchLotHistory.mockResolvedValue({ ok: false, json: async () => ({ error: 'nope' }) })],
])('%s renders nothing instead of breaking the page', async (_what, answer) => {
  answer();
  await nothing();
});
