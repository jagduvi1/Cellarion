import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { setLightScene } from '../../api/lights';
import { useLightsFollow } from '../../utils/lightsFollow';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { useCellarLights, cellarLightsReady, notShownLine } from '../racks/rackLights';
import { LIGHTS_DEBOUNCE_MS, MAX_SCENE_BOTTLES } from '../racks/useLightsLens';

/**
 * "Show on lights" on a cellar's bottle list (early access, flag
 * cellarLights). The switch is the device's (utils/lightsFollow, shared with
 * the Racks page). While it is on, the bottles the list shows pulse on the
 * cellar's lights (POST /api/cellars/:id/lights/scene, `locate`, the
 * highlight layer, three minutes): the ticked ones while bottles are ticked,
 * else what a search or filter found (`found`: the bottles the list has
 * loaded; more come as it loads more). With neither, nothing is lit, and a
 * search cleared ends what it lit. A change is sent after a short pause; the
 * answer of a request a newer one replaced is dropped. Leaving the page keeps
 * them lit for their three minutes, so the list can be taken to the cellar.
 *
 * `cellarId` null (the all-cellars view) offers nothing. `found` and `picked`
 * are arrays of bottle ids, or null. Returns { available, on, setOn, note }
 * like useLightsLens, for LightsLensSwitch and LightsLensNote.
 */
export function useListLights({ cellarId, found, picked }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const info = useCellarLights(cellarId);
  const available = cellarLightsReady(info);
  const [on, setFollow] = useLightsFollow();
  const [note, setNote] = useState(null);

  // The bottles to light as one value an effect can compare: null for none.
  const wanted = useMemo(() => {
    const ids = picked && picked.length ? picked : found;
    return ids && ids.length ? JSON.stringify(ids.map(String)) : null;
  }, [found, picked]);

  const sent = useRef(0); // the latest request wins
  const lit = useRef(false); // bottles of ours may be lit

  const endLit = useCallback(() => {
    sent.current += 1;
    if (!lit.current) return;
    lit.current = false;
    setLightScene(apiFetch, cellarId, { scene: 'off', layer: 'highlight' })
      .catch(() => { /* they end by themselves within three minutes */ });
  }, [apiFetch, cellarId]);

  useEffect(() => {
    if (!on || !available) return undefined;
    const timer = setTimeout(async () => {
      if (wanted === null) {
        endLit();
        setNote(null);
        return;
      }
      const mine = ++sent.current;
      const ids = JSON.parse(wanted);
      lit.current = true;
      try {
        const res = await setLightScene(apiFetch, cellarId, { scene: 'locate', bottles: ids.slice(0, MAX_SCENE_BOTTLES) });
        const data = await res.json().catch(() => null);
        if (mine !== sent.current) return;
        if (!res.ok) { setNote({ kind: 'error', text: messageForResponse(res, data, undefined, t) }); return; }
        const lines = [];
        if (data?.superseded) lines.push(t('cellarLights.superseded', 'Someone else lit the cellar at the same moment. Try again.'));
        if (ids.length > MAX_SCENE_BOTTLES) {
          lines.push(t('cellarLights.firstFound', 'Only the first {{max}} found bottles are lit.', { max: MAX_SCENE_BOTTLES }));
        }
        const left = notShownLine(data?.notShown, t);
        if (left) lines.push(left);
        setNote(lines.length ? { kind: 'info', text: lines.join(' ') } : null);
      } catch (err) {
        if (mine === sent.current) setNote({ kind: 'error', text: friendlyError(err, t) });
      }
    }, LIGHTS_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [on, available, wanted, cellarId, apiFetch, endLit, t]);

  // Another cellar: an answer still on its way for the last one is dropped
  // (what it lit stays its three minutes, like leaving the page).
  useEffect(() => () => {
    sent.current += 1;
    lit.current = false;
    setNote(null);
  }, [cellarId]);

  // Turned off here: what this list lit goes dark.
  const setOn = useCallback((next) => {
    if (!next) {
      endLit();
      setNote(null);
    }
    setFollow(next);
  }, [endLit, setFollow]);

  return { available, on, setOn, note };
}
