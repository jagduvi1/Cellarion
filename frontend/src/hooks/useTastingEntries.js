import { useCallback, useEffect, useRef, useState } from 'react';
import { keepUnsent, readUnsent } from '../utils/tastingStore';
import { fitOrder, flightOfKey, isWholeOrder, rankable, rankingKey, storedOrder } from '../utils/tastingRanking';
import { asKeptText, isSameText } from '../utils/plainText';
import { changedFlavours, hasFlavours } from '../utils/tastingFlavours';
import { GRID_TEXTS } from '../config/tastings';

// A score is entered at a table, often in a cellar: the phone may have no
// signal, lock itself, or be put down mid-word. So what a taster enters is
// kept on the phone first and sent when it can be.
//
// A "draft" is what this phone holds of a glass that the server does not have
// yet: only the fields the taster changed (score, note, scale, guess, the list of
// flavours, and of the grid each step or line for itself), never a copy of the
// rest, so a screen that is behind cannot write an old score back when only the note was edited,
// nor take away a step that was chosen, or a flavour that was given, on another one. It is written to
// storage on every change, sent a moment after the taster stops typing (and when they move to
// another glass or leave the page), and taken out once the server answered
// with it. A send that fails for lack of a connection is tried again; one
// the server refuses for good (the host revealed the wine first, or took it
// out) is dropped and named, so nobody thinks a score counted that did not.
// A send that failed may have arrived all the same, its answer lost: once the
// wine is revealed the tasting itself says what counted, and that is asked
// before anything is named.
//
// Where the wines are ranked there is a draft for a flight as well: the whole
// order of it, best first, which is sent whole. It goes the same way as the
// others, with one difference: when a wine joins the flight meanwhile, the
// order waits on the phone until the taster has placed that wine too.
//
// The server stores text trimmed and cleaned. A field goes on showing what
// was typed, the space before the next word included, for as long as the
// server's text is that text (utils/plainText).

const SEND_AFTER_MS = 800;
const RETRY_MS = 6000;
// The server's reasons that will not change by trying again, and what each
// one means for the draft.
const REFUSED = {
  tasting_wine_revealed: 'late',
  tasting_closed: 'late',
  tasting_no_such_glass: 'gone',
  tasting_score_invalid: 'invalid',
};

/**
 * What a refusal means for the draft it refused: 'late', 'gone' or 'invalid'
 * name it for good; 'seat' says this person no longer reaches the tasting
 * this way (the draft waits on the phone for the poll to say what became of
 * the seat: components/tastings/TastingRoom); null says try again.
 */
function refusalOf(res, body, guest) {
  const why = REFUSED[body && body.code];
  if (why) return why;
  // A member's 401 is a session that ran out, which comes back; a guest's key does not.
  if (res.status === 404 || (res.status === 401 && guest)) return 'seat';
  if (res.status === 400) return 'invalid';
  return null;
}

/**
 * The same for a ranking. A wine it names that is not there any more was
 * taken out since this screen was drawn: the next poll says so, and the order
 * goes out again without it.
 */
const rankingRefusalOf = (res, body, guest) => (body && body.code === 'tasting_no_such_glass' ? null : refusalOf(res, body, guest));

const trimmed = (text) => (typeof text === 'string' ? text.trim() : '');
const emptyGuess = (guess) => !guess || (!guess.wine && !(guess.grapes || []).length && !guess.country && !guess.region
  && !trimmed(guess.appellation) && !guess.vintage && !trimmed(guess.producer) && (guess.price === null || guess.price === undefined));
// A guess in the shape two are compared in: its texts as the server keeps a text.
const asCompared = (guess) => (emptyGuess(guess) ? null : { ...guess, appellation: asKeptText(guess.appellation), producer: asKeptText(guess.producer) });
const sameGuess = (draft, stored) => JSON.stringify(asCompared(draft)) === JSON.stringify(asCompared(stored));

// The same for one field of a grid: a line as the server keeps a text, a step as it is, nothing as null.
const asKept = (value) => (typeof value === 'string' ? asKeptText(value) : value) || null;
const sameSteps = (draft, stored) => Object.keys(draft).every((field) => asKept(draft[field]) === asKept(stored?.[field]));

/** Has the server every field this draft touched? Text is compared as the server stores it. */
function caughtUp(draft, mine, myScale) {
  if (draft.score !== undefined && (draft.score ?? null) !== (mine?.score ?? null)) return false;
  if (draft.note !== undefined && !isSameText(draft.note, mine?.note)) return false;
  if (draft.scale !== undefined && draft.scale !== ((mine && mine.score !== null && mine.scale) || myScale)) return false;
  if (draft.guess !== undefined && !sameGuess(draft.guess, mine?.guess)) return false;
  if (draft.grid !== undefined && !sameSteps(draft.grid, mine?.grid)) return false;
  if (draft.flavours !== undefined && !hasFlavours(draft, mine?.flavours)) return false;
  return true;
}

// A ranking that did not count, named wine by wine; one that was only to be cleared names the wines it would have cleared.
const lostOrder = (order, glasses, flight, why) => (order.length ? order : storedOrder(glasses, flight)).map((letter) => ({ letter, why }));

// The texts of a draft as they were typed, by the field each stands in.
const textsOf = (draft) => ({
  ...(typeof draft.note === 'string' ? { note: draft.note } : {}),
  ...(draft.guess ? { appellation: draft.guess.appellation, producer: draft.guess.producer } : {}),
  ...Object.fromEntries(GRID_TEXTS.filter((field) => typeof draft.grid?.[field] === 'string').map((field) => [field, draft.grid[field]])),
});
// What was typed, for as long as the server's text is that text.
const asTyped = (typed, stored) => (typeof typed === 'string' && isSameText(typed, stored) ? typed : stored || '');

/**
 * The taster's own entries of one tasting, local first.
 *
 * `session.by` is whose they are on this phone (utils/tastingSession),
 * `session.saveEntry(id, letter, fields, options)` sends one, and
 * `session.saveRanking(id, flight, order, options)` the order of a flight.
 * `onSaved(letter, entry)` and `onRanked(flight, order)` hear what the server
 * stored, so the page can show it without waiting for the next poll.
 *
 * → { entryOf(letter), edit(letter, patch), stateOf(letter), rankingOf(flight), rank(flight, order), flush, discard, refused, clearRefused,
 *     flavourTextOf(letter), keepFlavourText(letter, text) }
 *   entryOf   what to show for a glass: what the server has, with what is being changed here over it
 *   edit      some fields of it changed; of `grid` only the steps and lines that did, null for one that was cleared, and
 *             `flavours` as the whole list, each word cleaned
 *   stateOf   'saved' | 'saving' (on its way, or about to be) | 'waiting' (a send did not get through; kept here) | 'empty'
 *   rankingOf { order, rest, state }: the letters ranked, best first, the ones of the flight still to place, and stateOf for
 *             the order. An order is saved whole, so while a wine is still to place it is 'held' when the taster changed it
 *             (the server has another, or none) and 'empty' when there is nothing in it to save
 *   rank      the taster's order of a flight, whole; an empty one clears it
 *   flush     send what is kept now; resolves when everything on its way has an answer
 *   discard   the seat is gone, or its person signed out: nothing entered here stays on this phone, or is kept from now on
 *   refused   [{ letter, why: 'late' | 'gone' | 'invalid' }]: what was entered and did not count
 *   flavourTextOf, keepFlavourText   what stands in the glass's flavour field and is no word of it (yet). It is not sent, and
 *             is there for as long as the page is
 */
export default function useTastingEntries({ session, tasting, onSaved, onRanked }) {
  const { by } = session;
  const tastingId = tasting?.id;
  const tasterId = tasting?.me?.tasterId;
  const ownScale = Boolean(tasting?.ownScale);
  const drafts = useRef({});
  // The glasses as the newest tasting has them, for a pass that is already under way.
  const glasses = useRef([]);
  glasses.current = tasting?.glasses || [];
  const myScale = useRef(null);
  myScale.current = tasting?.me?.scale || tasting?.scale;
  // Text as it was typed and sent, by glass (textsOf).
  const typed = useRef({});
  // What stands in the flavour field of a glass, by glass.
  const flavourTexts = useRef({});
  // The scale the taster picked, until the tasting says the same.
  const picked = useRef(null);
  const sending = useRef(new Set());
  // Glasses whose last send did not get through.
  const failed = useRef(new Set());
  // Rankings held back: a wine joined the flight that the taster has not placed.
  const unplaced = useRef(new Set());
  // This person no longer reaches the tasting this way: nothing more is sent from here.
  const away = useRef(false);
  // Discarded: what a field still says on its way off the screen is not kept either.
  const over = useRef(false);
  const timer = useRef(null);
  const alive = useRef(true);
  const running = useRef(null);
  const again = useRef(false);
  // The page is on its way out: what is sent now may have to outlive it.
  const leaving = useRef(false);
  const [, redraw] = useState(0);
  const [refused, setRefused] = useState([]);

  const glassOf = useCallback((letter) => (tasting?.glasses || []).find((g) => g.letter === letter) || null, [tasting]);

  const draw = useCallback(() => { if (alive.current) redraw((n) => n + 1); }, []);

  // A draft goes to the phone as it is made and comes off it once it is dealt
  // with, each on its own: another page on this seat (a second tab, or the one
  // opened after this one was left) may hold others there, or a newer one of
  // the same glass. So one comes off only if it is still the one held here.
  const put = useCallback((key, draft) => {
    drafts.current[key] = draft;
    if (tastingId && tasterId) keepUnsent(by, tastingId, tasterId, key, draft);
  }, [by, tastingId, tasterId]);
  const drop = useCallback((key) => {
    const draft = drafts.current[key];
    delete drafts.current[key];
    failed.current.delete(key);
    if (draft && tastingId && tasterId && readUnsent(by, tastingId, tasterId)[key]?.at === draft.at) keepUnsent(by, tastingId, tasterId, key, undefined);
  }, [by, tastingId, tasterId]);

  // The phone's draft of it is the one that counts. Where it is not the one
  // held here, another page on this seat has sent it since, or changed it: an
  // older score sent now would undo that, and a change made here has to go on
  // top of it, or what was entered there would be gone.
  const catchUp = useCallback((key) => {
    const kept = readUnsent(by, tastingId, tasterId)[key];
    if (kept?.at === drafts.current[key]?.at) return;
    if (kept) drafts.current[key] = kept;
    else delete drafts.current[key];
  }, [by, tastingId, tasterId]);

  const name = useCallback((rows) => {
    if (!alive.current || !rows.length) return;
    setRefused((list) => [...list, ...rows.filter((row) => !list.some((r) => r.letter === row.letter))]);
  }, []);

  // Is the wine (or the flight) of this draft revealed on the screen as it is
  // now? Then what the server has of it is final, and in the glasses.
  const isRevealed = useCallback((key) => {
    const flight = flightOfKey(key);
    if (flight !== null) return !rankable(glasses.current, flight).length;
    return Boolean(glasses.current.find((g) => g.letter === key)?.revealed);
  }, []);
  // Has this draft nothing left to send? The server holds it for good, or it
  // is an order that waits for a wine and says nothing the server does not have.
  const isSettled = useCallback((key, draft) => {
    const flight = flightOfKey(key);
    if (flight === null) return isRevealed(key) && caughtUp(draft, glasses.current.find((g) => g.letter === key).my, myScale.current);
    const waits = !isWholeOrder(draft.order, rankable(glasses.current, flight));
    return (waits || isRevealed(key)) && Boolean(fitOrder(draft.order, glasses.current, flight).done);
  }, [isRevealed]);

  // The newest flush, for the listeners and timers below: they are set up
  // once and must not send on every render that rebuilds the function.
  const flushNow = useRef(() => Promise.resolve());

  // One pass over the drafts: each is sent and its answer dealt with.
  // → true when a send did not get through and is worth another try.
  const sendAll = useCallback(async () => {
    let retry = false;
    for (const letter of Object.keys(drafts.current)) {
      if (away.current) break;
      catchUp(letter);
      const draft = drafts.current[letter];
      if (!draft) continue;
      if (isSettled(letter, draft)) {
        drop(letter);
        draw();
        continue;
      }
      // The draft of a flight's ranking, or null for one glass. An order the
      // server would refuse for a wine it leaves out waits for the taster.
      const flight = flightOfKey(letter);
      if (flight !== null && !isWholeOrder(draft.order, rankable(glasses.current, flight))) {
        unplaced.current.add(letter);
        continue;
      }
      unplaced.current.delete(letter);
      const fields = flight !== null ? { order: draft.order } : {
        ...(draft.score !== undefined ? { score: draft.score } : {}),
        ...(draft.note !== undefined ? { note: draft.note } : {}),
        ...(ownScale && draft.scale ? { scale: draft.scale } : {}),
        ...(draft.guess !== undefined ? { guess: draft.guess } : {}),
        ...(draft.grid !== undefined ? { grid: draft.grid } : {}),
        // The words are cleaned before they are kept here, as the server cleans them (utils/flavourText).
        ...(draft.flavours !== undefined ? { flavours: draft.flavours.map(({ name }) => name), flavoursShown: draft.shown } : {}),
      };
      if (!Object.keys(fields).length) {
        drop(letter);
        draw();
        continue;
      }
      sending.current.add(letter);
      draw();
      let res = null;
      let body = null;
      try {
        // On the way out of the page the send is one the browser may finish after it.
        const options = leaving.current ? [{ keepalive: true }] : [];
        res = await (flight !== null ? session.saveRanking(tastingId, flight, draft.order, ...options) : session.saveEntry(tastingId, letter, fields, ...options));
        body = await res.json().catch(() => null);
      } catch {
        res = null; // no connection: keep the draft
      }
      sending.current.delete(letter);
      const unchanged = Boolean(drafts.current[letter]) && drafts.current[letter].at === draft.at;
      const why = res && !res.ok ? (flight !== null ? rankingRefusalOf : refusalOf)(res, body, session.guest) : null;
      if (res && res.ok) {
        failed.current.delete(letter);
        // Changed again while it was on its way: that newer draft still goes out.
        if (unchanged) drop(letter);
        if (flight !== null) {
          if (onRanked) onRanked(flight, draft.order);
        } else {
          typed.current[letter] = { ...typed.current[letter], ...textsOf(draft) };
          if (onSaved) onSaved(letter, body ? body.entry : null);
        }
      } else if (why === 'seat') {
        away.current = true;
        failed.current.add(letter);
      } else if (why === 'late' && failed.current.has(letter) && !isRevealed(letter)) {
        // An earlier send of it got no answer, and may be what the reveal
        // counted. It is kept until the tasting comes again and says so: the
        // reveal moved the version, so the next poll brings it.
      } else if (why === 'late' && isSettled(letter, drafts.current[letter] || draft)) {
        // Revealed while this send was on its way, with what it carried: an earlier one had arrived.
        drop(letter);
      } else if (why) {
        failed.current.delete(letter);
        // Not accepted as it was: a newer draft may be. Too late or gone: no draft of this glass can count.
        if (unchanged || why !== 'invalid') drop(letter);
        name(flight !== null ? lostOrder(draft.order, glasses.current, flight, why) : [{ letter, why }]);
      } else {
        failed.current.add(letter);
        retry = true;
        // No connection, or too many requests: the rest would fare the same,
        // each after a wait of its own. They are tried again together.
        if (!res || res.status === 429) {
          Object.keys(drafts.current).forEach((other) => failed.current.add(other));
          draw();
          break;
        }
      }
      draw();
    }
    return retry;
  }, [tastingId, ownScale, session, onSaved, onRanked, catchUp, drop, draw, name, isRevealed, isSettled]);

  const flush = useCallback(({ leaving: onTheWayOut = false } = {}) => {
    clearTimeout(timer.current);
    if (!tastingId) return Promise.resolve();
    if (onTheWayOut) leaving.current = true;
    // One send at a time: a flush asked for meanwhile is another pass after this one.
    if (running.current) {
      again.current = true;
      return running.current;
    }
    const pass = (async () => {
      let retry = false;
      try {
        do {
          again.current = false;
          retry = await sendAll();
        } while (again.current && !away.current);
      } finally {
        running.current = null;
        leaving.current = false;
      }
      if (retry && alive.current && !away.current) {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => { flushNow.current(); }, RETRY_MS);
      }
    })();
    running.current = pass;
    return pass;
  }, [tastingId, sendAll]);

  flushNow.current = flush;

  // Pick up what an earlier visit left unsent, and send it.
  useEffect(() => {
    alive.current = true;
    away.current = false;
    over.current = false;
    drafts.current = tastingId && tasterId ? readUnsent(by, tastingId, tasterId) : {};
    typed.current = {};
    flavourTexts.current = {};
    failed.current = new Set();
    unplaced.current = new Set();
    // A scale picked and not sent yet is in the newest draft that has one.
    const withScale = Object.values(drafts.current).filter((draft) => draft && draft.scale).sort((a, b) => (b.at || 0) - (a.at || 0));
    picked.current = withScale.length ? withScale[0].scale : null;
    redraw((n) => n + 1);
    if (Object.keys(drafts.current).length) timer.current = setTimeout(() => { flushNow.current(); }, 0);
    return () => { alive.current = false; };
  }, [by, tastingId, tasterId]);

  // The tasting moved. A draft the server caught up with has nothing left to
  // send; one whose wine was revealed or taken out cannot count any more, and
  // is named unless the server has it already.
  useEffect(() => {
    if (!tasting || !tasting.glasses) return;
    if (picked.current && picked.current === tasting.me?.scale) picked.current = null;
    let changed = false;
    let sendable = false;
    const lost = [];
    for (const letter of Object.keys(drafts.current)) {
      if (sending.current.has(letter)) continue;
      const draft = drafts.current[letter];
      const flight = flightOfKey(letter);
      if (flight !== null) {
        const letters = rankable(tasting.glasses, flight);
        const fitted = fitOrder(draft.order, tasting.glasses, flight);
        // After a send that did not get through, what the server holds may not
        // be what this screen shows: the order goes out again to be sure.
        if (fitted.done && failed.current.has(letter) && letters.length && isWholeOrder(draft.order, letters)) continue;
        if (fitted.order) {
          if (!isWholeOrder(fitted.order, letters)) failed.current.delete(letter);
          else if (unplaced.current.has(letter)) sendable = true; // the wine it waited for left again
          if (fitted.order.length === draft.order.length) continue;
          put(letter, { ...draft, order: fitted.order });
        } else {
          if (fitted.lost) lost.push(...lostOrder(draft.order, tasting.glasses, flight, fitted.lost));
          drop(letter);
        }
        changed = true;
        continue;
      }
      const glass = glassOf(letter);
      const has = Boolean(glass) && caughtUp(draft, glass.my, myScale.current);
      if (glass && !glass.revealed && !has) continue;
      if (has) {
        typed.current[letter] = { ...typed.current[letter], ...textsOf(draft) };
      } else {
        lost.push({ letter, why: glass ? 'late' : 'gone' });
      }
      drop(letter);
      changed = true;
    }
    if (changed) draw();
    name(lost);
    if (sendable) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { flushNow.current(); }, 0);
    }
  }, [tasting]); // eslint-disable-line react-hooks/exhaustive-deps -- runs when the tasting moved, not when the helpers were rebuilt

  // Send what is left when the page is hidden or the connection comes back,
  // and once more on the way out.
  useEffect(() => {
    const onHide = () => { if (document.hidden) flushNow.current({ leaving: true }); };
    const sendNow = () => { flushNow.current(); };
    const onLeave = () => { flushNow.current({ leaving: true }); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('online', sendNow);
    window.addEventListener('pagehide', onLeave);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('online', sendNow);
      window.removeEventListener('pagehide', onLeave);
      clearTimeout(timer.current);
      flushNow.current();
    };
  }, []);

  const entryOf = useCallback((letter) => {
    const mine = glassOf(letter)?.my || null;
    const kept = typed.current[letter] || {};
    const shown = {
      score: mine?.score ?? null,
      note: asTyped(kept.note, mine?.note),
      guess: mine?.guess
        ? { ...mine.guess, appellation: asTyped(kept.appellation, mine.guess.appellation), producer: asTyped(kept.producer, mine.guess.producer) }
        : null,
      grid: mine?.grid
        ? Object.fromEntries(Object.entries(mine.grid).map(([field, value]) => [field, GRID_TEXTS.includes(field) ? asTyped(kept[field], value) : value]))
        : null,
      flavours: mine?.flavours || [],
      // A score stays on the scale it was given on; a glass without one shows the taster's scale.
      scale: (mine && mine.score !== null && mine.scale) || (ownScale && picked.current) || tasting?.me?.scale || tasting?.scale,
    };
    const draft = drafts.current[letter];
    if (!draft) return shown;
    // Over it, what the taster changed here; `at` and `shown` are the draft's own, not fields of the entry.
    const touched = { ...draft };
    delete touched.at;
    delete touched.shown;
    return { ...shown, ...touched, ...(touched.grid ? { grid: { ...shown.grid, ...touched.grid } } : {}) };
  }, [glassOf, tasting, ownScale]);

  // Hold a draft on the phone, and send it a moment after the last change.
  const hold = useCallback((key, draft) => {
    if (over.current) return;
    const before = drafts.current[key];
    // A stamp that always moves, so a change made while a send is on its way is told from what was sent.
    put(key, { ...draft, at: Math.max(Date.now(), ((before && before.at) || 0) + 1) });
    draw();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { flushNow.current(); }, SEND_AFTER_MS);
  }, [put, draw]);

  const edit = useCallback((letter, patch) => {
    if (over.current) return;
    const { scale, flavours: showing } = entryOf(letter);
    catchUp(letter);
    const before = drafts.current[letter];
    // Of a grid the patch holds the fields that were touched, and so does the draft.
    const next = { ...before, ...patch, ...(patch.grid ? { grid: { ...before?.grid, ...patch.grid } } : {}) };
    if (patch.flavours) Object.assign(next, changedFlavours(before, showing, patch.flavours));
    if (patch.scale !== undefined) picked.current = patch.scale;
    // A score is a number on a scale: where each taster chooses theirs, the scale on this screen travels with it.
    else if (ownScale && patch.score !== undefined && patch.score !== null) next.scale = scale;
    hold(letter, next);
  }, [entryOf, ownScale, catchUp, hold]);

  const rank = useCallback((flight, order) => { hold(rankingKey(flight), { order }); }, [hold]);

  const stateOf = useCallback((letter) => {
    if (sending.current.has(letter)) return 'saving';
    if (drafts.current[letter]) return failed.current.has(letter) ? 'waiting' : 'saving';
    const mine = glassOf(letter)?.my;
    return mine && (mine.score !== null || mine.note || mine.guess || mine.grid || mine.flavours?.length) ? 'saved' : 'empty';
  }, [glassOf]);

  const rankingOf = useCallback((flight) => {
    const key = rankingKey(flight);
    const draft = drafts.current[key];
    const letters = rankable(tasting?.glasses, flight);
    const known = storedOrder(tasting?.glasses, flight);
    const order = (draft ? draft.order : known).filter((letter) => letters.includes(letter));
    const rest = letters.filter((letter) => !order.includes(letter));
    let state = order.length ? 'saved' : 'empty';
    if (order.length && rest.length) state = order.join() === known.join() ? 'empty' : 'held';
    else if (sending.current.has(key)) state = 'saving';
    else if (draft) state = failed.current.has(key) ? 'waiting' : 'saving';
    return { order, rest, state };
  }, [tasting]);

  const discard = useCallback(() => {
    clearTimeout(timer.current);
    away.current = true;
    over.current = true;
    flavourTexts.current = {};
    Object.keys(drafts.current).forEach(drop);
  }, [drop]);

  return {
    entryOf, edit, stateOf, rankingOf, rank, flush, discard, refused,
    clearRefused: useCallback(() => setRefused([]), []),
    flavourTextOf: useCallback((letter) => flavourTexts.current[letter] || '', []),
    keepFlavourText: useCallback((letter, text) => { if (!over.current) flavourTexts.current[letter] = text; }, []),
  };
}
