/**
 * services/apiWineResolve — the wine a program names in an add, and what ends
 * the add before there is anything to add.
 *
 * WHY THIS TEST EXISTS:
 * Which answers free an Idempotency-Key is what a program on a bad line lives
 * by: it sends the same request again under the same key. An answer that says
 * "send it again" and is kept is given back for days. The race it is about
 * cannot be brought about on demand, so services/wineCommit is a stand-in here.
 */
jest.mock('./audit', () => ({ logger: { warn: jest.fn() }, logAudit: jest.fn() }));
jest.mock('./wineVisibility', () => ({ findVisibleWine: jest.fn() }));
jest.mock('./wineCommit', () => ({ resolveOrMintWine: jest.fn() }));
jest.mock('./registryReadTracker', () => ({ recordRead: jest.fn(async () => null), readerFor: jest.fn(() => 'the reader') }));
jest.mock('./addOnUsage', () => ({ countNewWine: jest.fn(async () => ({})) }));
jest.mock('../config/contributionReview', () => ({ isOn: jest.fn(() => true) }));

const { logger } = require('./audit');
const { findVisibleWine } = require('./wineVisibility');
const { resolveOrMintWine } = require('./wineCommit');
const { recordRead } = require('./registryReadTracker');
const { countNewWine } = require('./addOnUsage');
const { resolveApiWine } = require('./apiWineResolve');

const ID = 'a'.repeat(24);
const SCRIPT = { user: { id: 'u1', roles: ['user'] }, apiToken: { id: 't1', scopes: ['write'] } };
const ADD_ON = { ...SCRIPT, apiToken: { id: 't2', scopes: ['bottles_add'], addOn: { clientId: 'addon_1', name: 'Planner' } } };
const newWine = { name: 'Cuvée A', producer: 'Domaine B', country: 'France' };
const allowance = (over) => ({ limit: 20, used: 0, left: 20, resetsInS: 3600, ...over });

beforeEach(() => jest.clearAllMocks());

test('by id: the wine the caller may see, their own private draft too', async () => {
  findVisibleWine.mockResolvedValue({ _id: ID });
  expect(await resolveApiWine({ wineDefinition: ID }, SCRIPT)).toEqual({ wine: { _id: ID }, created: false });
  expect(findVisibleWine).toHaveBeenCalledWith(ID, { userId: 'u1', roles: ['user'] });

  findVisibleWine.mockResolvedValue(null);
  expect(await resolveApiWine({ wineDefinition: ID }, SCRIPT)).toEqual({ notFound: true });
  for (const id of ['x', 5, { $ne: null }]) expect((await resolveApiWine({ wineDefinition: id }, SCRIPT)).answer.status).toBe(400);
});

test('two requests that create one wine at the same moment: the loser may send the same request again', async () => {
  resolveOrMintWine.mockResolvedValue({ error: { status: 409, message: 'raced, please retry' } });
  expect(await resolveApiWine({ newWine }, SCRIPT, { allowance: allowance() }))
    .toEqual({ answer: { status: 409, body: { error: 'raced, please retry' }, freesKey: true } });
});

test('a wine that is refused is an outcome, and is kept', async () => {
  resolveOrMintWine.mockResolvedValue({ error: { status: 400, message: 'country is required' } });
  expect(await resolveApiWine({ newWine }, SCRIPT, { allowance: allowance() }))
    .toEqual({ answer: { status: 400, body: { error: 'country is required' } } });
});

test('past the allowance nothing is created, and the answer says when to come back', async () => {
  resolveOrMintWine.mockResolvedValue({ noMatch: true });
  const { answer } = await resolveApiWine({ newWine }, ADD_ON, { allowance: allowance({ left: 0 }) });
  expect(resolveOrMintWine).toHaveBeenCalledWith(newWine, ADD_ON, { via: 'api', unchecked: true, matchOnly: true });
  expect(answer).toMatchObject({ status: 429, body: { code: 'new_wine_limit', limit: 20 }, freesKey: true, retryAfterS: 3600 });
  // The caller's own words for it, when it has some.
  const refusal = { status: 429, body: { code: 'told_wines_waiting' }, freesKey: true };
  expect(await resolveApiWine({ newWine }, ADD_ON, { allowance: { left: 0, refusal } })).toEqual({ answer: refusal });
  // On a server that creates no wines, waiting does not help.
  expect((await resolveApiWine({ newWine }, SCRIPT, { allowance: allowance({ limit: 0, left: 0 }) })).answer).not.toHaveProperty('retryAfterS');
});

test('several that come close: their identity only, counted as reads, and nothing is applied', async () => {
  const wine = { _id: ID, name: 'Cuvée A', producer: null, createdBy: 'somebody' };
  resolveOrMintWine.mockResolvedValue({ candidates: [{ wine, score: 0.9 }] });
  const { answer } = await resolveApiWine({ newWine }, SCRIPT, { allowance: allowance() });
  expect(answer).toMatchObject({ status: 200, freesKey: true });
  expect(answer.body.candidates).toEqual([{ score: 0.9, wine: { _id: ID, name: 'Cuvée A', producer: null, otherProducers: [], appellation: null, type: null, country: null, region: null, image: null } }]);
  expect(recordRead).toHaveBeenCalledWith('the reader', [ID]);
});

describe('a wine it creates', () => {
  beforeEach(() => resolveOrMintWine.mockResolvedValue({ wine: { _id: ID }, created: true }));

  test('is taken off the allowance, so a batch can share one, and counted for the add-on that sent it', async () => {
    const shared = allowance({ left: 1 });
    expect(await resolveApiWine({ newWine }, ADD_ON, { allowance: shared })).toEqual({ wine: { _id: ID }, created: true });
    expect(shared.left).toBe(0);
    expect(countNewWine.mock.calls).toEqual([[ADD_ON]]);
  });

  test('is counted for no add-on when the member\'s own script sent it', async () => {
    await resolveApiWine({ newWine }, SCRIPT, { allowance: allowance() });
    expect(countNewWine).not.toHaveBeenCalled();
  });

  test('is not lost to a counter that fails', async () => {
    countNewWine.mockRejectedValueOnce(new Error('mongo is away'));
    expect(await resolveApiWine({ newWine }, ADD_ON, { allowance: allowance() })).toMatchObject({ created: true });
    expect(logger.warn).toHaveBeenCalledWith({ err: expect.any(Error), clientId: 'addon_1' }, expect.stringContaining('not counted'));
  });
});
