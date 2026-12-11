import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// "Not a wine? Move it to Other" asks once, then moves the drink out of the
// shared wine registry, or says a curator will decide. The user's own private
// draft moves in one tap. It is not offered where the server would refuse it:
// no registry wine, someone else's draft, a drink already in Other, a demo
// account.

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key) => key }) }));
let user;
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ apiFetch: 'api', user }) }));
vi.mock('../../api/wines', () => ({ markNotWine: vi.fn() }));

const { markNotWine } = await import('../../api/wines');
const { default: NotWineAction } = await import('./NotWineAction');

const CIDER = { _id: 'w1', name: 'Sidra Natural' };
const answer = (status, ok = true) => markNotWine.mockResolvedValue({ ok, json: async () => (ok ? { status } : { error: 'no' }) });

beforeEach(() => {
  vi.clearAllMocks();
  user = { id: 'u1' };
});

const confirmMove = () => {
  fireEvent.click(screen.getByText('bottleDetail.notWineAction'));
  expect(screen.getByText('bottleDetail.notWineConfirm')).toBeInTheDocument();
  fireEvent.click(screen.getByText('bottleDetail.notWineConfirmAction'));
};

test('asks once, moves the drink, says so and tells the page', async () => {
  answer('applied');
  const onMoved = vi.fn();
  render(<NotWineAction wine={CIDER} onMoved={onMoved} />);

  confirmMove();
  expect(await screen.findByText('bottleDetail.notWineApplied')).toBeInTheDocument();
  expect(markNotWine).toHaveBeenCalledWith('api', 'w1');
  expect(onMoved).toHaveBeenCalledWith({ draft: false });
});

test("the user's own draft moves in one tap, with no registry question, and says it never enters the registry", async () => {
  markNotWine.mockResolvedValue({ ok: true, json: async () => ({ status: 'applied', category: 'other', draft: true }) });
  const onMoved = vi.fn();
  render(<NotWineAction wine={{ ...CIDER, draft: true }} draftMine onMoved={onMoved} />);

  fireEvent.click(screen.getByText('bottleDetail.notWineAction'));
  expect(screen.queryByText('bottleDetail.notWineConfirm')).not.toBeInTheDocument();
  expect(await screen.findByText('bottleDetail.notWineAppliedDraft')).toBeInTheDocument();
  expect(onMoved).toHaveBeenCalledWith({ draft: true });
});

test('the message stays after the page marks the wine as Other', async () => {
  answer('applied');
  const { rerender } = render(<NotWineAction wine={CIDER} />);
  confirmMove();
  await screen.findByText('bottleDetail.notWineApplied');
  rerender(<NotWineAction wine={{ ...CIDER, nonWine: true }} />);
  expect(screen.getByText('bottleDetail.notWineApplied')).toBeInTheDocument();
});

test('many holders: a curator decides, and the page is not told it moved', async () => {
  answer('filed');
  const onMoved = vi.fn();
  render(<NotWineAction wine={CIDER} onMoved={onMoved} />);

  confirmMove();
  expect(await screen.findByText('bottleDetail.notWineFiled')).toBeInTheDocument();
  expect(onMoved).not.toHaveBeenCalled();
});

test('a refused move says it did not work', async () => {
  answer(null, false);
  render(<NotWineAction wine={CIDER} />);
  confirmMove();
  expect(await screen.findByText('bottleDetail.notWineError')).toBeInTheDocument();
});

test('Cancel goes back without asking the server', async () => {
  render(<NotWineAction wine={CIDER} />);
  fireEvent.click(screen.getByText('bottleDetail.notWineAction'));
  fireEvent.click(screen.getByText('common.cancel'));
  await waitFor(() => expect(screen.getByText('bottleDetail.notWineAction')).toBeInTheDocument());
  expect(markNotWine).not.toHaveBeenCalled();
});

test.each([
  ['no registry wine', null],
  ["someone else's private draft", { ...CIDER, draft: true }],
  ['a drink already in Other', { ...CIDER, nonWine: true }],
])('nothing for %s', (_label, wine) => {
  const { container } = render(<NotWineAction wine={wine} />);
  expect(container).toBeEmptyDOMElement();
});

test('nothing for a demo account', () => {
  user = { id: 'demo', isDemo: true };
  const { container } = render(<NotWineAction wine={CIDER} />);
  expect(container).toBeEmptyDOMElement();
});
