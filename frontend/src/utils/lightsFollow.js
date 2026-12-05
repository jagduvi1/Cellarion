import { useSyncExternalStore } from 'react';
import { readStored, writeStored } from './safeStorage';

/**
 * "Show on lights" (cellar lights, early access): whether the cellar's lights
 * follow what this device's screens show. One switch for the Racks page
 * (components/racks/useLightsLens: the colours, the rack search and a tapped
 * bottle) and the cellar's bottle list (components/cellar/useListLights: a
 * search or filter and the ticked bottles), remembered on this device. With
 * site storage blocked it holds until the page is reloaded.
 */

const KEY = 'cellarion.lightsFollow';
const listeners = new Set();
// The value set in this page, so a switch still works when storage would not
// keep it. A change in another tab (the storage event) wins over it.
let chosen = null;

export function lightsFollowOn() {
  return chosen ?? (readStored(KEY) === '1');
}

export function setLightsFollow(on) {
  chosen = !!on;
  writeStored(KEY, chosen ? '1' : '0');
  listeners.forEach((listener) => listener());
}

function subscribe(listener) {
  listeners.add(listener);
  const fromOtherTab = (e) => {
    if (e.key !== KEY) return;
    chosen = null;
    listener();
  };
  window.addEventListener('storage', fromOtherTab);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', fromOtherTab);
  };
}

/** [on, setOn] for the switch, the same in every component and page. */
export function useLightsFollow() {
  return [useSyncExternalStore(subscribe, lightsFollowOn), setLightsFollow];
}
