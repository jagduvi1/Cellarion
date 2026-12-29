import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('../api/bottles', () => ({
  bulkUpdateBottles: vi.fn(),
  bulkConsumeBottles: vi.fn(),
  bulkRestoreBottles: vi.fn(),
}));
vi.mock('../api/wineLists', () => ({
  getWineLists: vi.fn(),
  getWineList: vi.fn(),
  createWineList: vi.fn(),
  addBottlesToWineList: vi.fn(),
}));

// Stable `t` (see AddMoreBottlesModal.test.js); vars are appended so plural /
// interpolation calls stay observable.
vi.mock('react-i18next', () => {
  const t = (key, a, b) => {
    const vars = b && typeof b === 'object' ? b : (a && typeof a === 'object' ? a : undefined);
    return vars ? `${key}:${JSON.stringify(vars)}` : key;
  };
  return { useTranslation: () => ({ t }) };
});

const { apiFetch } = vi.hoisted(() => ({ apiFetch: () => {} }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ apiFetch, user: { preferences: { currency: 'SEK' } } }),
}));

const { bulkUpdateBottles, bulkConsumeBottles, bulkRestoreBottles } = await import('../api/bottles');
const { getWineLists, getWineList, createWineList, addBottlesToWineList } = await import('../api/wineLists');
const BulkPurchaseModal = (await import('./BulkPurchaseModal')).default;
const BulkConsumeModal = (await import('./BulkConsumeModal')).default;
const BulkReserveModal = (await import('./BulkReserveModal')).default;
const BulkAddToListModal = (await import('./BulkAddToListModal')).default;
const BulkDrinkWindowModal = (await import('./BulkDrinkWindowModal')).default;

const okResult = (data) => ({ ok: true, json: async () => data });

beforeEach(() => {
  vi.clearAllMocks();
});

describe('BulkPurchaseModal', () => {
  test('sends only the filled-in fields, with the price in the user\'s currency, and shows the outcome', async () => {
    bulkUpdateBottles.mockResolvedValue(okResult({ done: 2, skipped: [] }));
    const onDone = vi.fn();
    const { container } = render(<BulkPurchaseModal bottleIds={['b1', 'b2']} onClose={() => {}} onDone={onDone} />);

    expect(screen.getByText('bulk.purchaseTitle:{"count":2}')).toBeTruthy();
    const submit = screen.getByText('bulk.purchaseSubmit');
    expect(submit.closest('button').disabled).toBe(true); // nothing filled in yet

    fireEvent.change(container.querySelector('input[type="date"]'), { target: { value: '2026-09-01' } });
    fireEvent.change(container.querySelector('input[type="number"]'), { target: { value: '120' } });
    fireEvent.click(submit);

    await waitFor(() => expect(bulkUpdateBottles).toHaveBeenCalledWith(apiFetch, ['b1', 'b2'], {
      purchaseDate: '2026-09-01', price: 120, currency: 'SEK',
    }));
    expect(await screen.findByText('bulk.doneInfo:{"count":2}')).toBeTruthy();
    fireEvent.click(screen.getByText('bulk.close'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('BulkPurchaseModal with the bottles known', () => {
  const b = (id, over = {}) => ({ _id: id, price: 172, currency: 'EUR', purchaseLocation: 'Vinmonopolet', purchaseDate: '2026-06-10T00:00:00.000Z', purchaseUrl: '', ...over });
  const open = (bottles) => {
    bulkUpdateBottles.mockResolvedValue(okResult({ done: bottles.length, skipped: [] }));
    const { container } = render(<BulkPurchaseModal bottleIds={bottles.map((x) => x._id)} bottles={bottles} onClose={() => {}} onDone={() => {}} />);
    return { date: container.querySelector('input[type="date"]'), shop: container.querySelector('input[type="text"]'), price: container.querySelector('input[type="number"]'), currency: container.querySelector('select') };
  };
  const save = async () => {
    fireEvent.click(screen.getByText('bulk.purchaseSubmit'));
    await waitFor(() => expect(bulkUpdateBottles).toHaveBeenCalled());
    return bulkUpdateBottles.mock.calls[0][2];
  };

  test('what they share is filled in, and only a change is sent: the price nobody touched stays out', async () => {
    const f = open([b('b1', { purchaseLocation: '' }), b('b2', { purchaseLocation: null })]);
    expect([f.date.value, f.shop.value, f.price.value, f.currency.value]).toEqual(['2026-06-10', '', '172', 'EUR']);
    expect(screen.queryByText('bulk.differs')).toBeNull();
    expect(screen.getByText('bulk.purchaseSubmit').closest('button')).toBeDisabled(); // nothing changed yet
    fireEvent.change(f.shop, { target: { value: 'Systembolaget' } });
    expect(await save()).toEqual({ purchaseLocation: 'Systembolaget' });
  });

  test('a field they differ on is empty, says so, and is left alone', async () => {
    const f = open([b('b1'), b('b2', { price: 175, purchaseDate: '2026-12-01T00:00:00.000Z' })]);
    expect([f.date.value, f.shop.value, f.price.value, f.currency.value]).toEqual(['', 'Vinmonopolet', '', 'EUR']);
    expect(screen.getAllByText('bulk.differs')).toHaveLength(2);
    fireEvent.change(f.shop, { target: { value: 'Polet' } });
    expect(await save()).toEqual({ purchaseLocation: 'Polet' });
  });

  test('the same number in two currencies is not the same price', () => {
    const f = open([b('b1'), b('b2', { currency: 'SEK' })]);
    expect(f.price.value).toBe('');
    expect(screen.getAllByText('bulk.differs')).toHaveLength(1);
  });

  test('emptying a filled-in field clears it; a new currency goes with its price', async () => {
    const f = open([b('b1'), b('b2')]);
    fireEvent.change(f.shop, { target: { value: '' } });
    fireEvent.change(f.currency, { target: { value: 'SEK' } });
    expect(await save()).toEqual({ purchaseLocation: null, price: 172, currency: 'SEK' });
  });
});

describe('BulkConsumeModal', () => {
  test('one reason and one date for the whole selection; reserved bottles are left alone, then offered', async () => {
    bulkConsumeBottles
      .mockResolvedValueOnce(okResult({ done: 2, skipped: [{ id: 'b3', reason: 'not_active' }, { id: 'b4', reason: 'reserved' }] }))
      .mockResolvedValueOnce(okResult({ done: 1, skipped: [] }));
    const { container } = render(<BulkConsumeModal bottleIds={['b1', 'b2', 'b3', 'b4']} onClose={() => {}} onDone={() => {}} />);

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'gifted' } });
    fireEvent.change(container.querySelector('input[type="date"]'), { target: { value: '2026-08-30' } });
    fireEvent.click(screen.getByText('bulk.consumeSubmit:{"count":4}'));

    await waitFor(() => expect(bulkConsumeBottles).toHaveBeenCalledWith(apiFetch, ['b1', 'b2', 'b3', 'b4'], {
      reason: 'gifted', note: undefined, consumedAt: '2026-08-30', includeReserved: false,
    }));
    expect(await screen.findByText('bulk.doneInfo:{"count":2}')).toBeTruthy();
    expect(screen.getByText('bulk.skippedInfo:{"count":1}')).toBeTruthy();        // the consumed one
    expect(screen.getByText('bulk.reservedSkipped:{"count":1}')).toBeTruthy();   // the reserved one, offered

    fireEvent.click(screen.getByText('bulk.consumeReservedToo'));
    await waitFor(() => expect(bulkConsumeBottles).toHaveBeenLastCalledWith(apiFetch, ['b4'], {
      reason: 'gifted', note: undefined, consumedAt: '2026-08-30', includeReserved: true,
    }));
    expect(await screen.findByText('bulk.doneInfo:{"count":3}')).toBeTruthy();
    expect(screen.queryByText('bulk.consumeReservedToo')).toBeNull();
  });

  // The cellar list's "Mark as drunk" and the pick list's "Mark picked as
  // drunk" both end here: the whole batch can be put back, as one drink can.
  test('Undo puts every bottle the batch took out back — the reserved ones taken out after too', async () => {
    bulkConsumeBottles
      .mockResolvedValueOnce(okResult({ done: 2, doneIds: ['b1', 'b2'], skipped: [{ id: 'b3', reason: 'reserved' }] }))
      .mockResolvedValueOnce(okResult({ done: 1, doneIds: ['b3'], skipped: [] }));
    bulkRestoreBottles.mockResolvedValue(okResult({ done: 3, doneIds: ['b1', 'b2', 'b3'], skipped: [] }));
    const onDone = vi.fn();
    render(<BulkConsumeModal bottleIds={['b1', 'b2', 'b3']} onClose={() => {}} onDone={onDone} />);

    fireEvent.click(screen.getByText('bulk.consumeSubmit:{"count":3}'));
    fireEvent.click(await screen.findByText('bulk.consumeReservedToo'));
    expect(await screen.findByText('bulk.doneInfo:{"count":3}')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'common.undo' }));

    expect(await screen.findByText('trash.restoredInfo:{"count":3}')).toBeTruthy();
    // ONE request for the whole batch — not one per bottle under the write limit.
    expect(bulkRestoreBottles).toHaveBeenCalledTimes(1);
    expect(bulkRestoreBottles).toHaveBeenCalledWith(apiFetch, ['b1', 'b2', 'b3']);
    expect(screen.getByText('trash.restoredTitle')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'common.undo' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
    fireEvent.click(screen.getByText('bulk.close'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test('a part-done Undo counts what did not come back and retries only those; one already back counts as back', async () => {
    bulkConsumeBottles.mockResolvedValueOnce(okResult({ done: 4, doneIds: ['b1', 'b2', 'b3', 'b4'], skipped: [] }));
    bulkRestoreBottles
      .mockResolvedValueOnce(okResult({ done: 1, doneIds: ['b1'], skipped: [{ id: 'b2', reason: 'not_consumed' }, { id: 'b3', reason: 'error' }, { id: 'b4', reason: 'error' }] }))
      .mockResolvedValueOnce(okResult({ done: 2, doneIds: ['b3', 'b4'], skipped: [] }));
    render(<BulkConsumeModal bottleIds={['b1', 'b2', 'b3', 'b4']} onClose={() => {}} onDone={() => {}} />);

    fireEvent.click(screen.getByText('bulk.consumeSubmit:{"count":4}'));
    fireEvent.click(await screen.findByRole('button', { name: 'common.undo' }));

    expect(await screen.findByText('trash.restoredInfo:{"count":2}')).toBeTruthy();
    expect(screen.getByText('bulk.consumeUndoFailed:{"count":2}')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));

    expect(await screen.findByText('trash.restoredInfo:{"count":4}')).toBeTruthy();
    expect(bulkRestoreBottles).toHaveBeenLastCalledWith(apiFetch, ['b3', 'b4']);
    expect(screen.queryByText(/bulk\.consumeUndoFailed/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.retry' })).toBeNull();
  });

  test('an Undo refused as a whole (rate limit) says why, keeps the take-out\'s title and offers Retry', async () => {
    bulkConsumeBottles.mockResolvedValueOnce(okResult({ done: 3, doneIds: ['b1', 'b2', 'b3'], skipped: [] }));
    bulkRestoreBottles
      .mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({ error: 'Too many write requests' }) })
      .mockResolvedValueOnce(okResult({ done: 3, doneIds: ['b1', 'b2', 'b3'], skipped: [] }));
    render(<BulkConsumeModal bottleIds={['b1', 'b2', 'b3']} onClose={() => {}} onDone={() => {}} />);

    fireEvent.click(screen.getByText('bulk.consumeSubmit:{"count":3}'));
    fireEvent.click(await screen.findByRole('button', { name: 'common.undo' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('errors.rateLimited');
    // Nothing came back: never "Bottles restored".
    expect(screen.queryByText('trash.restoredTitle')).toBeNull();
    expect(screen.getByText('bulk.consumeDoneTitle')).toBeTruthy();
    expect(screen.getByText('bulk.consumeUndoFailed:{"count":3}')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(await screen.findByText('trash.restoredInfo:{"count":3}')).toBeTruthy();
    expect(bulkRestoreBottles).toHaveBeenLastCalledWith(apiFetch, ['b1', 'b2', 'b3']);
  });

  test('nothing taken out, nothing to undo', async () => {
    bulkConsumeBottles.mockResolvedValueOnce(okResult({ done: 0, doneIds: [], skipped: [{ id: 'b1', reason: 'not_active' }] }));
    render(<BulkConsumeModal bottleIds={['b1']} onClose={() => {}} onDone={() => {}} />);

    fireEvent.click(screen.getByText('bulk.consumeSubmit:{"count":1}'));
    expect(await screen.findByText('bulk.doneInfo:{"count":0}')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'common.undo' })).toBeNull();
  });
});

describe('BulkReserveModal', () => {
  test('reserve mode sends the note and the year; clear mode sends nulls', async () => {
    bulkUpdateBottles.mockResolvedValue(okResult({ done: 1, skipped: [] }));
    const { unmount } = render(<BulkReserveModal bottleIds={['b1']} onClose={() => {}} onDone={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText('bottleDetail.reservedForPlaceholder'), { target: { value: 'Anna' } });
    fireEvent.change(screen.getByPlaceholderText('bottleDetail.reservedUntilPlaceholder'), { target: { value: '2030' } });
    fireEvent.click(screen.getByText('bulk.reserveSubmit'));
    await waitFor(() => expect(bulkUpdateBottles).toHaveBeenCalledWith(apiFetch, ['b1'], { reservedFor: 'Anna', reservedUntil: 2030 }));
    unmount();

    render(<BulkReserveModal bottleIds={['b1']} onClose={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByLabelText('bulk.clearMode'));
    fireEvent.click(screen.getByText('bulk.clearSubmit'));
    await waitFor(() => expect(bulkUpdateBottles).toHaveBeenLastCalledWith(apiFetch, ['b1'], { reservedFor: null, reservedUntil: null }));
  });

  test('reserve mode with nothing filled in is refused locally', async () => {
    render(<BulkReserveModal bottleIds={['b1']} onClose={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByText('bulk.reserveSubmit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('bulk.reserveNeedsSomething');
    expect(bulkUpdateBottles).not.toHaveBeenCalled();
  });
});

describe('BulkAddToListModal', () => {
  test('offers the cellar\'s lists, adds in one request, and names the list in the outcome', async () => {
    getWineLists.mockResolvedValue(okResult([{ _id: 'l1', name: 'Dinner menu', structureMode: 'auto' }]));
    addBottlesToWineList.mockResolvedValue(okResult({ added: 1, skipped: [{ id: 'b2', reason: 'already_on_list' }], list: { _id: 'l1', name: 'Dinner menu' } }));
    render(<BulkAddToListModal bottleIds={['b1', 'b2']} cellarId="c1" onClose={() => {}} onDone={() => {}} />);

    const select = await screen.findByRole('combobox');
    fireEvent.change(select, { target: { value: 'l1' } });
    fireEvent.click(screen.getByText('bulk.listSubmit'));

    await waitFor(() => expect(addBottlesToWineList).toHaveBeenCalledWith(apiFetch, 'l1', ['b1', 'b2'], undefined));
    expect(getWineList).not.toHaveBeenCalled(); // auto list: no section lookup
    expect(await screen.findByText('bulk.doneInfo:{"count":1}')).toBeTruthy();
    expect(screen.getByText('bulk.listSkippedInfo:{"count":1}')).toBeTruthy();
    expect(screen.getByText('Dinner menu')).toBeTruthy();
  });

  test('a new list prints the symbol of the currency it is made in', async () => {
    getWineLists.mockResolvedValue(okResult([]));
    createWineList.mockResolvedValue(okResult({ _id: 'l9' }));
    addBottlesToWineList.mockResolvedValue(okResult({ added: 1, skipped: [], list: { _id: 'l9', name: 'Terrace' } }));
    render(<BulkAddToListModal bottleIds={['b1']} cellarId="c1" onClose={() => {}} onDone={() => {}} />);
    fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Terrace' } });
    fireEvent.click(screen.getByText('bulk.listSubmit'));
    await waitFor(() => expect(addBottlesToWineList).toHaveBeenCalledWith(apiFetch, 'l9', ['b1'], undefined));
    expect(createWineList.mock.calls).toEqual([[apiFetch, { cellar: 'c1', name: 'Terrace', currency: 'SEK', currencySymbol: 'kr' }]]);
  });

  const LISTS = [{ _id: 'l1', name: 'Dinner menu', structureMode: 'auto' }];
  const addToFirst = async () => {
    render(<BulkAddToListModal bottleIds={['b1', 'b2']} cellarId="c1" onClose={() => {}} onDone={() => {}} />);
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'l1' } });
    fireEvent.click(screen.getByText('bulk.listSubmit'));
  };

  test('does not say "already on the list" of a wine that cannot be put on it', async () => {
    getWineLists.mockResolvedValue(okResult(LISTS));
    addBottlesToWineList.mockResolvedValue(okResult({
      added: 0, skipped: [{ id: 'b1', reason: 'already_on_list' }, { id: 'b2', reason: 'no_wine' }], list: LISTS[0],
    }));
    await addToFirst();
    expect(await screen.findByText('bulk.listSkippedMixed:{"count":2}')).toBeTruthy();
    expect(screen.queryByText(/bulk\.listSkippedInfo/)).toBeNull();
  });

  test('says why when the member may no longer change the list', async () => {
    getWineLists.mockResolvedValue(okResult(LISTS));
    addBottlesToWineList.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'Only the owner and the editors of a cellar can change its wine lists.', code: 'wine_list_read_only' }) });
    await addToFirst();
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the owner and the editors of a cellar can change its wine lists.');
  });

  test('lists that cannot be read are said to be so, not shown as none', async () => {
    getWineLists.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'Cellar not found' }) });
    render(<BulkAddToListModal bottleIds={['b1']} cellarId="c1" onClose={() => {}} onDone={() => {}} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('bulk.listLoadError');
    expect(screen.queryByText('bulk.listNone')).toBeNull();
  });
});

describe('BulkDrinkWindowModal', () => {
  test('sends only the filled-in years as integers and shows the outcome', async () => {
    bulkUpdateBottles.mockResolvedValue(okResult({ done: 3, skipped: [{ id: 'b3', reason: 'invalid' }] }));
    const onDone = vi.fn();
    const { container } = render(<BulkDrinkWindowModal bottleIds={['b1', 'b2', 'b3']} onClose={() => {}} onDone={onDone} />);
    expect(screen.getByText('bulk.windowTitle:{"count":3}')).toBeTruthy();
    const inputs = container.querySelectorAll('input[type="number"]');
    fireEvent.change(inputs[0], { target: { value: '2028' } });
    fireEvent.change(inputs[1], { target: { value: '2040' } });
    fireEvent.click(screen.getByText('bulk.windowSubmit'));
    await waitFor(() => expect(bulkUpdateBottles).toHaveBeenCalledWith(apiFetch, ['b1', 'b2', 'b3'], { drinkFrom: 2028, drinkTo: 2040 }));
    expect(await screen.findByText('bulk.doneInfo:{"count":3}')).toBeTruthy();
    expect(screen.getByText('bulk.windowSkippedInfo:{"count":1}')).toBeTruthy();
    fireEvent.click(screen.getByText('bulk.close'));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test('refuses an empty form and a peak outside the window before calling the API', async () => {
    const { container } = render(<BulkDrinkWindowModal bottleIds={['b1']} onClose={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByText('bulk.windowSubmit'));
    expect(await screen.findByText('bulk.windowNeedsSomething')).toBeTruthy();
    const inputs = container.querySelectorAll('input[type="number"]');
    fireEvent.change(inputs[0], { target: { value: '2030' } });
    fireEvent.change(inputs[2], { target: { value: '2028' } });
    fireEvent.click(screen.getByText('bulk.windowSubmit'));
    expect(await screen.findByText('addBottle.peakBeforeWindow')).toBeTruthy();
    expect(bulkUpdateBottles).not.toHaveBeenCalled();
  });

  test('clear mode nulls all four years', async () => {
    bulkUpdateBottles.mockResolvedValue(okResult({ done: 2, skipped: [] }));
    render(<BulkDrinkWindowModal bottleIds={['b1', 'b2']} onClose={() => {}} onDone={() => {}} />);
    fireEvent.click(screen.getByLabelText('bulk.windowClearMode'));
    fireEvent.click(screen.getByText('bulk.windowClearSubmit'));
    await waitFor(() => expect(bulkUpdateBottles).toHaveBeenCalledWith(apiFetch, ['b1', 'b2'], { drinkFrom: null, drinkTo: null, peakFrom: null, peakUntil: null }));
  });
});
