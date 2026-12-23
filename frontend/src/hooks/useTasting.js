import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { friendlyError, messageForResponse } from '../utils/friendlyError';

// How often a tasting page asks whether anything moved, by the stage the
// tasting is in. The question is cheap: the page sends the version it holds
// and gets the tasting back only when that changed.
const POLL_MS = { running: 4000, planned: 6000, revealed: 15000 };

const NOTHING = { tasting: null, error: null, gone: false, seatGone: false, offline: false };

/**
 * One tasting, kept fresh while its page is open.
 *
 * `session` is how this person reaches it (utils/tastingSession): a member's
 * or a guest's. ONE loop asks: while the page is visible, at once when it
 * becomes visible again or the connection comes back, and not at all once
 * the tasting is closed or gone: a closed one only until a request for it that
 * did not get through has been answered. There is never more than one request on its
 * way; whoever asks meanwhile (a reload, the page becoming visible) waits
 * for that one. A request that hangs is given up by the session, which the
 * page shows as no connection.
 *
 * → { tasting, error, gone, seatGone, offline, reload, apply, show }
 *   gone      the tasting is not there for this person (deleted, removed, left)
 *   seatGone  the server said so of this tasting by name: the seat is gone for
 *             good, not merely unreachable (a guest's page then forgets its key)
 *   offline   the last request did not get through; what is shown may be stale
 *   apply     hand in the tasting an action's answer carried, so the page
 *             shows it without waiting for the next poll
 *   show      change what is on screen without an answer from the server:
 *             show(change, { unconfirmed, at }), `change` being some fields
 *             of the tasting or a function of it. `unconfirmed` is for a
 *             choice shown before its request is answered: from then on the
 *             polls ask for the whole tasting until one has arrived, so a
 *             change that never reached the server cannot stay on screen.
 *             With `at` (a version) nothing is shown once the tasting moved on.
 */
export default function useTasting(session, id) {
  const { t } = useTranslation();
  const [state, setState] = useState(NOTHING);
  const version = useRef(null);
  const status = useRef(null);
  const seq = useRef(0);
  // The screen shows something the server has not confirmed.
  const unconfirmed = useRef(false);
  // Gone: nothing more is asked.
  const over = useRef(false);
  // The last request did not get through.
  const failed = useRef(false);
  const aborter = useRef(null);
  const onItsWay = useRef(null);
  const queued = useRef(null);
  const arm = useRef(() => {});

  const apply = useCallback((tasting) => {
    if (!tasting || (version.current !== null && tasting.version < version.current)) return;
    version.current = tasting.version;
    status.current = tasting.status;
    unconfirmed.current = false;
    failed.current = false;
    // An answer already in hand is newer than any poll still on its way.
    seq.current += 1;
    setState({ ...NOTHING, tasting });
  }, []);

  const show = useCallback((change, { unconfirmed: ahead = false, at } = {}) => {
    if (at !== undefined && version.current !== at) return;
    if (ahead) unconfirmed.current = true;
    // What a poll still on its way carries is older than this.
    seq.current += 1;
    setState((s) => (s.tasting ? { ...s, tasting: { ...s.tasting, ...(typeof change === 'function' ? change(s.tasting) : change) } } : s));
  }, []);

  const load = useCallback(async ({ whole = false } = {}) => {
    const mine = ++seq.current;
    const signal = aborter.current ? aborter.current.signal : undefined;
    const latest = () => mine === seq.current && !(signal && signal.aborted);
    try {
      const all = whole || unconfirmed.current || version.current === null;
      const res = await session.load(id, { version: all ? undefined : version.current, signal });
      const body = await res.json().catch(() => null);
      if (!latest()) return;
      failed.current = !res.ok;
      // A member's 401 is a session that ran out, which the app handles
      // itself: here it is a request that did not get through. A guest has
      // no session: their key was not taken, and never will be.
      if (res.status === 404 || (res.status === 401 && session.guest)) {
        over.current = true;
        // A server with tastings switched off answers 404 for everything;
        // only the tasting's own "not found" says the seat is gone.
        const seatGone = res.status === 401 || Boolean(body && body.code === 'tasting_not_found');
        setState((s) => ({ ...s, gone: true, seatGone, error: null }));
        return;
      }
      if (!res.ok) {
        // A refusal while a tasting is on screen (a rate limit, a server
        // hiccup) is not a reason to take it away.
        setState((s) => (s.tasting ? { ...s, offline: true } : { ...s, error: messageForResponse(res, body, null, t) }));
        return;
      }
      if (body && body.unchanged) {
        setState((s) => (s.offline ? { ...s, offline: false } : s));
        return;
      }
      if (body && body.tasting) {
        version.current = body.tasting.version;
        status.current = body.tasting.status;
        unconfirmed.current = false;
        over.current = false;
        setState({ ...NOTHING, tasting: body.tasting });
      }
    } catch (err) {
      if (!latest() || err?.name === 'AbortError') return;
      failed.current = true;
      setState((s) => (s.tasting ? { ...s, offline: true } : { ...s, error: friendlyError(err, t) }));
    }
  }, [session, id, t]);

  // The one place a request starts. When it is back the loop is armed again.
  const ask = useCallback((options) => {
    const request = load(options).finally(() => {
      if (onItsWay.current === request) onItsWay.current = null;
      arm.current();
    });
    onItsWay.current = request;
    return request;
  }, [load]);

  // The whole tasting, now. While a request is on its way this one waits its
  // turn (the answer on its way may be older than what the caller just did),
  // and everyone who asks meanwhile shares it.
  const reload = useCallback(() => {
    if (!onItsWay.current) return ask({ whole: true });
    if (!queued.current) {
      queued.current = onItsWay.current.then(() => {
        queued.current = null;
        return ask({ whole: true });
      });
    }
    return queued.current;
  }, [ask]);

  useEffect(() => {
    version.current = null;
    status.current = null;
    unconfirmed.current = false;
    over.current = false;
    failed.current = false;
    onItsWay.current = null;
    queued.current = null;
    setState(NOTHING);
    const controller = new AbortController();
    aborter.current = controller;
    let timer = null;
    let stopped = false;

    const rest = () => stopped || over.current || (status.current === 'closed' && !failed.current);
    const turn = () => {
      timer = null;
      if (rest()) return;
      // Hidden, or a request is on its way already: look again in a while.
      if (document.hidden || onItsWay.current) arm.current();
      else ask();
    };
    arm.current = () => {
      clearTimeout(timer);
      timer = null;
      if (rest()) return;
      timer = setTimeout(turn, POLL_MS[status.current] ?? POLL_MS.planned);
    };
    const now = () => {
      if (rest() || document.hidden || onItsWay.current) return;
      clearTimeout(timer);
      timer = null;
      ask();
    };

    ask({ whole: true });
    document.addEventListener('visibilitychange', now);
    window.addEventListener('online', now);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      arm.current = () => {};
      document.removeEventListener('visibilitychange', now);
      window.removeEventListener('online', now);
    };
  }, [ask]);

  return { ...state, reload, apply, show };
}
