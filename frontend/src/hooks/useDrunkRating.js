import { useEffect, useState } from 'react';
import { getDrunkRating } from '../api/cellars';

// A year, or the no-vintage code: what a lot can be keyed by. 'Unknown' is no
// lot on the server (services/drunkRatings lotKey), so it is never asked about.
const LOT_VINTAGE = /^(\d{4}|NV)$/;

/**
 * The rating a bottle of `wineId` + `vintage` would show once added to
 * `cellarId`, from the bottles of it the member drank: { rating (0–100),
 * count } or null. Server: GET /api/cellars/:id/drunk-rating
 * (services/drunkRatings). Asked once the vintage typed reads as a year or
 * NV, a moment after the typing stops; the latest wine + vintage wins, and a
 * lookup that fails or is cancelled shows no hint.
 */
export default function useDrunkRating(apiFetch, cellarId, wineId, vintage) {
  const key = cellarId && wineId && LOT_VINTAGE.test(vintage || '') ? `${cellarId}|${wineId}|${vintage}` : null;
  const [answer, setAnswer] = useState({ key: null, drunkRating: null });

  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      getDrunkRating(apiFetch, cellarId, wineId, vintage, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!controller.signal.aborted) setAnswer({ key, drunkRating: data?.drunkRating || null });
        })
        // A hint, not a field: a lookup that fails leaves the form as it was.
        .catch(() => {});
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return answer.key === key ? answer.drunkRating : null;
}
