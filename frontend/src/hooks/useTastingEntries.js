import { useCallback, useEffect, useRef, useState } from 'react';
import { readDrafts, writeDrafts } from '../utils/tastingStore';

// A score is entered at a table, often in a cellar: the phone may have no
// signal, lock itself, or be put down mid-word. So what a taster enters is
// kept on the phone first and sent when it can be.
//
// A "draft" is an entry this phone holds that the server does not have yet.
// It is written to storage on every change, sent a moment after the taster
// stops typing (and when they move to another glass or leave the page), and
// taken out once the server answered with it. A send that fails for lack of
// a connection is tried again; one the server refuses for good (the host
// revealed the wine first) is dropped and named, so nobody thinks a score
// counted that did not.

const dropUndefined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

const SEND_AFTER_MS = 800;
const RETRY_MS = 6000;
// The server's reasons that will not change by trying again.
const FINAL = new Set(['tasting_wine_revealed', 'tasting_closed', 'tasting_no_such_glass', 'tasting_not_found', 'tasting_score_invalid']);

const sameGuess = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// A draft that never touched the guess (guess: undefined) says nothing about it.
const sameEntry = (a, b) => (a?.score ?? null) === (b?.score ?? null) && (a?.note || '') === (b?.note || '')
  && (!a?.scale || !b?.scale || a.scale === b.scale) && (a?.guess === undefined || sameGuess(a.guess, b?.guess));

/**
 * The taster's own entries of one tasting, local first.
 *
 * `session.saveEntry(id, letter, fields)` sends one (utils/tastingSession).
 * `onSaved(letter, entry)` hears what the server stored, so the page can
 * show it without waiting for the next poll.
 *
 * → { entryOf(letter), edit(letter, patch), stateOf(letter), flush, refused, clearRefused, unsent }
 *   entryOf   what to show for a glass: the draft, else what the server has
 *   stateOf   'saved' | 'saving' | 'waiting' (kept here, not sent yet) | 'empty'
 *   refused   [{ letter, why: 'late' | 'invalid' }]: drafts the server refused for good
 */
export default function useTastingEntries({ session, tasting, onSaved }) {
  const tastingId = tasting?.id;
  const tasterId = tasting?.me?.tasterId;
  const drafts = useRef({});
  const sending = useRef(new Set());
  const timer = useRef(null);
  const alive = useRef(true);
  const [, redraw] = useState(0);
  const [refused, setRefused] = useState([]);

  const glassOf = useCallback((letter) => (tasting?.glasses || []).find((g) => g.letter === letter) || null, [tasting]);
  const persist = useCallback(() => {
    if (tastingId && tasterId) writeDrafts(tastingId, tasterId, drafts.current);
    if (alive.current) redraw((n) => n + 1);
  }, [tastingId, tasterId]);

  // The newest flush, for the listeners and timers below: they are set up
  // once and must not send on every render that rebuilds the function.
  const flushNow = useRef(() => {});

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    if (!tastingId) return;
    let retry = false; // a send did not get through
    let again = false; // a draft changed while it was on its way
    for (const letter of Object.keys(drafts.current)) {
      const draft = drafts.current[letter];
      if (!draft || sending.current.has(letter)) continue;
      sending.current.add(letter);
      if (alive.current) redraw((n) => n + 1);
      let res = null;
      let body = null;
      try {
        res = await session.saveEntry(tastingId, letter, {
          score: draft.score ?? null,
          note: draft.note || '',
          ...(tasting?.ownScale && draft.scale ? { scale: draft.scale } : {}),
          ...(draft.guess !== undefined ? { guess: draft.guess } : {}),
        });
        body = await res.json().catch(() => null);
      } catch {
        res = null; // no connection: keep the draft
      }
      sending.current.delete(letter);
      const current = drafts.current[letter];
      if (res && res.ok) {
        // Changed again while it was on its way: that newer draft still goes out.
        if (current && current.at === draft.at) delete drafts.current[letter];
        else again = true;
        if (onSaved) onSaved(letter, body ? body.entry : null);
      } else if (res && (FINAL.has(body?.code) || res.status === 400 || res.status === 404)) {
        delete drafts.current[letter];
        // Too late (the wine was revealed, the tasting closed) or not accepted as it was.
        const why = res.status === 400 ? 'invalid' : 'late';
        if (alive.current) setRefused((list) => (list.some((r) => r.letter === letter) ? list : [...list, { letter, why }]));
      } else {
        retry = true;
      }
      persist();
    }
    if ((retry || again) && alive.current) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => { flushNow.current(); }, retry ? RETRY_MS : SEND_AFTER_MS);
    }
  }, [tastingId, tasting?.ownScale, session, onSaved, persist]);

  flushNow.current = flush;

  // Pick up what an earlier visit left unsent, and send it.
  useEffect(() => {
    alive.current = true;
    drafts.current = tastingId && tasterId ? readDrafts(tastingId, tasterId) : {};
    redraw((n) => n + 1);
    if (Object.keys(drafts.current).length) timer.current = setTimeout(() => { flushNow.current(); }, 0);
    return () => { alive.current = false; };
  }, [tastingId, tasterId]);

  // A draft the server caught up with, or whose wine was revealed, has nothing left to send.
  useEffect(() => {
    let changed = false;
    for (const letter of Object.keys(drafts.current)) {
      if (sending.current.has(letter)) continue;
      const glass = glassOf(letter);
      if (!glass || glass.revealed || sameEntry(drafts.current[letter], glass.my || { score: null, note: '' })) {
        delete drafts.current[letter];
        changed = true;
      }
    }
    if (changed) persist();
  }, [tasting]); // eslint-disable-line react-hooks/exhaustive-deps -- runs when the tasting moved, not when the helpers were rebuilt

  // Send what is left when the page is hidden or the connection comes back,
  // and once more on the way out.
  useEffect(() => {
    const onHide = () => { if (document.hidden) flushNow.current(); };
    const sendNow = () => { flushNow.current(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('online', sendNow);
    window.addEventListener('pagehide', sendNow);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('online', sendNow);
      window.removeEventListener('pagehide', sendNow);
      clearTimeout(timer.current);
      flushNow.current();
    };
  }, []);

  const entryOf = useCallback((letter) => {
    const draft = drafts.current[letter];
    const mine = glassOf(letter)?.my;
    const base = { score: null, note: '', guess: null, scale: tasting?.me?.scale || tasting?.scale };
    // A draft that did not touch the guess shows the one the server has.
    return draft ? { ...base, ...(mine ? { guess: mine.guess ?? null } : {}), ...dropUndefined(draft) } : { ...base, ...(mine || {}) };
  }, [glassOf, tasting]);

  const edit = useCallback((letter, patch) => {
    const before = entryOf(letter);
    const untouched = drafts.current[letter]?.guess === undefined && patch.guess === undefined;
    drafts.current[letter] = {
      score: before.score, note: before.note, scale: before.scale,
      ...(untouched ? {} : { guess: before.guess }),
      ...patch, at: Date.now(),
    };
    persist();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { flushNow.current(); }, SEND_AFTER_MS);
  }, [entryOf, persist]);

  const stateOf = useCallback((letter) => {
    if (sending.current.has(letter)) return 'saving';
    if (drafts.current[letter]) return 'waiting';
    const mine = glassOf(letter)?.my;
    return mine && (mine.score !== null || mine.note || mine.guess) ? 'saved' : 'empty';
  }, [glassOf]);

  return {
    entryOf, edit, stateOf, flush, refused,
    clearRefused: useCallback(() => setRefused([]), []),
    unsent: Object.keys(drafts.current).length,
  };
}
