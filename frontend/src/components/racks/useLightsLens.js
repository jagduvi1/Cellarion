import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { setLightScene } from '../../api/lights';
import { LENSES, bottleMatchesSearch } from '../../utils/rackLens';
import { useLightsFollow } from '../../utils/lightsFollow';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { useCellarLights, cellarLightsReady, rackLightsReady, notShownLine, lightReasonSentence } from './rackLights';

// A pause in typing before the lights follow the search.
export const LIGHTS_DEBOUNCE_MS = 400;
// The most bottles one scene may name (backend services/lightSceneOps).
export const MAX_SCENE_BOTTLES = 500;

/**
 * "Show on lights" on the Racks page (cellar lights). The
 * switch is the device's (utils/lightsFollow, shared with the bottle list).
 * While it is on, the cellar's lights show the rack view's "Color by" (POST
 * /api/cellars/:id/lights/scene, `lens`, the base layer), for every placed
 * bottle of the cellar, or, while the rack search is active, only the bottles
 * it found in all racks. With no "Color by" picked (LENS_NONE) the rack view
 * is left off the lights: only what a search found shows, in its wine-type
 * colors. A zone of a rack picked from its chips takes the
 * rack view's place (`zonesFor`: `zone`, the places of that zone in its
 * colour, until it is picked again or the view or the search changes); and a
 * bottle tapped in a rack pulses (`tap`: `locate`, the highlight layer). A
 * change of view, search or zone is sent after a short
 * pause; the answer of a request a newer one replaced is dropped. The server
 * ends the rack view five minutes after the last change and a tapped bottle
 * after three; the switch stays on, and the next change lights again.
 * Turning it off ends both; leaving the page ends the rack view only, so a
 * tapped bottle still shows the way to the rack.
 *
 * Offered only when a rack of the cellar has its lights set up and its
 * controller connected. Returns { available, on, setOn, note, tap, zonesFor }
 * — `note` says what was left out, or why it failed, in one line; zonesFor
 * (rackId) is { active, toggle(name) } for a rack whose lights can show its
 * zones now, else null.
 */
export function useLightsLens({ cellarId, racks, lens, rackSearch, searchActive }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const info = useCellarLights(cellarId);
  const available = cellarLightsReady(info);
  const [on, setFollow] = useLightsFollow();
  const [note, setNote] = useState(null);
  const [zone, setZone] = useState(null); // { rackId, name } shown instead of the rack view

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
  const tapped = useRef(0); // the latest tap wins
  const tapLit = useRef(false); // a tapped bottle of ours may be lit

  // A new "Color by" or search ends a zone: the lights show the view again.
  useEffect(() => { setZone(null); }, [lens, found]);

  useEffect(() => {
    if (!on || !available) return undefined;
    const mine = ++sent.current;
    const timer = setTimeout(async () => {
      const ids = !zone && found !== null ? JSON.parse(found) : null;
      const colorBy = LENSES.includes(lens) ? lens : null;
      if (!zone && !ids && !colorBy) {
        // No "Color by" and no search: the rack view is not on the lights.
        clearTimeout(ends.current);
        setNote(null);
        if (!lit.current) return;
        lit.current = false;
        try {
          const res = await setLightScene(apiFetch, cellarId, { scene: 'off', layer: 'base' });
          if (mine === sent.current && !res.ok) {
            setNote({ kind: 'error', text: messageForResponse(res, await res.json().catch(() => null), undefined, t) });
          }
        } catch (err) {
          if (mine === sent.current) setNote({ kind: 'error', text: friendlyError(err, t) });
        }
        return;
      }
      // Found bottles with no "Color by" show in their wine-type colors, as
      // the rack on screen draws them.
      let body = { scene: 'lens', lens: colorBy || 'type' };
      if (zone) body = { scene: 'zone', rack: zone.rackId, zone: zone.name };
      else if (ids) body.bottles = ids.slice(0, MAX_SCENE_BOTTLES);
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
        // The server ends the rack view after its time: nothing left to end.
        clearTimeout(ends.current);
        ends.current = setTimeout(() => { lit.current = false; }, (data?.secondsLeft || 300) * 1000);
      } catch (err) {
        if (mine === sent.current) setNote({ kind: 'error', text: friendlyError(err, t) });
      }
    }, LIGHTS_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [on, available, lens, found, zone, cellarId, apiFetch, t]);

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

  // Places, not bottles (`place`, the highlight layer, shared with a tapped
  // bottle: the newest wins). `moves` are { to: { rack, position }, from?:
  // { rack, position } }, at most six: the place a bottle goes to pulses, the
  // place it leaves is steady, in one hue for each move. A move to a place with
  // no bottle yet (an empty slot just tapped, a bottle just placed) pulses
  // white. Nothing is sent when no rack involved can light; returns whether
  // a request was sent, so the screen can offer to end the light.
  const places = useCallback((moves) => {
    const racksNamed = moves.flatMap((m) => [m.from, m.to]).filter(Boolean).map((s) => s.rack);
    if (!on || !racksNamed.some((rackId) => rackLightsReady(info, rackId))) return false;
    const mine = ++tapped.current;
    tapLit.current = true;
    (async () => {
      try {
        const res = await setLightScene(apiFetch, cellarId, { scene: 'place', moves });
        const data = await res.json().catch(() => null);
        if (mine !== tapped.current) return;
        if (!res.ok) setNote({ kind: 'error', text: messageForResponse(res, data, undefined, t) });
        else if (data?.superseded) setNote({ kind: 'info', text: t('cellarLights.superseded', 'Someone else lit the cellar at the same moment. Try again.') });
        else if (!(data?.lit > 0)) {
          const left = notShownLine(data?.notShown, t);
          if (left) setNote({ kind: 'info', text: left });
        }
      } catch (err) {
        if (mine === tapped.current) setNote({ kind: 'error', text: friendlyError(err, t) });
      }
    })();
    return true;
  }, [on, info, cellarId, apiFetch, t]);

  // End what a tap, a place or a move lit (the highlight layer): the person
  // is done with it. Nothing is sent when nothing of ours is lit.
  const clear = useCallback(() => {
    if (!tapLit.current) return;
    tapped.current += 1;
    tapLit.current = false;
    setLightScene(apiFetch, cellarId, { scene: 'off', layer: 'highlight' })
      .catch(() => { /* it ends by itself within three minutes */ });
  }, [apiFetch, cellarId]);

  // A bottle tapped in a rack whose lights can show it pulses there; the
  // next tap moves the light. A free slot tapped (`position`, given for a
  // slot that can hold a bottle) pulses as the place to put one: the
  // screen's slot is the physical one.
  const tap = useCallback(async (rackId, slot, position) => {
    const bottle = slot?.bottle;
    if (!bottle && position) { places([{ to: { rack: rackId, position } }]); return; }
    if (!on || !bottle || !rackLightsReady(info, rackId)) return;
    const mine = ++tapped.current;
    tapLit.current = true;
    try {
      const res = await setLightScene(apiFetch, cellarId, { scene: 'locate', bottles: [String(bottle._id || bottle)] });
      const data = await res.json().catch(() => null);
      if (mine !== tapped.current) return;
      if (!res.ok) setNote({ kind: 'error', text: messageForResponse(res, data, undefined, t) });
      else if (data?.superseded) setNote({ kind: 'info', text: t('cellarLights.superseded', 'Someone else lit the cellar at the same moment. Try again.') });
      else if (!(data?.lit > 0)) setNote({ kind: 'info', text: lightReasonSentence(data?.notShownBottles?.[0]?.reason, t) });
    } catch (err) {
      if (mine === tapped.current) setNote({ kind: 'error', text: friendlyError(err, t) });
    }
  }, [on, info, cellarId, apiFetch, t, places]);

  // Turned off here: a tapped bottle goes dark too (the rack view or zone
  // ends in the effect above), and no zone is picked.
  const setOn = useCallback((next) => {
    if (!next) setZone(null);
    if (!next && tapLit.current) {
      tapped.current += 1;
      tapLit.current = false;
      setLightScene(apiFetch, cellarId, { scene: 'off', layer: 'highlight' })
        .catch(() => { /* it ends by itself within three minutes */ });
    }
    setFollow(next);
  }, [apiFetch, cellarId, setFollow]);

  // A rack's zone chips, while its lights can show them: the zone picked
  // lights instead of the rack view; picking it again brings the view back.
  const zonesFor = useCallback((rackId) => {
    if (!on || !rackLightsReady(info, rackId)) return null;
    const key = String(rackId);
    return {
      active: zone && zone.rackId === key ? zone.name : null,
      toggle: (name) => setZone((z) => (z && z.rackId === key && z.name === name ? null : { rackId: key, name })),
    };
  }, [on, info, zone]);

  return { available, on, setOn, note, tap, places, clear, zonesFor };
}
