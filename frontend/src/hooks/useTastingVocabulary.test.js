import { renderHook, act } from '@testing-library/react';
import { answer } from '../components/tastings/__fixtures__/tasting';

// The lists a guess is picked from: read once for a session, and tried again
// when the read failed, so one bad moment does not leave the country list
// empty for the evening.

const { default: useTastingVocabulary } = await import('./useTastingVocabulary');
const { memberSession } = await import('../utils/tastingSession');

const VOCAB = { countries: [{ id: 'c-it', name: 'Italy', code: 'IT' }], regions: [], grapes: [{ id: 'g-sy', name: 'Syrah', synonyms: ['Shiraz'] }] };
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const setup = (session, wanted = true) => renderHook(() => useTastingVocabulary(session, 'tasting1', wanted));

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test('read once for a session, however many places ask', async () => {
  const session = { vocabulary: vi.fn(async () => answer(VOCAB)) };
  const first = setup(session);
  const second = setup(session);
  await tick(0);
  expect(first.result.current).toEqual(VOCAB);
  expect(second.result.current).toEqual(VOCAB);
  expect(session.vocabulary).toHaveBeenCalledTimes(1);
});

test('the flavours offered are a list of their own, read once too', async () => {
  const FLAVOURS = { lang: 'en', words: [{ name: 'cherry' }] };
  const session = { vocabulary: vi.fn(async () => answer(VOCAB)), flavourWords: vi.fn(async () => answer(FLAVOURS)) };
  const guess = setup(session);
  const flavours = [1, 2].map(() => renderHook(() => useTastingVocabulary(session, 'tasting1', true, 'flavourWords')));
  await tick(0);
  expect([guess.result.current, ...flavours.map((one) => one.result.current)]).toEqual([VOCAB, FLAVOURS, FLAVOURS]);
  expect([session.vocabulary.mock.calls, session.flavourWords.mock.calls]).toEqual([[['tasting1']], [['tasting1']]]);
});

test('a tasting without guessing never asks', async () => {
  const session = { vocabulary: vi.fn(async () => answer(VOCAB)) };
  const { result } = setup(session, false);
  await tick(20000);
  expect(result.current).toBeNull();
  expect(session.vocabulary).not.toHaveBeenCalled();
});

test('a read that failed is tried again after a pause', async () => {
  const session = { vocabulary: vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(answer(VOCAB)) };
  const { result } = setup(session);
  await tick(0);
  expect(result.current).toBeNull();
  expect(session.vocabulary).toHaveBeenCalledTimes(1);
  await tick(3000);
  expect(session.vocabulary).toHaveBeenCalledTimes(2);
  expect(result.current).toEqual(VOCAB);
});

test('a refusal is tried again too', async () => {
  const session = { vocabulary: vi.fn().mockResolvedValueOnce(answer({ error: 'slow down' }, 429)).mockResolvedValue(answer(VOCAB)) };
  const { result } = setup(session);
  await tick(3000);
  expect(result.current).toEqual(VOCAB);
});

test('a request that hangs does not block it for good: it is given up, and the next try gets the lists', async () => {
  const apiFetch = vi.fn().mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(answer(VOCAB));
  const session = memberSession(apiFetch);
  const { result } = setup(session);
  await tick(14000);
  expect(apiFetch).toHaveBeenCalledTimes(1);
  expect(result.current).toBeNull();
  await tick(1100 + 3000);
  expect(apiFetch).toHaveBeenCalledTimes(2);
  expect(result.current).toEqual(VOCAB);
});

test('an answer whose body never arrives is given up too, and the next try gets the lists', async () => {
  const apiFetch = vi.fn()
    .mockImplementationOnce(async () => ({ ...answer({}), json: () => new Promise(() => {}) }))
    .mockResolvedValue(answer(VOCAB));
  const session = memberSession(apiFetch);
  const { result } = setup(session);
  await tick(14000);
  expect(apiFetch).toHaveBeenCalledTimes(1);
  expect(result.current).toBeNull();
  await tick(1100 + 3000);
  expect(apiFetch).toHaveBeenCalledTimes(2);
  expect(result.current).toEqual(VOCAB);
});

test('it tries a few times, then waits for the connection to come back', async () => {
  const session = { vocabulary: vi.fn(async () => { throw new TypeError('Failed to fetch'); }) };
  const { result } = setup(session);
  await tick(120000);
  expect(session.vocabulary).toHaveBeenCalledTimes(4);
  session.vocabulary.mockImplementation(async () => answer(VOCAB));
  await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
  expect(session.vocabulary).toHaveBeenCalledTimes(5);
  expect(result.current).toEqual(VOCAB);
});
