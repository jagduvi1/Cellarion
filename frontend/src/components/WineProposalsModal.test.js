import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api/admin', () => ({
  adminGetWineProposals: vi.fn(),
  adminApproveWineProposal: vi.fn(),
  adminRejectWineProposal: vi.fn(),
  adminBulkApproveWineProposals: vi.fn(),
  adminBulkRejectWineProposals: vi.fn(),
  adminSetWineNonWine: vi.fn(),
}));

// `t` must keep a stable identity across renders (the WineLowConfidenceModal
// test convention) — the modal lists it in useCallback deps.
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

const { adminGetWineProposals, adminApproveWineProposal, adminRejectWineProposal, adminBulkApproveWineProposals, adminSetWineNonWine } = await import('../api/admin');
const WineProposalsModal = (await import('./WineProposalsModal')).default;

// 2026-09-28: approving producer corrections gave wines a spelling the rest of
// their producer did not use. A producer change into such a split is approved
// with a spelling pick — the registry's, the proposed one for all of them, or
// both when they are two producers.
const OTHERS = [{ spelling: 'Chateau Lagrezette', count: 3 }];
const row = (id = 'p1', otherSpellings) => ({
  _id: id, kind: 'field_correction', status: 'pending',
  proposer: { _id: 'u9', username: 'somm1' },
  wineDefinition: { _id: `w-${id}`, name: 'Le Pigeonnier', producer: 'Lagrezette SA' },
  diff: { producer: { current: 'Lagrezette SA', proposed: 'Château Lagrézette', ...(otherSpellings ? { otherSpellings } : {}) } },
  currentSnapshot: { producer: 'Lagrezette SA' },
  reason: 'Estate site.', createdAt: '2026-09-27T00:00:00.000Z',
});
const payload = (rows) => ({ proposals: rows, total: rows.length, page: 1, pages: 1, pendingCount: rows.length });
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
const conflict = (body) => ({ ok: false, status: 409, json: async () => body });
const SPLIT_409 = { error: 'The registry already spells this producer …', code: 'producer_spelling_split', proposed: 'Château Lagrézette', spellings: OTHERS };

beforeEach(() => {
  vi.clearAllMocks();
  adminApproveWineProposal.mockResolvedValue(ok({ status: 'approved' }));
});

const renderModal = () =>
  render(
    <MemoryRouter>
      <WineProposalsModal apiFetch={vi.fn()} onClose={() => {}} onChanged={() => {}} />
    </MemoryRouter>,
  );

test('a split from the list names the registry spellings and replaces the plain approve with the picks', async () => {
  adminGetWineProposals.mockResolvedValue(ok(payload([row('p1', OTHERS)])));
  renderModal();
  expect(await screen.findByText(/admin\.wines\.proposals\.otherSpellings:.*spellingCount/)).toBeInTheDocument();
  expect(screen.queryByText('admin.wines.proposals.approve')).toBeNull();

  fireEvent.click(screen.getByText(/approveWithExisting:.*Chateau Lagrezette/));
  await waitFor(() => expect(adminApproveWineProposal).toHaveBeenCalledWith(
    expect.anything(), 'p1', { producerSpelling: 'existing', existingSpelling: 'Chateau Lagrezette' }));
});

test('a rename names the spelling it folds; "keep both" sends its own pick', async () => {
  adminGetWineProposals.mockResolvedValue(ok(payload([row('p1', OTHERS), row('p2', OTHERS)])));
  renderModal();
  // Per spelling, never the whole bucket: two real estates can share one.
  const rename = await screen.findAllByText(/approveRename:.*"from":"Chateau Lagrezette".*"to":"Château Lagrézette"/);
  fireEvent.click(rename[0]);
  await waitFor(() => expect(adminApproveWineProposal).toHaveBeenCalledWith(
    expect.anything(), 'p1', { producerSpelling: 'renameAll', renameSpellings: ['Chateau Lagrezette'] }));

  fireEvent.click(await screen.findByText('admin.wines.proposals.approveKeepBoth'));
  await waitFor(() => expect(adminApproveWineProposal).toHaveBeenCalledWith(expect.anything(), 'p2', { producerSpelling: 'proposed' }));
});

test('every listed spelling gets its own picks — none hidden', async () => {
  const many = ['A', 'B', 'C', 'D'].map((x) => ({ spelling: `Lagrezette ${x}`, count: 1 }));
  adminGetWineProposals.mockResolvedValue(ok(payload([row('p1', many)])));
  renderModal();
  expect(await screen.findByText(/approveWithExisting:.*Lagrezette D/)).toBeInTheDocument();
  expect(screen.getAllByText(/approveRename:/)).toHaveLength(4);
});

test('a split 409 on a plain approve turns that row into the picks instead of refreshing', async () => {
  adminGetWineProposals.mockResolvedValue(ok(payload([row('p1')])));
  adminApproveWineProposal.mockResolvedValueOnce(conflict(SPLIT_409));
  renderModal();
  fireEvent.click(await screen.findByText('admin.wines.proposals.approve'));
  expect(await screen.findByText(/approveRename:.*Château Lagrézette/)).toBeInTheDocument();
  expect(screen.getByText(SPLIT_409.error)).toBeInTheDocument();
  // The row is still pending and still the admin's to decide — no reload.
  expect(adminGetWineProposals).toHaveBeenCalledTimes(1);
});

test('a bulk row that needs a pick keeps the choice on the row', async () => {
  adminGetWineProposals.mockResolvedValue(ok(payload([row('p1')])));
  adminBulkApproveWineProposals.mockResolvedValue(ok({
    results: [{ proposalId: 'p1', ok: false, status: 409, ...SPLIT_409 }], approved: 0, failed: 1,
  }));
  renderModal();
  fireEvent.click(await screen.findByLabelText('admin.wines.proposals.selectRow'));
  fireEvent.click(screen.getByText(/admin\.wines\.proposals\.approveSelected/));
  expect(await screen.findByText('admin.wines.proposals.approveKeepBoth')).toBeInTheDocument();
  expect(screen.queryByText('admin.wines.proposals.approve')).toBeNull();
});

test('a pick for a split resolved meanwhile (producer_spelling_gone) drops the stale picks and reloads the row', async () => {
  adminGetWineProposals
    .mockResolvedValueOnce(ok(payload([row('p1', OTHERS)]))) // the list offered the picks
    .mockResolvedValueOnce(ok(payload([row('p1')])));        // reloaded: the split is gone
  adminApproveWineProposal.mockResolvedValueOnce(conflict({ error: 'The registry no longer spells this producer another way — reload and approve again.', code: 'producer_spelling_gone' }));
  renderModal();
  fireEvent.click(await screen.findByText(/approveWithExisting:.*Chateau Lagrezette/));
  expect(await screen.findByText(/no longer spells this producer/)).toBeInTheDocument();
  await waitFor(() => expect(adminGetWineProposals).toHaveBeenCalledTimes(2));
  // The stale picks are gone and the plain Approve is back for the current state.
  expect(await screen.findByText('admin.wines.proposals.approve')).toBeInTheDocument();
  expect(screen.queryByText(/approveWithExisting/)).toBeNull();
});

test('a coded 409 (the correction would duplicate a wine) keeps the row and shows why', async () => {
  // Before, every 409 without a spelling code reloaded the page, and the
  // reload cleared the "use a merge proposal instead" message unseen.
  adminGetWineProposals.mockResolvedValue(ok(payload([row('p1')])));
  adminApproveWineProposal.mockResolvedValueOnce(conflict({ error: 'would make the wine identical — use a merge proposal instead', code: 'identical_wine' }));
  renderModal();
  fireEvent.click(await screen.findByText('admin.wines.proposals.approve'));
  expect(await screen.findByText(/use a merge proposal instead/)).toBeInTheDocument();
  expect(adminGetWineProposals).toHaveBeenCalledTimes(1);
});

// 2026-10-13: a curator's non-wine flag applies on filing; the decided list is
// where an admin lifts one that was wrong.
const nonWineRow = (id, nonWine) => ({
  _id: id, kind: 'non_wine', status: 'approved',
  proposer: { _id: 'u9', username: 'somm1' },
  wineDefinition: { _id: `w-${id}`, name: 'Brut IPA', producer: 'Some Estate', nonWine },
  appliedNote: 'Quarantined as non-wine; 0 pending maturity-queue row(s) removed',
  reason: 'No grape, place or wine style anywhere.', createdAt: '2026-10-13T00:00:00.000Z',
});

test('an applied non-wine flag offers Restore as wine, and restoring lifts it on the row', async () => {
  adminGetWineProposals.mockResolvedValue(ok(payload([nonWineRow('n1', true)])));
  adminSetWineNonWine.mockResolvedValue(ok({ nonWine: false }));
  renderModal();
  fireEvent.click(await screen.findByText('admin.wines.proposals.restoreWine'));
  await waitFor(() => expect(adminSetWineNonWine).toHaveBeenCalledWith(expect.anything(), 'w-n1', false));
  expect(await screen.findByText('admin.wines.proposals.restoredWine')).toBeInTheDocument();
  expect(screen.queryByText('admin.wines.proposals.restoreWine')).toBeNull();
});

test('a failed restore keeps the button and says why on the row', async () => {
  adminGetWineProposals.mockResolvedValue(ok(payload([nonWineRow('n1', true)])));
  adminSetWineNonWine.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'Wine not found' }) });
  renderModal();
  fireEvent.click(await screen.findByText('admin.wines.proposals.restoreWine'));
  expect(await screen.findByText('Wine not found')).toBeInTheDocument();
  expect(screen.getByText('admin.wines.proposals.restoreWine')).toBeInTheDocument();
});

test('a wine already restored shows that, with no button; other decided kinds show neither', async () => {
  adminGetWineProposals.mockResolvedValue(ok(payload([nonWineRow('n1', false), { ...row('p1'), status: 'approved' }])));
  renderModal();
  expect(await screen.findByText('admin.wines.proposals.restoredWine')).toBeInTheDocument();
  expect(screen.queryByText('admin.wines.proposals.restoreWine')).toBeNull();
  expect(screen.getAllByText('admin.wines.proposals.restoredWine')).toHaveLength(1);
});

// A member's fix is often not applied because their bottle is another wine
// than the record. The rejection can name that wine: their bottle page then
// offers the move in one step.
describe('rejecting with the wine the bottle belongs to', () => {
  const rejectWith = async (reason) => {
    fireEvent.click(await screen.findByText('admin.wines.proposals.reject'));
    fireEvent.change(screen.getByPlaceholderText('admin.wines.proposals.rejectPlaceholder'), { target: { value: reason } });
  };
  beforeEach(() => adminRejectWineProposal.mockResolvedValue(ok({ status: 'rejected' })));

  test('a field correction: the picked wine is sent with the reason', async () => {
    adminGetWineProposals.mockResolvedValue(ok(payload([row('p1')])));
    renderModal();
    await rejectWith('This record is the white; your bottle is the red.');
    fireEvent.click(screen.getByText('pick a wine'));
    fireEvent.click(screen.getByText('admin.wines.proposals.rejectConfirm'));
    await waitFor(() => expect(adminRejectWineProposal).toHaveBeenCalledWith(
      expect.any(Function), 'p1', 'This record is the white; your bottle is the red.', 'w9',
    ));
  });

  test('none picked: the rejection goes without one', async () => {
    adminGetWineProposals.mockResolvedValue(ok(payload([row('p1')])));
    renderModal();
    await rejectWith('No source was given for this.');
    fireEvent.click(screen.getByText('admin.wines.proposals.rejectConfirm'));
    await waitFor(() => expect(adminRejectWineProposal).toHaveBeenCalledWith(expect.any(Function), 'p1', 'No source was given for this.', null));
  });

  test('a wine picked for one row is not sent with the rejection of the next', async () => {
    adminGetWineProposals.mockResolvedValue(ok(payload([row('p1'), row('p2')])));
    renderModal();
    const rejects = await screen.findAllByText('admin.wines.proposals.reject');
    fireEvent.click(rejects[0]);
    fireEvent.click(screen.getByText('pick a wine'));
    fireEvent.click(screen.getByText('common.cancel'));
    // The second row's form starts with no wine.
    fireEvent.click(screen.getAllByText('admin.wines.proposals.reject')[1]);
    expect(screen.getByText('pick a wine')).toBeInTheDocument();
  });

  test('a merge or a not-wine proposal has no bottle of a submitter to move: no picker', async () => {
    adminGetWineProposals.mockResolvedValue(ok(payload([{ ...row('p1'), kind: 'merge', diff: undefined, mergeTarget: { _id: 'w2', name: 'Keeper', producer: 'Estate' } }])));
    renderModal();
    await rejectWith('Not the same wine.');
    expect(screen.queryByText('pick a wine')).toBeNull();
  });

  test('the decided list says which wine a rejection named', async () => {
    adminGetWineProposals.mockResolvedValue(ok(payload([{
      ...row('p1'), status: 'rejected', rejectReason: 'This record is the white.', moveBottleTo: { _id: 'w9', name: 'Barolo Rosso', producer: 'Pira' },
    }])));
    renderModal();
    expect(await screen.findByText('admin.wines.proposals.rejectedMoveTo:{"wine":"Pira — Barolo Rosso"}')).toBeInTheDocument();
  });
});
