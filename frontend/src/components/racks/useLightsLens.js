import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { setLightScene } from '../../api/lights';
import { bottleMatchesSearch } from '../../utils/rackLens';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { useCellarLights, cellarLightsReady, notShownLine } from './rackLights';

// A pause in typing before the lights follow the search.
export const LIGHTS_DEBOUNCE_MS = 400;
// The most bottles one scene may name (backend services/lightSceneOps).
export const MAX_SCENE_BOTTLES = 500;

/**
 * "Show on lights" on the Racks page (early access, flag cellarLights): while
 * it is on, the cellar's lights show the rack view's "Color by" (POST
 * /api/cellars/:id/lights/scene, `lens`), for every placed bottle of the
 * cellar, or, while the rack search is active, only the bottles it found
 * in all racks. A change of view or search is sent after a short pause; the
 * answer of a request a newer one replaced is dropped. Turning it off or
 * leaving the page ends the rack view on the lights. The server lights it
 * for five minutes from the last change, and then the switch is off again:
 * it is never sent again by itself.
 *
 * Offered only when a rack of the cellar has its lights set up and its
 * controller connected. Returns { available, on, setOn, note } — `note` says
 * what was left out, or why it failed, in one line.
 */
export function useLightsLens({ cellarId, racks, lens, rackSearch, searchActive }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const info = useCellarLights(cellarId);
  const available = cellarLightsReady(info);
  const [on, setOn] = useState(false);
  const [note, setNote] = useState(null);

  // What the search found, in all racks, as one value an effect can compare:
  // null while not searching (the whole cellar).
  const found = useMemo(() => {
    if (!searchActive) return null;
    const ids = [];
    for (const rack of racks) {
      for (const slot of rack.slots || []) {
        if (slot.bottle && bottleMatchesSearch(slot.bottle, rackSearch)) ids.push(String(slot.bottle._id || slot.bottle));
      }
    }
    return JSON.stringify(ids);
  }, [racks, searchActive, rackSearch]);

  const sent = useRef(0); // the latest request wins
  const lit = useRef(false); // a rack view of ours may be on the lights
  const ends = useRef(null);

  useEffect(() => {
    if (!on || !available) return undefined;
    const mine = ++sent.current;
    const timer = setTimeout(async () => {
      const ids = found === null ? null : JSON.parse(found);
      const body = { scene: 'lens', lens };
      if (ids) body.bottles = ids.slice(0, MAX_SCENE_BOTTLES);
      lit.current = true;
      try {
        const res = await setLightScene(apiFetch, cellarId, body);
        const data = await res.json().catch(() => null);
        if (mine !== sent.current) return;
        if (!res.ok) { setNote({ kind: 'error', text: messageForResponse(res, data, undefined, t) }); return; }
        const lines = [];
        if (ids && ids.length > MAX_SCENE_BOTTLES) {
          lines.push(t('cellarLights.firstFound', 'Only the first {{max}} found bottles are lit.', { max: MAX_SCENE_BOTTLES }));
        }
        const left = notShownLine(data?.notShown, t);
        if (left) lines.push(left);
        setNote(lines.length ? { kind: 'info', text: lines.join(' ') } : null);
        // The server ends the rack view after its time; so does the switch.
        clearTimeout(ends.current);
        ends.current = setTimeout(() => {
          lit.current = false;
          setOn(false);
        }, (data?.secondsLeft || 300) * 1000);
      } catch (err) {
        if (mine === sent.current) setNote({ kind: 'error', text: friendlyError(err, t) });
      }
    }, LIGHTS_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [on, available, lens, found, cellarId, apiFetch, t]);

  // Off, another cellar or leaving the page: the rack view ends on the
  // lights, and an answer still on its way is dropped.
  useEffect(() => {
    if (!on) return undefined;
    const end = () => {
      sent.current += 1;
      clearTimeout(ends.current);
      if (!lit.current) return;
      lit.current = false;
      setLightScene(apiFetch, cellarId, { scene: 'off', layer: 'base' }, { keepalive: true })
        .catch(() => { /* the lights end by themselves within five minutes */ });
    };
    // A closed tab or a reload never unmounts the page: end it on the way out.
    // Chromium may drop that last request on a page the service worker
    // controls; then the rack view ends with its five minutes.
    window.addEventListener('pagehide', end);
    return () => {
      window.removeEventListener('pagehide', end);
      end();
      setNote(null);
    };
  }, [on, cellarId, apiFetch]);

  return { available, on, setOn, note };
}
