import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api/admin', () => ({
  adminGetOwnerInquiries: vi.fn(),
  adminResolveOwnerInquiry: vi.fn(),
}));

// `t` must keep a stable identity across renders (the WineLowConfidenceModal
// test convention) — components list it in useCallback deps.
vi.mock('react-i18next', () => {
  const t = (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key);
  return { useTranslation: () => ({ t }) };
});

// The registry search has its own tests; here one click picks a wine.
vi.mock('./WineSearchPicker', () => ({
  default: ({ selected, onSelect }) => (
    <button type="button" onClick={() => onSelect(selected ? null : { _id: 'w9', name: 'Barolo Riserva', producer: 'Pira', type: 'red' })}>
      {selected ? `picked ${selected.name}` : 'pick a wine'}
    </button>
  ),
}));

const { adminGetOwnerInquiries, adminResolveOwnerInquiry } = await import('../api/admin');
const OwnerInquiriesModal = (await import('./OwnerInquiriesModal')).default;

const ROW = {
  _id: 'i1',
  status: 'answered',
  question: 'What does the label say the producer is?',
  askedBy: { _id: 'u9', username: 'somm1' },
  askedVia: 'mcp',
  wineDefinition: { _id: 'w1', name: 'Barolo', producer: 'Pira' },
  recipients: [
    { user: { _id: 'u1', username: 'owner1', email: 'owner1@example.com' }, response: 'Label says E. Pira e Figli', respondedAt: '2026-08-02T00:00:00.000Z' },
    { user: { _id: 'u2', username: 'owner2', email: 'owner2@example.com' }, response: null, respondedAt: null },
  ],
  recipientCount: 2,
  responseCount: 1,
  resolutionNote: null,
  createdAt: '2026-08-01T00:00:00.000Z',
};

const PAYLOAD = { inquiries: [ROW], total: 1, page: 1, pages: 1, pendingCount: 1, answeredCount: 1 };
const ok = (body) => ({ ok: true, json: async () => body });

beforeEach(() => {
  vi.clearAllMocks();
  adminGetOwnerInquiries.mockResolvedValue(ok(PAYLOAD));
});

const renderModal = () =>
  render(
    <MemoryRouter>
      <OwnerInquiriesModal apiFetch={vi.fn()} onClose={() => {}} onChanged={() => {}} />
    </MemoryRouter>,
  );

test('shows the question, the wine, and each recipient WITH their answer (or the waiting state)', async () => {
  renderModal();
  expect(await screen.findByText('What does the label say the producer is?')).toBeInTheDocument();
  expect(screen.getByText('Pira — Barolo')).toBeInTheDocument();
  // Admin surface: identities show here (and only here).
  expect(screen.getByText('owner1')).toBeInTheDocument();
  expect(screen.getByText(/owner2@example\.com/)).toBeInTheDocument();
  expect(screen.getByText('Label says E. Pira e Figli')).toBeInTheDocument();
  expect(screen.getByText(/admin\.wines\.ownerInquiries\.noAnswerYet/)).toBeInTheDocument();
  // The default fetch asks for the active view.
  expect(adminGetOwnerInquiries.mock.calls[0][1].get('status')).toBe('active');
});

test('resolve interlock: needs a note, disables while POSTing, drops the row and fires onChanged', async () => {
  let release;
  adminResolveOwnerInquiry.mockReturnValue(new Promise((resolve) => {
    release = () => resolve(ok({ status: 'resolved' }));
  }));
  const onChanged = vi.fn();
  render(
    <MemoryRouter>
      <OwnerInquiriesModal apiFetch={vi.fn()} onClose={() => {}} onChanged={onChanged} />
    </MemoryRouter>,
  );

  fireEvent.click(await screen.findByText('admin.wines.ownerInquiries.resolve'));

  // Too-short note refuses client-side — no POST fired.
  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.resolvePlaceholder'), { target: { value: 'ok' } });
  fireEvent.click(screen.getByText('admin.wines.ownerInquiries.resolveConfirm'));
  expect(await screen.findByText('admin.wines.ownerInquiries.resolveNoteRequired')).toBeInTheDocument();
  expect(adminResolveOwnerInquiry).not.toHaveBeenCalled();

  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.resolvePlaceholder'), {
    target: { value: 'Producer corrected per the owner answer.' },
  });
  fireEvent.click(screen.getByText('admin.wines.ownerInquiries.resolveConfirm'));

  // In flight: the confirm swaps to the pending label and the row is locked.
  expect(await screen.findByText('admin.wines.ownerInquiries.resolving')).toBeDisabled();
  // An untouched reply field posts as empty — the server then sends the plain
  // thank-you rather than the curator note, which owners must never see.
  expect(adminResolveOwnerInquiry).toHaveBeenCalledWith(expect.any(Function), 'i1', 'Producer corrected per the owner answer.', '', null);

  release();
  await waitFor(() => expect(onChanged).toHaveBeenCalled());
  expect(await screen.findByText('admin.wines.ownerInquiries.emptyActive')).toBeInTheDocument();
});

test('the owner reply is sent as its own field, separate from the curator note', async () => {
  adminResolveOwnerInquiry.mockResolvedValue(ok({ status: 'resolved', notified: 1 }));
  renderModal();

  fireEvent.click(await screen.findByText('admin.wines.ownerInquiries.resolve'));
  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.resolvePlaceholder'), {
    target: { value: 'Curator record: applied, no further action.' },
  });
  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.ownerReplyPlaceholder'), {
    target: { value: 'Thank you — your back label settled it.' },
  });
  fireEvent.click(screen.getByText('admin.wines.ownerInquiries.resolveConfirm'));

  await waitFor(() => expect(adminResolveOwnerInquiry).toHaveBeenCalledWith(
    expect.any(Function),
    'i1',
    'Curator record: applied, no further action.',
    'Thank you — your back label settled it.',
    null,
  ));
});

// "Your bottle is another wine than this record" is what many answers settle.
// The reply can name that wine; the owner's card then offers the move.
test('a wine picked without reply words is never dropped in silence: the curator is told, and nothing is resolved', async () => {
  adminResolveOwnerInquiry.mockResolvedValue(ok({ status: 'resolved', notified: 1 }));
  renderModal();

  fireEvent.click(await screen.findByText('admin.wines.ownerInquiries.resolve'));
  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.resolvePlaceholder'), { target: { value: 'Owner read the label: Riserva.' } });
  fireEvent.click(screen.getByText('pick a wine'));
  expect(screen.getByText('picked Barolo Riserva')).toBeInTheDocument();

  // The wine goes with the reply, which says why: with none typed the owners
  // would get neither.
  fireEvent.click(screen.getByText('admin.wines.ownerInquiries.resolveConfirm'));
  expect(await screen.findByText('admin.wines.ownerInquiries.replyMoveToNeedsReply')).toBeInTheDocument();
  expect(adminResolveOwnerInquiry).not.toHaveBeenCalled();

  // Cleared, the same click resolves with the note alone.
  fireEvent.click(screen.getByText('picked Barolo Riserva'));
  fireEvent.click(screen.getByText('admin.wines.ownerInquiries.resolveConfirm'));
  await waitFor(() => expect(adminResolveOwnerInquiry).toHaveBeenCalledWith(expect.any(Function), 'i1', 'Owner read the label: Riserva.', '', null));
});

test('with reply words the picked wine goes along as the wine to move the bottle to', async () => {
  adminResolveOwnerInquiry.mockResolvedValue(ok({ status: 'resolved', notified: 1 }));
  renderModal();

  fireEvent.click(await screen.findByText('admin.wines.ownerInquiries.resolve'));
  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.resolvePlaceholder'), { target: { value: 'Owner read the label: Riserva.' } });
  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.ownerReplyPlaceholder'), { target: { value: 'Then your bottle is the Riserva.' } });
  fireEvent.click(screen.getByText('pick a wine'));
  fireEvent.click(screen.getByText('admin.wines.ownerInquiries.resolveConfirm'));

  await waitFor(() => expect(adminResolveOwnerInquiry).toHaveBeenCalledWith(
    expect.any(Function), 'i1', 'Owner read the label: Riserva.', 'Then your bottle is the Riserva.', 'w9',
  ));
});

test('a row names the wine suggested with the question and with the reply, and which owner moved a bottle', async () => {
  adminGetOwnerInquiries.mockResolvedValue(ok({
    ...PAYLOAD,
    inquiries: [{
      ...ROW,
      moveTo: { _id: 'w9', name: 'Barolo Riserva', producer: 'Pira' },
      replyMoveTo: null,
      recipients: [ROW.recipients[0], { ...ROW.recipients[1], movedAt: '2026-08-03T00:00:00.000Z', movedTo: { _id: 'w9', name: 'Barolo Riserva', producer: 'Pira' } }],
    }],
  }));
  renderModal();

  expect(await screen.findByText('admin.wines.ownerInquiries.movesTo:{"wine":"Pira — Barolo Riserva"}')).toBeInTheDocument();
  expect(screen.queryByText(/replyMovesTo/)).toBeNull();
  // Only the owner who moved is marked, with the wine the bottle went to.
  expect(screen.getAllByText(/admin\.wines\.ownerInquiries\.movedBottle/)).toHaveLength(1);
  expect(screen.getByText(/movedBottleTo:\{"wine":"Pira — Barolo Riserva"\}/)).toBeInTheDocument();
});

test('the wine picker is offered with the reply only: nobody answered, nobody to tell', async () => {
  adminGetOwnerInquiries.mockResolvedValue(ok({
    ...PAYLOAD,
    inquiries: [{ ...ROW, status: 'open', responseCount: 0, recipients: [{ ...ROW.recipients[1] }] }],
  }));
  renderModal();
  fireEvent.click(await screen.findByText('admin.wines.ownerInquiries.resolve'));
  expect(screen.queryByText('pick a wine')).toBeNull();
});

test('no reply field when nobody answered — there is no one to reply to', async () => {
  adminGetOwnerInquiries.mockResolvedValue(ok({
    ...PAYLOAD,
    inquiries: [{ ...ROW, status: 'open', responseCount: 0, recipients: [{ ...ROW.recipients[1] }] }],
  }));
  renderModal();

  fireEvent.click(await screen.findByText('admin.wines.ownerInquiries.resolve'));
  expect(screen.getByPlaceholderText('admin.wines.ownerInquiries.resolvePlaceholder')).toBeInTheDocument();
  expect(screen.queryByPlaceholderText('admin.wines.ownerInquiries.ownerReplyPlaceholder')).toBeNull();
});

test('a 409 (someone else resolved it) refetches so the stale row leaves the list', async () => {
  adminResolveOwnerInquiry.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'already resolved' }) });
  renderModal();

  fireEvent.click(await screen.findByText('admin.wines.ownerInquiries.resolve'));
  fireEvent.change(screen.getByPlaceholderText('admin.wines.ownerInquiries.resolvePlaceholder'), {
    target: { value: 'A perfectly valid note.' },
  });
  fireEvent.click(screen.getByText('admin.wines.ownerInquiries.resolveConfirm'));

  expect(await screen.findByText('already resolved')).toBeInTheDocument();
  await waitFor(() => expect(adminGetOwnerInquiries).toHaveBeenCalledTimes(2));
});
