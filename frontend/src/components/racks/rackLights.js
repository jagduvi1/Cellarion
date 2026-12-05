import { useEffect, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useFeature } from '../../utils/featureFlags';
import { listLightControllers, getCellarLights } from '../../api/lights';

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

/**
 * What a cellar's lights can do now, for "Show in cellar" on the bottle page
 * and "Show on lights" on the Racks page and the bottle list (GET
 * /api/cellars/:id/lights): the controllers placed in it, the racks with a light map and whether each may
 * light, and what is lit. Early access (flag cellarLights): without it, or
 * without a cellar, nothing is fetched and the answer is null; so is an
 * answer that cannot be read, which leaves the buttons out.
 */
export function useCellarLights(cellarId) {
  const lightsOn = useFeature('cellarLights');
  const { apiFetch } = useAuth();
  const [info, setInfo] = useState(null);

  useEffect(() => {
    if (!lightsOn || !cellarId) {
      setInfo(null);
      return undefined;
    }
    // The latest cellar wins: an answer for one left behind is dropped.
    let current = true;
    (async () => {
      try {
        const res = await getCellarLights(apiFetch, cellarId);
        const data = res.ok ? await res.json() : null;
        if (current) setInfo(data && Array.isArray(data.racks) ? data : null);
      } catch {
        if (current) setInfo(null);
      }
    })();
    return () => { current = false; };
  }, [lightsOn, cellarId, apiFetch]);

  return info;
}

const lightsNow = (r) => r.state === 'usable' && r.connected;

/** True when this rack has a usable light map and its controller is connected. */
export function rackLightsReady(info, rackId) {
  return !!info && !!rackId && info.racks.some((r) => String(r.id) === String(rackId) && lightsNow(r));
}

/** True when some rack of the cellar can light now. */
export function cellarLightsReady(info) {
  return !!info && info.racks.some(lightsNow);
}

// Why a bottle a scene named is not lit (backend services/lightSceneOps
// REASON), as a sentence about one bottle and as a short label for a count.
const WHY = {
  not_in_rack: ['This bottle is not in a rack.', 'not in a rack'],
  rack_without_lights: ['Its rack has no lights set up.', 'in racks without lights'],
  map_stale: ['Its rack changed since its lights were set up. Set them up again on the Racks page.', 'in racks that changed since their lights were set up'],
  place_without_light: ['Its place has no LED in the light map of its rack.', 'in places without an LED'],
  controller_away: ['The light controller of its rack is not connected right now.', 'light controller not connected'],
  not_in_cellar: ['This bottle is no longer in the cellar.', 'no longer in the cellar'],
  frame_full: ['Too many bottles to light at once.', 'too many to light at once'],
};
const UNKNOWN_WHY = ['It could not be shown on the lights.', 'could not be shown'];

/** Why one bottle is not lit, as a sentence. */
export function lightReasonSentence(reason, t) {
  const [sentence] = WHY[reason] || UNKNOWN_WHY;
  return t(`cellarLights.why.${WHY[reason] ? reason : 'other'}`, sentence);
}

/**
 * What was left out of a scene, in one line: "Not shown: in racks without
 * lights (2), not in a rack (1)", or null when nothing was.
 */
export function notShownLine(notShown, t) {
  const parts = Object.entries(notShown || {})
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => {
      const [, label] = WHY[reason] || UNKNOWN_WHY;
      return `${t(`cellarLights.whyShort.${WHY[reason] ? reason : 'other'}`, label)} (${count})`;
    });
  return parts.length ? t('cellarLights.notShown', 'Not shown: {{list}}', { list: parts.join(', ') }) : null;
}
