/**
 * mark_arrived's bottle_ids: a delivery is ONE call that reports each
 * bottle, never a loop the caller has to run, and its counts can be trusted
 * from the response alone. One ledger row makes the delivery one undo unit.
 */
jest.mock('../services/bottleOps', () => ({ addBottle: jest.fn(), updateBottleFields: jest.fn(), markArrived: jest.fn() }));
jest.mock('../services/findOrCreateWine', () => ({ findOrCreateWine: jest.fn() }));
jest.mock('../services/wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('./actionLedger', () => ({ logAction: jest.fn(), replay: jest.fn(async () => null), releaseClaim: jest.fn() }));
jest.mock('./mutationBudget', () => ({ takeMutationSlot: jest.fn(() => true), ipKeyFor: jest.fn(() => null), WRITE_WINDOW_MS: 900000 }));
jest.mock('./toolUtil', () => ({
  ...jest.requireActual('./toolUtil'),
  resolveCellarAccess: jest.fn(),
  resolveBottleAccess: jest.fn(),
}));

const z = require('zod');
const { markArrived } = require('../services/bottleOps');
const { resolveBottleAccess } = require('./toolUtil');
const { logAction, replay, releaseClaim } = require('./actionLedger');
const { takeMutationSlot } = require('./mutationBudget');
require('./tools/write');
const { allTools } = require('./registry');

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const CTX = { user: { id: 'u1', roles: ['user'] }, req: { user: { id: 'u1' } } };
const CELLAR = '0123456789abcdef01234567';
const NOT_ON_ORDER = { error: { status: 409, code: 'not_on_order', message: 'This bottle is not on order' } };
const added = new Date('2026-09-01T10:00:00Z');
const arrivedAt = new Date('2026-10-14T12:00:00Z');

// 24-hex ids, n of them: 'b' padded with the index.
const idOf = (i) => `b${String(i).padStart(23, '0')}`;
const ids = (n) => Array.from({ length: n }, (_, i) => idOf(i + 1));

// Bottles on order by default; `state` overrides one bottle by id.
function world(state = {}) {
  resolveBottleAccess.mockImplementation(async (_user, id) => {
    const s = state[id];
    if (s === 'missing') return null;
    return {
      bottle: { _id: id, status: 'ordered', addedToCellarAt: added, arrivalNotifiedAt: null, cellar: CELLAR, ...(s || {}) },
      cellar: { _id: CELLAR, name: 'Home' },
    };
  });
  markArrived.mockImplementation(async (bottle) => ({ bottle: { ...bottle, status: 'active', vintage: '2023', arrivedAt } }));
}

beforeEach(() => {
  jest.clearAllMocks();
  takeMutationSlot.mockReturnValue(true);
  replay.mockResolvedValue(null);
});

describe('mark_arrived — the delivery of several bottles', () => {
  test('a twelve bottle delivery arrives in ONE call, with a result for every id and exact counts', async () => {
    world();
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(12), arrived_on: '2026-10-14' }, CTX));
    expect(markArrived).toHaveBeenCalledTimes(12);
    expect(markArrived).toHaveBeenCalledWith(expect.anything(), { arrivedAt: '2026-10-14' }, CTX.req);
    expect(res.summary).toMatch(/^Arrived 12 of 12\./);
    expect(res.data).toMatchObject({ requested: 12, arrived: 12, already_arrived: 0, failed: 0 });
    expect(res.data.results).toHaveLength(12);
    expect(res.data.results[0]).toEqual({ bottle_id: idOf(1), outcome: 'arrived', status: 'active', arrived_at: arrivedAt.toISOString() });
  });

  test('the whole delivery is ONE ledger row (one undo), holding what undoing each bottle puts back', async () => {
    world();
    await tool('mark_arrived').handler({ bottle_ids: ids(3), idempotency_key: 'k1' }, CTX);
    expect(logAction).toHaveBeenCalledTimes(1);
    const entry = logAction.mock.calls[0][1];
    expect(entry).toMatchObject({ tool: 'mark_arrived', action: 'arrive_bulk', idempotencyKey: 'k1' });
    expect(entry.prev).toEqual({
      [idOf(1)]: { addedToCellarAt: added, arrivalNotifiedAt: null, cellar: CELLAR },
      [idOf(2)]: { addedToCellarAt: added, arrivalNotifiedAt: null, cellar: CELLAR },
      [idOf(3)]: { addedToCellarAt: added, arrivalNotifiedAt: null, cellar: CELLAR },
    });
    expect(entry.result.summary).toMatch(/^Arrived 3 of 3\./);
  });

  test('partial success is reported so the counts can be trusted: "Arrived 11 of 12. 1 not on order: <id>."', async () => {
    world();
    const all = ids(12);
    markArrived.mockImplementation(async (bottle) => (bottle._id === all[4]
      ? NOT_ON_ORDER
      : { bottle: { ...bottle, status: 'active', arrivedAt } }));
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: all }, CTX));
    expect(res.summary).toMatch(new RegExp(`^Arrived 11 of 12\\. 1 not on order: ${all[4]}\\.`));
    expect(res.data).toMatchObject({ requested: 12, arrived: 11, already_arrived: 0, failed: 1 });
    expect(res.data.results[4]).toEqual({ bottle_id: all[4], outcome: 'failed', error: { code: 'conflict', message: 'This bottle is not on order' } });
    // The ledger holds the eleven that arrived, not the one that did not.
    expect(Object.keys(logAction.mock.calls[0][1].prev)).toHaveLength(11);
    expect(logAction.mock.calls[0][1].prev[all[4]]).toBeUndefined();
  });

  test('an unknown id is not_found with the existing message, and does not stop the others', async () => {
    world({ [idOf(2)]: 'missing' });
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(3) }, CTX));
    expect(res.data.results[1].error).toEqual({ code: 'not_found', message: 'No such bottle, or you have no access to it. Find ids via search_bottles.' });
    expect(res.data).toMatchObject({ arrived: 2, failed: 1 });
    expect(res.summary).toContain(`1 not found: ${idOf(2)}.`);
  });

  test('a date refusal is reported per bottle with markArrived\'s own message', async () => {
    world();
    markArrived.mockResolvedValue({ error: { status: 400, message: 'arrivedAt cannot be before the bottle was ordered' } });
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2), arrived_on: '2020-01-01' }, CTX));
    expect(res.data.results.map((r) => r.error)).toEqual(Array(2).fill({ code: 'invalid_input', message: 'arrivedAt cannot be before the bottle was ordered' }));
    expect(res.summary).toContain('2 failed (arrivedAt cannot be before the bottle was ordered):');
    expect(logAction).not.toHaveBeenCalled();
  });

  test('a database fault on one bottle does not lose the ones that arrived: they still get their ledger row', async () => {
    world();
    markArrived.mockImplementation(async (bottle) => {
      if (bottle._id === idOf(2)) throw new Error('mongo went away');
      return { bottle: { ...bottle, status: 'active', arrivedAt } };
    });
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(3) }, CTX));
    expect(res.data.results[1].error.code).toBe('unavailable');
    expect(res.data).toMatchObject({ arrived: 2, failed: 1 });
    expect(Object.keys(logAction.mock.calls[0][1].prev)).toEqual([idOf(1), idOf(3)]);
  });
});

describe('mark_arrived — sending the same delivery again', () => {
  test('a bottle that already arrived is "already_arrived": not arrived twice, not a failure, not a fresh arrival', async () => {
    world({ [idOf(1)]: { status: 'active', arrivedAt }, [idOf(2)]: { status: 'active', arrivedAt } });
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(3) }, CTX));
    expect(markArrived).toHaveBeenCalledTimes(1);
    expect(res.data).toMatchObject({ requested: 3, arrived: 1, already_arrived: 2, failed: 0 });
    expect(res.data.results.map((r) => r.outcome)).toEqual(['already_arrived', 'already_arrived', 'arrived']);
    expect(res.summary).toMatch(/^Arrived 1 of 3\. 2 already arrived: /);
  });

  test('a repeat that changes nothing writes no ledger row (nothing to undo) and frees its idempotency key', async () => {
    world({ [idOf(1)]: { status: 'active', arrivedAt }, [idOf(2)]: { status: 'active', arrivedAt } });
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2), idempotency_key: 'k1' }, CTX));
    expect(res.summary).toMatch(/^Arrived 0 of 2\. 2 already arrived/);
    expect(res.data.undo).toBeUndefined();
    expect(logAction).not.toHaveBeenCalled();
    expect(releaseClaim).toHaveBeenCalledWith(CTX, 'k1', 'mark_arrived');
  });

  test('a bottle that is active but never arrived (added to the cellar directly) is "not on order", not "already arrived"', async () => {
    world({ [idOf(1)]: { status: 'active' } });
    markArrived.mockResolvedValue(NOT_ON_ORDER);
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2) }, CTX));
    expect(res.data.results[0]).toMatchObject({ outcome: 'failed', error: { code: 'conflict' } });
  });

  test('a bottle that arrived and was drunk since is still "already_arrived", not "not on order"', async () => {
    world({ [idOf(1)]: { status: 'consumed', arrivedAt } });
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2) }, CTX));
    expect(res.data.results[0]).toMatchObject({ outcome: 'already_arrived', status: 'consumed' });
    expect(res.data).toMatchObject({ arrived: 1, already_arrived: 1, failed: 0 });
  });

  test('the same id listed twice arrives once, and the counts still add up to what was sent', async () => {
    world();
    const [a, b] = ids(2);
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: [a, b, a.toUpperCase()] }, CTX));
    expect(markArrived).toHaveBeenCalledTimes(2);
    expect(res.data).toMatchObject({ requested: 3, arrived: 2, already_arrived: 0, failed: 0, duplicates_ignored: 1 });
    expect(res.summary).toMatch(/^Arrived 2 of 3\. 1 repeated id\(s\) ignored\./);
  });

  describe('the same delivery sent again while the first call is still running', () => {
    const LOST_RACE = { error: { status: 409, message: 'This bottle was modified by another request. Please refresh and try again.' } };

    // markArrived loses the save race on every bottle; the winner's state is what the re-read finds.
    const lose = (afterRace) => {
      world();
      markArrived.mockResolvedValue(LOST_RACE);
      const fresh = resolveBottleAccess.getMockImplementation();
      const reads = new Map();
      resolveBottleAccess.mockImplementation(async (user, id) => {
        const n = (reads.get(id) || 0) + 1;
        reads.set(id, n);
        // First read: on order (this call's view). Later reads: after the other call saved.
        const access = await fresh(user, id);
        return n === 1 ? access : { ...access, bottle: { ...access.bottle, ...afterRace(id) } };
      });
    };

    test('a bottle the other call arrived first is "already_arrived", not "invalid_input"', async () => {
      lose(() => ({ status: 'active', arrivedAt }));
      const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2) }, CTX));
      expect(res.data).toMatchObject({ requested: 2, arrived: 0, already_arrived: 2, failed: 0 });
      expect(res.data.results.map((r) => r.outcome)).toEqual(['already_arrived', 'already_arrived']);
      expect(res.summary).toMatch(/^Arrived 0 of 2\. 2 already arrived/);
      // This call arrived nothing, so it leaves nothing for undo_last: the call that won owns the ledger row.
      expect(logAction).not.toHaveBeenCalled();
    });

    test('a bottle that is still on order is a "conflict" with the reason, not "invalid_input"', async () => {
      lose(() => ({}));
      const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2) }, CTX));
      expect(res.data.results[0]).toEqual({
        bottle_id: idOf(1), outcome: 'failed',
        error: { code: 'conflict', message: LOST_RACE.error.message },
      });
      expect(res.data).toMatchObject({ arrived: 0, already_arrived: 0, failed: 2 });
    });

    test('the summary says "changed by another request" for it, and keeps "not on order" for a bottle that is not on order', async () => {
      lose(() => ({}));
      const lost = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2) }, CTX));
      expect(lost.summary).toBe(`Arrived 0 of 2. 2 changed by another request: ${idOf(1)}, ${idOf(2)}.`);

      world();
      markArrived.mockImplementation(async (bottle) => (bottle._id === idOf(1) ? NOT_ON_ORDER : LOST_RACE));
      const mixed = parse(await tool('mark_arrived').handler({ bottle_ids: ids(2) }, CTX));
      expect(mixed.summary).toBe(`Arrived 0 of 2. 1 not on order: ${idOf(1)}. 1 changed by another request: ${idOf(2)}.`);
    });

    test('a bottle deleted in the meantime is "not_found"', async () => {
      lose(() => ({}));
      const reread = resolveBottleAccess.getMockImplementation();
      let calls = 0;
      resolveBottleAccess.mockImplementation(async (...a) => (++calls === 1 ? reread(...a) : null));
      const res = parse(await tool('mark_arrived').handler({ bottle_ids: [idOf(1)] }, CTX));
      expect(res.data.results[0]).toMatchObject({ outcome: 'failed', error: { code: 'not_found' } });
    });

    test('the bottles this call did arrive keep their ledger row, with the lost ones left out of it', async () => {
      world();
      markArrived.mockImplementation(async (bottle) => (bottle._id === idOf(2)
        ? LOST_RACE
        : { bottle: { ...bottle, status: 'active', vintage: '2023', arrivedAt } }));
      const fresh = resolveBottleAccess.getMockImplementation();
      const seen = new Set();
      resolveBottleAccess.mockImplementation(async (user, id) => {
        const access = await fresh(user, id);
        const again = seen.has(id);
        seen.add(id);
        return again ? { ...access, bottle: { ...access.bottle, status: 'active', arrivedAt } } : access;
      });
      const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(3) }, CTX));
      expect(res.data).toMatchObject({ requested: 3, arrived: 2, already_arrived: 1, failed: 0 });
      expect(res.data.results.map((r) => r.outcome)).toEqual(['arrived', 'already_arrived', 'arrived']);
      expect(Object.keys(logAction.mock.calls[0][1].prev)).toEqual([idOf(1), idOf(3)]);
    });
  });

  test('an idempotency_key that already completed replays the first answer without touching a bottle', async () => {
    world();
    const first = { content: [{ type: 'text', text: JSON.stringify({ summary: 'Arrived 12 of 12.', data: { arrived: 12 } }) }] };
    replay.mockResolvedValue(first);
    const res = await tool('mark_arrived').handler({ bottle_ids: ids(12), idempotency_key: 'k1' }, CTX);
    expect(res).toBe(first);
    expect(markArrived).not.toHaveBeenCalled();
    expect(takeMutationSlot).not.toHaveBeenCalled();
  });
});

describe('mark_arrived — write budget', () => {
  test('a delivery charges one write slot per bottle, all up front: the call already paid for the first', async () => {
    world();
    await tool('mark_arrived').handler({ bottle_ids: ids(12) }, CTX);
    expect(tool('mark_arrived').selfBudgeted).toBeUndefined();
    expect(takeMutationSlot).toHaveBeenCalledTimes(1);
    expect(takeMutationSlot).toHaveBeenCalledWith('u1', 11, null);
  });

  test('a delivery the budget cannot cover is refused whole: no bottle is touched, the idempotency key is freed', async () => {
    world();
    takeMutationSlot.mockReturnValue(false);
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: ids(12), idempotency_key: 'k1' }, CTX));
    expect(res.error.code).toBe('rate_limited');
    expect(res.error.message).toContain('12 arrivals');
    expect(markArrived).not.toHaveBeenCalled();
    expect(logAction).not.toHaveBeenCalled();
    expect(releaseClaim).toHaveBeenCalledWith(CTX, 'k1', 'mark_arrived');
  });

  test('one bottle costs nothing beyond the slot the call already took', async () => {
    world();
    await tool('mark_arrived').handler({ bottle_ids: [idOf(1), idOf(1)] }, CTX);
    await tool('mark_arrived').handler({ bottle_id: idOf(1) }, CTX);
    expect(takeMutationSlot).not.toHaveBeenCalled();
  });
});

describe('mark_arrived — one bottle (bottle_id) answers with that bottle', () => {
  test('gets the single result, not a batch envelope', async () => {
    world();
    const res = parse(await tool('mark_arrived').handler({ bottle_id: idOf(1) }, CTX));
    expect(res.data).toEqual({ bottle_id: idOf(1), status: 'active', arrived_at: arrivedAt.toISOString() });
    expect(res.summary).toMatch(/^Arrived: 2023 bottle is now in "Home"/);
    expect(logAction).toHaveBeenCalledWith(CTX, expect.objectContaining({ action: 'arrive', bottle: idOf(1) }));
  });

  test('a bottle that is not found or not on order is still an error envelope', async () => {
    world({ [idOf(1)]: 'missing' });
    let res = await tool('mark_arrived').handler({ bottle_id: idOf(1) }, CTX);
    expect(res.isError).toBe(true);
    expect(parse(res).error.code).toBe('not_found');
    world();
    markArrived.mockResolvedValue(NOT_ON_ORDER);
    res = await tool('mark_arrived').handler({ bottle_id: idOf(1) }, CTX);
    expect(parse(res).error).toEqual({ code: 'conflict', message: 'This bottle is not on order' });
  });

  test('bottle_ids with one id is the retry-safe form: the same shape as a longer list', async () => {
    world({ [idOf(1)]: { status: 'active', arrivedAt } });
    const res = parse(await tool('mark_arrived').handler({ bottle_ids: [idOf(1)] }, CTX));
    expect(res.summary).toMatch(/^Arrived 0 of 1\. 1 already arrived/);
    expect(res.data).toMatchObject({ requested: 1, arrived: 0, already_arrived: 1, failed: 0 });
    expect(markArrived).not.toHaveBeenCalled();
  });

  test('exactly one of bottle_id and bottle_ids is required', async () => {
    world();
    for (const args of [{}, { bottle_id: idOf(1), bottle_ids: ids(2) }]) {
      const res = await tool('mark_arrived').handler(args, CTX);
      expect(res.isError).toBe(true);
      expect(parse(res).error.code).toBe('invalid_input');
    }
    expect(markArrived).not.toHaveBeenCalled();
    expect(replay).not.toHaveBeenCalled();
  });
});

describe('mark_arrived — the published schema', () => {
  const schema = z.object(tool('mark_arrived').inputSchema);

  test('bottle_ids takes 1 to 24 ids — the cap bulk_add has', () => {
    expect(schema.safeParse({ bottle_ids: ids(1) }).success).toBe(true);
    expect(schema.safeParse({ bottle_ids: ids(24) }).success).toBe(true);
    expect(schema.safeParse({ bottle_ids: ids(25) }).success).toBe(false);
    expect(schema.safeParse({ bottle_ids: [] }).success).toBe(false);
    expect(schema.safeParse({ bottle_ids: ['nope'] }).success).toBe(false);
  });

  test('arrived_on stays an optional YYYY-MM-DD', () => {
    expect(schema.safeParse({ bottle_ids: ids(1), arrived_on: '2026-10-14' }).success).toBe(true);
    expect(schema.safeParse({ bottle_ids: ids(1), arrived_on: '14/10/2026' }).success).toBe(false);
  });

  // docs/mcp-versioning.md: only a new OPTIONAL field may be added in place.
  test('bottle_id is still published and every argument is optional, so existing clients are unaffected', () => {
    expect(schema.safeParse({ bottle_id: idOf(1) }).success).toBe(true);
    const published = z.toJSONSchema(schema);
    expect(Object.keys(published.properties)).toEqual(['bottle_id', 'bottle_ids', 'arrived_on', 'idempotency_key']);
    expect(published.required || []).toEqual([]);
  });
});
