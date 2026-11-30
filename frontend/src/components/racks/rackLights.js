import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useFeature } from '../../utils/featureFlags';
import { listLightControllers } from '../../api/lights';

/**
 * Whether lights can be set up for this rack yet: a grid, or a shelf with one
 * bottle in each place, not modular. Mirrors the server's rule
 * (backend utils/rackLightRows.js lightRows), which has the last word: a rack
 * it cannot number is refused with a code the set-up screen shows.
 */
export function rackTakesLights(rack) {
  if (!rack || rack.isModular) return false;
  const type = rack.type || 'grid';
  if (type === 'grid') return true;
  return type === 'shelf' && (rack.typeConfig?.bottlesPerCell || 1) === 1;
}

/**
 * The signed-in person's light controllers placed in this cellar, for the
 * "Set up lights" entry of the Racks page. Early access (flag cellarLights):
 * without it nothing is fetched and the list is empty. A list that cannot be
 * read leaves the entry out; the controllers are managed in Settings.
 */
export function useLightControllersHere(cellarId) {
  const lightsOn = useFeature('cellarLights');
  const { apiFetch } = useAuth();
  const [controllers, setControllers] = useState([]);

  useEffect(() => {
    if (!lightsOn || !cellarId) {
      setControllers((list) => (list.length ? [] : list));
      return undefined;
    }
    // The latest cellar wins: an answer for one left behind is dropped.
    let current = true;
    (async () => {
      try {
        const res = await listLightControllers(apiFetch);
        const data = res.ok ? await res.json() : null;
        if (current) setControllers((data?.controllers || []).filter((c) => c.cellar?.id === cellarId));
      } catch {
        if (current) setControllers([]);
      }
    })();
    return () => { current = false; };
  }, [lightsOn, cellarId, apiFetch]);

  return controllers;
}
