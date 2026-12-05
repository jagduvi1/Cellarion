import { useState, useMemo } from 'react';
import { LENSES, LENS_NONE, getLensStyle, bottleMatchesSearch } from '../../utils/rackLens';
import { useLightsLens } from './useLightsLens';

// The rack view's "Color by" lens and its search box: what the Racks page
// shows in `RackLensToolbar` and hands to the rack renderers, and the
// cellar's lights showing the same (`lights`, cellar lights early access).
export function useRackLens(racks, cellarId) {
  // Lens: which dimension colors the slots (type = classic wine-type colors;
  // LENS_NONE = none picked). Persisted like the view mode so the choice
  // survives navigation.
  const [lens, setLensState] = useState(() => {
    try {
      const stored = window.localStorage.getItem('cellarion.rackLens');
      return LENSES.includes(stored) || stored === LENS_NONE ? stored : 'type';
    } catch {
      return 'type';
    }
  });
  const setLens = (l) => {
    setLensState(l);
    try {
      window.localStorage.setItem('cellarion.rackLens', l);
    } catch {
      // not persisted — fine
    }
  };

  // Free-text search across rack slots — non-matching slots are dimmed.
  const [rackSearch, setRackSearch] = useState('');
  const searchActive = rackSearch.trim().length > 0;

  // Per-slot style callback for the renderers; null = default rendering.
  // Empty/disabled slots and non-matching bottles dim while searching so
  // matches pop; the lens picks the fill for filled slots.
  const getSlotStyle = useMemo(() => {
    if ((lens === 'type' || lens === LENS_NONE) && !searchActive) return null;
    return (slot) => {
      const bottle = slot?.bottle;
      const style = bottle ? getLensStyle(lens, bottle) : null;
      const dim = searchActive && (!bottle || !bottleMatchesSearch(bottle, rackSearch));
      return { ...(style || {}), dim };
    };
  }, [lens, searchActive, rackSearch]);

  // While searching, show a match count on every rack tab so cross-rack
  // hits are visible from the current rack.
  const matchCounts = useMemo(() => {
    if (!searchActive) return null;
    const counts = {};
    for (const r of racks) {
      counts[r._id] = r.slots.filter(s => s.bottle && bottleMatchesSearch(s.bottle, rackSearch)).length;
    }
    return counts;
  }, [racks, searchActive, rackSearch]);

  const lights = useLightsLens({ cellarId, racks, lens, rackSearch, searchActive });

  return { lens, setLens, rackSearch, setRackSearch, searchActive, getSlotStyle, matchCounts, lights };
}
