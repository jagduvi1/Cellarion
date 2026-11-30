import { useCallback, useEffect, useRef } from 'react';
import { probeRackLights } from '../../api/lights';

/**
 * The light set-up's probes, one at a time and in order.
 *
 * Every move of the slider and every tap in the walk-through lights
 * something. Sent side by side, a slow "light LED 95" could reach the server
 * after a later "light place 11" and undo it, which over a phone's Wi-Fi is
 * not rare. So a probe waits for the one before it, and while it waits only
 * the newest step is kept: the steps in between are dropped, never sent late.
 * The answer of a probe that a newer one has replaced is not shown either.
 * Leaving the screen cancels what is on its way.
 *
 * Returns probe(body, onAnswer): onAnswer({ res, data, error }) is called for
 * the newest step only, and never after the screen is gone.
 */
export function useLightProbe(apiFetch, rackId) {
  const queue = useRef({ busy: false, next: null, alive: true, abort: null });

  useEffect(() => {
    const q = queue.current;
    // Set here as well as cleared: StrictMode runs the cleanup and then the
    // effect again, and a flag only cleared would stay false for good.
    q.alive = true;
    return () => {
      q.alive = false;
      q.next = null;
      if (q.abort) q.abort.abort();
    };
  }, []);

  const pump = useCallback(async () => {
    const q = queue.current;
    if (q.busy || !q.next || !q.alive) return;
    const job = q.next;
    q.next = null;
    q.busy = true;
    const abort = new AbortController();
    q.abort = abort;
    const out = { res: null, data: null, error: null };
    try {
      out.res = await probeRackLights(apiFetch, rackId, job.body, { signal: abort.signal });
      out.data = await out.res.json().catch(() => null);
    } catch (error) {
      out.error = error;
    }
    q.busy = false;
    q.abort = null;
    if (!q.alive) return;
    if (!q.next) job.onAnswer(out);
    pump();
  }, [apiFetch, rackId]);

  return useCallback((body, onAnswer) => {
    queue.current.next = { body, onAnswer };
    pump();
  }, [pump]);
}
