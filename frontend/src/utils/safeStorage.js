// Web storage that never throws. A browser that blocks site data throws a
// SecurityError from the localStorage / sessionStorage getters themselves, and
// some private modes throw on reads and writes. For the app that only means a
// choice is not remembered — never a screen that fails. `area` is 'local' (the
// default) or 'session'.

const storageArea = (area) => (area === 'session' ? window.sessionStorage : window.localStorage);

/** The stored string, or null when there is none or storage is blocked. */
export function readStored(key, area = 'local') {
  try { return storageArea(area).getItem(key); } catch { return null; }
}

/** Stores the value; with storage blocked it is simply not remembered. */
export function writeStored(key, value, area = 'local') {
  try { storageArea(area).setItem(key, value); } catch { /* not remembered */ }
}

/** The names of everything stored that start with `prefix`; none with storage blocked. */
export function storedKeys(prefix, area = 'local') {
  try {
    const store = storageArea(area);
    return Array.from({ length: store.length }, (_, i) => store.key(i)).filter((key) => key !== null && key.startsWith(prefix));
  } catch { return []; }
}

/**
 * Whether the browser keeps nothing for this site. Browsers have one setting
 * for cookies and storage, so the refresh cookie is refused too and no session
 * outlives the page. Read from the storage getter: it writes nothing, and
 * navigator.cookieEnabled can say true all the same.
 */
export function siteDataBlocked() {
  try {
    void window.localStorage;
    return false;
  } catch (err) {
    return err?.name === 'SecurityError';
  }
}

export function removeStored(key, area = 'local') {
  try { storageArea(area).removeItem(key); } catch { /* nothing stored to remove */ }
}
