import { useCallback, useRef, useState } from 'react';

/**
 * One change on its way at a time, for a list whose buttons would cross each
 * other: until a change is answered the next tap sends nothing.
 *
 * `act(call)` runs a request and shows the tasting its answer carried
 * (components/tastings/TastingRoom).
 * → { busy, change }
 *   change(request, { waits })  `request()` → the call's promise, started only
 *                    when nothing is on its way. Resolves to what `act`
 *                    answered, or to null when nothing was sent; one that
 *                    `waits` is sent when its turn comes instead of dropped
 */
export default function useOneChange(act) {
  const [busy, setBusy] = useState(false);
  // Also for two taps that arrive before the page has drawn the first.
  const onItsWay = useRef(null);
  const newestAct = useRef(act);
  newestAct.current = act;

  const change = useCallback((request, { waits = false } = {}) => {
    if (onItsWay.current) {
      if (!waits) return Promise.resolve(null);
      const again = () => change(request, { waits });
      return onItsWay.current.then(again, again);
    }
    setBusy(true);
    const answered = (async () => {
      try {
        return await newestAct.current(request());
      } finally {
        onItsWay.current = null;
        setBusy(false);
      }
    })();
    onItsWay.current = answered;
    return answered;
  }, []);
  return { busy, change };
}
