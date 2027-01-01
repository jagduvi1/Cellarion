import { useEffect, useState } from 'react';
import { getPriceStops } from '../api/cellars';

/**
 * What the price slider of the filter window needs of the cellars in view:
 * { stops, lowest, highest, unpriced } in `currency` (GET
 * /api/cellars/multi/price-stops), or null while it is not known. Asked each
 * time the window opens, since any bottle added or drunk may have moved the
 * stops; the last answer for the same cellars and currency shows meanwhile.
 * Without an answer (offline, a server error) the window has its two fields and
 * no slider.
 */
export default function usePriceStops(apiFetch, { open, cellarIds, currency }) {
  const key = open && currency ? `${cellarIds.join(',')}|${currency}` : null;
  const [answer, setAnswer] = useState({ key: null, prices: null });

  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    getPriceStops(apiFetch, cellarIds, currency, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!controller.signal.aborted) setAnswer({ key, prices: Array.isArray(data?.stops) ? data : null });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return answer.key === key ? answer.prices : null;
}
