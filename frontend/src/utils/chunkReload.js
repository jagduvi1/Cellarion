// What a code file that cannot be fetched means for the page. In a production
// build Vite raises 'vite:preloadError' for a failed import() and lets the
// error through unless a listener cancels the event.

const RELOADED_AT = 'cellarion-chunk-reload';

// Imports on their way whose code the page can do without.
let optional = 0;

/**
 * The listener of 'vite:preloadError' (index.js). A page's code file that no
 * longer exists: this tab is on a build that a deploy has replaced (and,
 * offline, the stored app is now the new build). Reload once onto the current
 * build instead of showing a broken page. The sessionStorage stamp keeps a
 * genuinely missing file from reloading forever.
 */
export function reloadForMissingChunk(event) {
  // The event does not say whose file it was. Should a page's own fail in this
  // same moment, utils/lazyWithReload still reloads for it.
  if (optional > 0) return;
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT) || 0);
    if (Date.now() - last < 30000) return;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  } catch { /* storage blocked: reload anyway, once per page */ }
  event.preventDefault();
  window.location.reload();
}

/**
 * import() for an extra nobody has asked for yet: `load` is the import. When
 * its code cannot be fetched the page stays as it is, where a reload would
 * take away what the person is reading. → the module, or null without it
 */
export async function importOptional(load) {
  optional += 1;
  try {
    return await load();
  } catch {
    return null;
  } finally {
    optional -= 1;
  }
}
