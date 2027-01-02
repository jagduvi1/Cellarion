import { isIOS, isSafariTab } from './iosFocusZoom';
import { isRunningInstalled } from './offlineMode';

// Chrome, Firefox and Edge on iOS name themselves here and leave out the
// "Version/" that Safari sends. Viewers inside other apps send neither, which
// is what keeps them out: their share sheet has no "Add to Home Screen".
const OTHER_IOS_BROWSER = /CriOS|FxiOS|EdgiOS/;

// DuckDuckGo signs as Safari plus this token, but its menus are its own: on a
// Mac only Safari itself has "Add to Dock".
const SIGNS_AS_SAFARI = /Ddg\//;

const FIRST_SAFARI_WITH_DOCK = 17;

/**
 * Which steps put Cellarion on this device, for the browsers that never fire
 * `beforeinstallprompt`: 'homeScreen' (iPhone and iPad), 'dock' (Safari on a
 * Mac), or null when there is nothing to show (already installed, a browser
 * that offers the install itself, a viewer inside another app).
 */
export function homeScreenGuide() {
  if (isRunningInstalled()) return null;
  const ua = navigator.userAgent || '';
  if (SIGNS_AS_SAFARI.test(ua)) return null;
  if (isIOS()) return isSafariTab() || OTHER_IOS_BROWSER.test(ua) ? 'homeScreen' : null;
  const version = /Macintosh/.test(ua) && isSafariTab() ? Number(/Version\/(\d+)/.exec(ua)?.[1]) : 0;
  return version >= FIRST_SAFARI_WITH_DOCK ? 'dock' : null;
}
