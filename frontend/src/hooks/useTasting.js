import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { friendlyError, messageForResponse } from '../utils/friendlyError';

// How often a tasting page asks whether anything moved, by the stage the
// tasting is in. The question is cheap: the page sends the version it holds
// and gets the tasting back only when that changed.
const POLL_MS = { running: 4000, planned: 6000, revealed: 15000 };

/**
 * One tasting, kept fresh while its page is open.
 *
 * `session` is how this person reaches it (utils/tastingSession): a member's
 * or a guest's. The page polls while it is visible, at once when it becomes
 * visible again or the connection comes back, and not at all once the
 * tasting is closed. The latest request wins; a slow answer to an older one
 * is dropped.
 *
 * → { tasting, error, gone, offline, reload, apply }
 *   gone     the tasting is not there for this person (deleted, removed, left)
 *   offline  the last poll did not get through; what is shown may be stale
 *   apply    hand in the tasting an action's answer carried, so the page
 *            shows it without waiting for the next poll
 */
export default function useTasting(session, id) {
  const { t } = useTranslation();
  const [state, setState] = useState({ tasting: null, error: null, gone: false, offline: false });
  const version = useRef(null);
  const seq = useRef(0);
  const status = useRef(null);

  const apply = useCallback((tasting) => {
    if (!tasting || (version.current !== null && tasting.version < version.current)) return;
    version.current = tasting.version;
    status.current = tasting.status;
    // An answer already in hand is newer than any poll still on its way.
    seq.current += 1;
    setState({ tasting, error: null, gone: false, offline: false });
  }, []);

  const load = useCallback(async ({ whole = false, signal } = {}) => {
    const mine = ++seq.current;
    const latest = () => mine === seq.current && !(signal && signal.aborted);
    try {
      const res = await session.load(id, { version: whole || version.current === null ? undefined : version.current, signal });
      const body = await res.json().catch(() => null);
      if (!latest()) return;
      if (res.status === 404 || res.status === 401) {
        setState((s) => ({ ...s, gone: true, error: null }));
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
        setState({ tasting: body.tasting, error: null, gone: false, offline: false });
      }
    } catch (err) {
      if (!latest() || err?.name === 'AbortError') return;
      setState((s) => (s.tasting ? { ...s, offline: true } : { ...s, error: friendlyError(err, t) }));
    }
  }, [session, id, t]);

  useEffect(() => {
    version.current = null;
    status.current = null;
    setState({ tasting: null, error: null, gone: false, offline: false });
    const controller = new AbortController();
    let timer = null;
    let stopped = false;

    const schedule = () => {
      if (stopped) return;
      const wait = POLL_MS[status.current] ?? (status.current === 'closed' ? 0 : POLL_MS.planned);
      if (!wait) return;
      timer = setTimeout(async () => {
        if (!document.hidden) await load({ signal: controller.signal });
        schedule();
      }, wait);
    };
    const now = () => {
      if (stopped || document.hidden) return;
      clearTimeout(timer);
      load({ signal: controller.signal }).then(schedule);
    };

    load({ whole: true, signal: controller.signal }).then(schedule);
    document.addEventListener('visibilitychange', now);
    window.addEventListener('online', now);
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', now);
      window.removeEventListener('online', now);
    };
  }, [load]);

  const reload = useCallback(() => load({ whole: true }), [load]);
  return { ...state, reload, apply };
}
