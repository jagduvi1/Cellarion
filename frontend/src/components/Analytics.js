import { Helmet } from 'react-helmet-async';

// Self-hosted Umami tracker. Mounted at app root (App.js) so the script loads once
// per session and Umami's built-in History API listener handles SPA route changes.
//
// Configured via build-time env vars:
//   VITE_UMAMI_URL          e.g. https://analytics.cellarion.app
//   VITE_UMAMI_WEBSITE_ID   uuid from the Umami dashboard
//
// If either is missing the script isn't injected — analytics is fully opt-in.
//
// Hostname guard: the vars are baked into the GHCR image, so without this check
// self-hosters running that image on their own domain would send their traffic to
// cellarion.app's Umami. We derive the expected hostname from the URL var and
// compare at runtime — if they don't match, no script is injected.
//
// Route exclusions: admin, superadmin, and settings paths are excluded. They contain
// no useful SEO/marketing data and recording them pollutes the dashboard with noise.
// Note: Umami fires before React's ProtectedRoute can redirect, so a non-admin who
// visits /admin/* would otherwise be recorded even though they never see the content.
//
// Query strings and fragments are never reported (data-exclude-search /
// data-exclude-hash): password-reset and e-mail-verification links carry a
// one-time token in the query, and the two OAuth consent pages, an AI
// assistant's and an add-on's, carry the request. Those routes are also
// excluded outright below, so the tracker is not even loaded on them.
//
// The list below only says whether the tracker is loaded at all, by the page a
// visit starts on. Once loaded it follows every page after it, so it also asks,
// before each report, whether that one may go (data-before-send → beforeReport).
// It may not for:
//  - tastings, whole: a join link carries its code in the path, which no
//    attribute strips, and the code lets anyone in as a guest; a guest has no
//    account and is told that only a name is stored;
//  - the approve screen of an add-on: a visit does not always start on it. A
//    sign-in with Google comes back on /login/callback, which loads the
//    tracker, and goes on to it.

const EXCLUDED_PREFIXES = [
  '/admin',
  '/superadmin',
  '/settings',
  '/cellars',
  '/users',
  '/reset-password',
  '/verify-email',
  '/delete-account',
  '/connect-ai/authorize',
  '/add-ons/connect',
  '/tastings',
];

// The page an address opens, as the router reads it: the case of a letter and
// how it is escaped make no difference to it.
const pageOf = (address) => decodeURIComponent(new URL(address, window.location.origin).pathname).toLowerCase();
const isUnreported = (address) => {
  try { return /^\/(tastings|add-ons\/connect)(\/|$)/.test(pageOf(address)); } catch { return true; }
};

/**
 * What the tracker asks before it reports anything: a page view or an event of
 * a tasting page or of an add-on's approve screen is not sent (null), and the
 * page after one does not say where the visitor came from.
 */
export function beforeReport(type, payload) {
  if (!payload || isUnreported(payload.url || window.location.pathname)) return null;
  return payload.referrer && isUnreported(payload.referrer) ? { ...payload, referrer: '' } : payload;
}
// The tracker finds it by its name on the window.
const ASKS = 'cellarionBeforeSend';

export default function Analytics() {
  const url = import.meta.env.VITE_UMAMI_URL;
  const websiteId = import.meta.env.VITE_UMAMI_WEBSITE_ID;

  if (!url || !websiteId) return null;

  // Hostname guard — compare the base domain (eTLD+1) of the Umami URL against
  // the current page domain. This ensures the tracker only fires when the site
  // is running on the same root domain as the analytics instance.
  //
  // Example: VITE_UMAMI_URL = "https://analytics.cellarion.app"
  //   → baseDomain = "cellarion.app"
  //   → only fires when window.location.hostname ends with "cellarion.app"
  //   → self-hosters on "their-domain.com" are excluded automatically
  try {
    const getBase = (hostname) => {
      const parts = hostname.replace(/^www\./, '').split('.');
      return parts.length >= 2 ? parts.slice(-2).join('.') : hostname;
    };
    const expectedBase = getBase(new URL(url).hostname);
    const currentBase = getBase(window.location.hostname);
    if (currentBase !== expectedBase) return null;
  } catch {
    return null;
  }

  try {
    const path = pageOf(window.location.href);
    if (EXCLUDED_PREFIXES.some(prefix => path.startsWith(prefix))) return null;
  } catch {
    return null;
  }

  window[ASKS] = beforeReport;
  return (
    <Helmet>
      <script
        async
        defer
        src={`${url.replace(/\/$/, '')}/script.js`}
        data-website-id={websiteId}
        data-exclude-search="true"
        data-exclude-hash="true"
        data-before-send={ASKS}
      />
    </Helmet>
  );
}
