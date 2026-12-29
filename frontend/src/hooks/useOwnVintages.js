import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getOwnVintages } from '../api/wines';

/**
 * The vintages the member has, has on order or has drunk of a wine, newest
 * first (GET /api/wines/:id/own-vintages). Empty until it answers, without a
 * wine, signed out, and when it fails: it only ever adds to a page. `version`:
 * anything that changes when the bottles do, to read it again.
 */
export default function useOwnVintages(wineId, { enabled = true, version = null } = {}) {
  const { apiFetch, user } = useAuth();
  const [found, setFound] = useState({ wineId: null, vintages: [] });
  const ask = enabled && !!wineId && !!user;
  useEffect(() => {
    if (!ask) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await getOwnVintages(apiFetch, wineId);
        const body = await res.json();
        if (!cancelled) setFound({ wineId, vintages: res.ok && Array.isArray(body.vintages) ? body.vintages : [] });
      } catch {
        if (!cancelled) setFound({ wineId, vintages: [] });
      }
    })();
    return () => { cancelled = true; };
  }, [ask, apiFetch, wineId, version]);
  return ask && found.wineId === wineId ? found.vintages : [];
}
