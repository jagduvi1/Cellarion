import {
  getTasting, saveTastingEntry, saveTastingRanking, leaveTasting, getTastingVocabulary, getTastingFlavourWords, bringTastingWines, takeBackTastingWine, setMyTastingWineAnswer,
  getGuestTasting, saveGuestEntry, saveGuestRanking, leaveTastingAsGuest, getGuestVocabulary, getGuestFlavourWords, bringGuestWines, takeBackGuestWine, setMyGuestWineAnswer,
} from '../api/tastings';
import { GUEST } from './tastingStore';

// How one person reaches one tasting. A member goes through their session
// (apiFetch), a guest through the key their browser holds; the tasting page
// and its hooks (hooks/useTasting, hooks/useTastingEntries,
// hooks/useTastingVocabulary) are written against this and do not care
// which. What only a member can do — host a tasting, answer an invitation,
// save notes to a cellar — is not here: those screens call api/tastings with
// apiFetch themselves.
//
// `by` is who that person is on this device: what they enter and the server
// does not have yet is kept under it (utils/tastingStore).
//
// Every request made here is given up after GIVE_UP_MS. At a table the
// signal is often one bar: a request that hangs must end, so the loops that
// wait for it (the poll, the sending of entries) go on. The time runs until
// the whole answer is in, not until its headers are: a body that stalls
// half-way would hold those loops just the same.

export const GIVE_UP_MS = 15000;

/**
 * Run one request and give it up after GIVE_UP_MS, or when `outer` (the
 * caller's own signal) is aborted. `run(signal)` → the request's promise.
 * A request given up rejects with a TimeoutError, which the screens word as
 * no connection (utils/friendlyError).
 */
export function givenUpInTime(run, outer) {
  const controller = new AbortController();
  const onOuter = () => controller.abort(outer.reason);
  if (outer) {
    if (outer.aborted) controller.abort(outer.reason);
    else outer.addEventListener('abort', onOuter, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), GIVE_UP_MS);
  // The request is raced against the signal itself, so one that never
  // answers its abort still ends here.
  const ended = new Promise((_, reject) => {
    if (controller.signal.aborted) reject(controller.signal.reason);
    else controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  // Started at once, not a moment later: a send on the way out of the page
  // has only the event that announces the leaving to get going in.
  let request;
  try { request = run(controller.signal); } catch (err) { request = Promise.reject(err); }
  return Promise.race([request, ended]).finally(() => {
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onOuter);
  });
}

/**
 * One request with its answer read, all of it inside the time a request is
 * given. `send(signal)` → the request's promise.
 * → what the hooks read of a Response: { ok, status, headers, json() }, the
 *   body already in hand. A body that is no JSON (a proxy's error page) reads
 *   as null, so the status still says what happened; a body that could not be
 *   read (the connection went half-way) fails the request like one that never
 *   answered.
 */
function answered(send, outer) {
  return givenUpInTime(async (signal) => {
    const res = await send(signal);
    const body = await res.json().catch((err) => {
      if (err instanceof SyntaxError) return null;
      throw err;
    });
    return { ok: res.ok, status: res.status, headers: res.headers, json: async () => body };
  }, outer);
}

/** `by`: the id of the account that is signed in. */
export const memberSession = (apiFetch, by) => ({
  by,
  guest: false,
  load: (id, { version, signal } = {}) => answered((s) => getTasting(apiFetch, id, { version, signal: s }), signal),
  saveEntry: (id, letter, fields, options = {}) => answered((s) => saveTastingEntry(apiFetch, id, letter, fields, { ...options, signal: s })),
  saveRanking: (id, flight, order, options = {}) => answered((s) => saveTastingRanking(apiFetch, id, flight, order, { ...options, signal: s })),
  leave: (id) => answered((s) => leaveTasting(apiFetch, id, { signal: s })),
  vocabulary: () => answered((s) => getTastingVocabulary(apiFetch, { signal: s })),
  flavourWords: () => answered((s) => getTastingFlavourWords(apiFetch, { signal: s })),
  // The person's own bottle, where each taster brings one (components/tastings/YourBottle).
  bringWines: (id, wines, shown) => answered((s) => bringTastingWines(apiFetch, id, wines, { shown, signal: s })),
  takeWineBack: (id, wineId) => answered((s) => takeBackTastingWine(apiFetch, id, wineId, { signal: s })),
  answerForWine: (id, wineId, answer) => answered((s) => setMyTastingWineAnswer(apiFetch, id, wineId, answer, { signal: s })),
});

export const guestSession = (guestKey) => ({
  by: GUEST,
  guest: true,
  load: (id, { version, signal } = {}) => answered((s) => getGuestTasting(guestKey, id, { version, signal: s }), signal),
  saveEntry: (id, letter, fields, options = {}) => answered((s) => saveGuestEntry(guestKey, id, letter, fields, { ...options, signal: s })),
  saveRanking: (id, flight, order, options = {}) => answered((s) => saveGuestRanking(guestKey, id, flight, order, { ...options, signal: s })),
  leave: (id) => answered((s) => leaveTastingAsGuest(guestKey, id, { signal: s })),
  vocabulary: (id) => answered((s) => getGuestVocabulary(guestKey, id, { signal: s })),
  flavourWords: (id) => answered((s) => getGuestFlavourWords(guestKey, id, { signal: s })),
  bringWines: (id, wines, shown) => answered((s) => bringGuestWines(guestKey, id, wines, { shown, signal: s })),
  takeWineBack: (id, wineId) => answered((s) => takeBackGuestWine(guestKey, id, wineId, { signal: s })),
  answerForWine: (id, wineId, answer) => answered((s) => setMyGuestWineAnswer(guestKey, id, wineId, answer, { signal: s })),
});
