import { readStored, writeStored } from './safeStorage';

// How the Add bottle page starts: 'camera' (the label photo) or 'search'
// (typing the name). Remembered per device on purpose: the same person scans
// on the phone and types at the desk.
const ADD_MODE_KEY = 'cellarion.addBottleMode';

/** A computer: its first pointer is a mouse or trackpad, so there is a keyboard and rarely a camera to hold a bottle to. */
function hasMouse() {
  try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches; } catch { return false; }
}

/** The way to start: what the link asked for, else what this device did last, else typing on a computer and the camera on a phone. */
export function startAddMode(asked) {
  const known = [asked, readStored(ADD_MODE_KEY)].find((mode) => mode === 'camera' || mode === 'search');
  return known || (hasMouse() ? 'search' : 'camera');
}

export function rememberAddMode(mode) {
  writeStored(ADD_MODE_KEY, mode);
}
