import React, { createContext, useState, useContext, useEffect, useRef, useCallback } from 'react';
import { findLanguage } from '../config/locales';
import { createApiFetch } from '../utils/apiFetch';
import { clearApiCaches } from '../serviceWorkerRegistration';
import {
  saveOfflineUser, loadOfflineUser, clearOfflineUser, markPendingLogout, hasPendingLogout,
  adoptOfflineChoice, OFFLINE_MODE_EVENT,
} from '../utils/offlineMode';
import { offlineAnswer, markLive, clearOfflineData } from '../utils/offlineSnapshot';
import { writeKeyFor, queueWrite, sweepAbandonedQueue } from '../utils/offlineQueue';

// A write succeeded somewhere in the app: OfflineSync refreshes the device's
// copy shortly after, when the write could have changed it; `detail.url` says
// which one it was (components/OfflineSync.js).
export const API_MUTATION_EVENT = 'cellarion-api-mutation';
const notifyApiMutation = (url) => {
  try { window.dispatchEvent(new CustomEvent(API_MUTATION_EVENT, { detail: { url: String(url || '') } })); } catch { /* noop */ }
};
import i18n, { chooseLanguage, hasLanguagePreview } from '../i18n';
import { getSignupSource } from '../utils/signupSource';
import { markSessionExpired, clearSessionExpired } from '../utils/sessionExpired';
import { removeStored } from '../utils/safeStorage';
import { announceSignOut, onSignOut } from '../utils/signedOut';
import { forgetAccountsUnsent, sweepUnsent } from '../utils/tastingStore';
import { track } from '../utils/track';
import { guessCurrency, guessTemperatureUnit } from '../utils/localeDefaults';
import { saveLocaleDefaults } from '../api/auth';
import { httpError, friendlyError } from '../utils/friendlyError';

const AuthContext = createContext();

// Refresh-in-flight marker (see doRefresh). Only a marker younger than
// REFRESH_MARK_TTL_MS counts; waiting is capped so a stale marker (a refresh
// that died with its page) costs at most REFRESH_WAIT_MAX_MS once.
const REFRESH_MARK = 'cellarion-refresh-inflight';
const REFRESH_MARK_TTL_MS = 5000;
export const REFRESH_WAIT_MAX_MS = 2500;

function markRefreshInFlight(on) {
  try {
    if (on) localStorage.setItem(REFRESH_MARK, String(Date.now()));
    else localStorage.removeItem(REFRESH_MARK);
  } catch { /* storage blocked — no guard, as before */ }
}

// Offline mode: how long a start waits for a refresh / profile on a
// weak signal before opening offline from the kept profile.
const START_WAIT_MS = 5000;
const TIMED_OUT = Symbol('timed-out');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What a refresh answer says about the session. Only the server saying no
 * (401, or another 4xx that no retry can change) ends it. A 429 or a 5xx says
 * the server can't answer right now — a deploy restarting it (502/503 for a
 * few seconds), a hiccup, a rate limit — and must not sign people out like a
 * rejection.
 * @returns {'ok' | 'rejected' | 'unavailable'}
 */
export function refreshOutcome(status) {
  if (status >= 200 && status < 300) return 'ok';
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'unavailable';
  return 'rejected';
}

// A start whose refresh the server couldn't answer, with no device copy to
// open offline instead, tries again for a few seconds before showing the
// login page: a deploy is over by then.
export const START_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];
const transientStatus = (status) => refreshOutcome(status) === 'unavailable';

/**
 * End this device's session on the server. The refresh cookie identifies it
 * (the bearer is optional), so this also works from an offline session. True
 * when the server answered; false with no network (then retried at next start).
 */
async function sendLogout(token) {
  try {
    const res = await Promise.race([
      fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: token ? { 'Authorization': `Bearer ${token}` } : {},
      }),
      wait(8000).then(() => { throw new Error('timeout'); }),
    ]);
    return !!res && res.status < 500;
  } catch {
    return false;
  }
}

async function waitForUnloadedRefresh() {
  let started = NaN;
  try { started = Number(localStorage.getItem(REFRESH_MARK)); } catch { /* noop */ }
  const age = Date.now() - started;
  if (!Number.isFinite(age) || age < 0 || age >= REFRESH_MARK_TTL_MS) return;
  await new Promise((resolve) => setTimeout(resolve, Math.min(REFRESH_WAIT_MAX_MS, REFRESH_MARK_TTL_MS - age)));
}

// The sentence a failed sign-in, registration or email check shows: a coded
// server error in the person's language, a rate limit or a server outage in
// words they can act on, or else the server's own reason.
const authFailureMessage = (error) => friendlyError(error, i18n.t.bind(i18n));

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  // True while running on the profile kept for an offline start (offline mode,
  // utils/offlineMode.js): `user` is set but there is no token yet.
  const [offlineSession, setOfflineSession] = useState(false);
  // Whether the server says this device's session is a "remember me" one
  // (login / refresh responses). Only such a session may start offline.
  const sessionPersistentRef = useRef(false);
  // Bumped on logout: work still running for the old session (the offline
  // queue sending) checks it and stops, so it can't continue as someone else.
  const sessionGenRef = useRef(0);

  // Keep a ref to the latest token so apiFetch always reads the current value
  // without needing to be recreated on every token change
  const tokenRef = useRef(token);
  // The signed-in user's id for apiFetch's offline answers (the snapshot is
  // stored per account); kept in a ref so apiFetch stays a stable reference.
  const userIdRef = useRef(null);
  userIdRef.current = user ? String(user.id || user._id || '') || null : null;
  useEffect(() => { tokenRef.current = token; }, [token]);

  // ------------------------------------------------------------------
  // Token helpers — in-memory only (no localStorage/sessionStorage)
  // ------------------------------------------------------------------

  const storeToken = (newToken) => {
    setToken(newToken);
    tokenRef.current = newToken;
  };

  const clearToken = () => {
    // Tokens live in memory only: remove any still left in web storage
    removeStored('token');
    removeStored('token', 'session');
    removeStored('sessionOnly', 'session');
    setToken(null);
    tokenRef.current = null;
  };

  // ------------------------------------------------------------------
  // Shared session helper — stores token, sets user, applies language
  // ------------------------------------------------------------------

  const applySession = (token, userData) => {
    // Offline mode is one account's choice: another account signing in on this
    // device drops it and is asked itself — before anything of theirs could be
    // stored (the save effect below runs after this render).
    adoptOfflineChoice(userData?.id || userData?._id);
    // A logout made with no network is finished at the next start
    // (restoreSession) — but a sign-in in between makes it moot: the old
    // cookie is gone, and the next start would post that logout with THIS
    // account's cookie, ending the new session.
    markPendingLogout(false);
    // A session again: the login page's "Your session ended" has done its job.
    clearSessionExpired();
    storeToken(token);
    setUser(userData);
    setOfflineSession(false); // a session applied from the server is a live one
    // An explicit account preference is honoured even for an incomplete
    // ("beta") language — the beta rule only governs automatic detection, never
    // a choice the user made. A code whose locale no longer exists (translation
    // withdrawn, or set from another install) is ignored rather than applied,
    // so the session falls back to English instead of a stale half-language.
    //
    // A `?lng=` preview outranks the stored preference: it is a choice made
    // just now, against one made months ago. Without this guard the detector
    // picks the preview at boot and this line reverts it a beat later, so the
    // page flashes the language and settles back — and since every screen worth
    // previewing (racks, bottle lists, a cellar) sits behind this login, the
    // preview TRANSLATING.md promises "on any page" would work only while
    // signed out, which is precisely backwards for a translator.
    // The account's display theme (preferences.theme) is applied at sign-in the
    // same way as the language, so one choice follows the member across devices.
    // Unset means per-device: the local choice stays. ThemeProvider persists the
    // local copy, so the next open paints the right theme straight away. This runs
    // before the language early returns: a preview or a pending locale default
    // must not skip the theme.
    const accountTheme = userData?.preferences?.theme;
    if (accountTheme) {
      window.dispatchEvent(new CustomEvent('cellarion:theme-sync', { detail: accountTheme }));
    }
    if (hasLanguagePreview()) return;
    // A brand-new account's stored language is only the server default ('en'),
    // not a choice: keep the language the visitor signed up in. The effect
    // below saves it as their preference on this first sign-in.
    if (userData?.localeDefaultsPending) return;
    const preferred = userData?.preferences?.language;
    if (preferred && findLanguage(preferred)) {
      chooseLanguage(preferred);
    }
  };

  // ------------------------------------------------------------------
  // Refresh: called automatically by apiFetch on 401
  // ------------------------------------------------------------------

  // Single-flight: the backend ROTATES the refresh token on every /refresh,
  // so two concurrent calls race — the first rotation invalidates the cookie
  // and the loser gets a 401, which apiFetch treats as "session dead" and
  // logs the user out. Parallel 401s (any page firing several requests after
  // the access token expires) must therefore share one in-flight refresh.
  const refreshInFlightRef = useRef(null);

  // The ref only guards THIS tab, but the refresh cookie is browser-wide and
  // the backend rotates ONE hash per browser session — two tabs refreshing at
  // once (typical after browser session-restore reopens several Cellarion
  // tabs) race the rotation and the loser is spuriously logged out. The Web
  // Locks API serializes across tabs of the same origin: the waiter re-runs
  // with the cookie its predecessor just rotated in, which is valid.
  // (Sessions are per DEVICE server-side, so signing in on another device
  // does not invalidate this browser's cookie; the race above is the only
  // way two refreshes can collide.)
  // How the last refresh ended: 'ok', 'rejected' (the server said no — the
  // session is dead), 'network' (no answer at all — the device is offline) or
  // 'unavailable' (the server answered but couldn't serve: a deploy, a 5xx,
  // a rate limit — see refreshOutcome). Only 'rejected' may end the session;
  // see onRefreshFailed below.
  const refreshOutcomeRef = useRef('ok');

  // A reload in the middle of a refresh must not sign the user out: the server
  // has already rotated the cookie, the page that asked is gone before the
  // response (and its new cookie) arrives, and the reloaded page presents
  // the rotated-away token — which the server answers with 401 and a cleared
  // cookie. Likely with offline mode: the app refreshes the moment the
  // signal returns, which is exactly when people pull to refresh. Two guards:
  //  - keepalive: the request outlives the page, so its cookie still lands;
  //  - a timestamp in localStorage while a refresh is in flight: a page that
  //    starts while one from a page that just unloaded may still be landing
  //    waits briefly for its cookie instead of racing it.
  const doRefresh = async () => {
    await waitForUnloadedRefresh();
    markRefreshInFlight(true);
    let res;
    try {
      res = await fetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include', // sends the httpOnly refresh cookie
        keepalive: true,
      });
    } catch (err) {
      refreshOutcomeRef.current = 'network';
      throw err;
    } finally {
      markRefreshInFlight(false);
    }
    refreshOutcomeRef.current = refreshOutcome(res.status);
    if (!res.ok) return null;
    const data = await res.json();
    sessionPersistentRef.current = data.persistent === true;
    storeToken(data.token);
    return data.token;
  };

  const handleRefresh = useCallback(() => {
    if (refreshInFlightRef.current) return refreshInFlightRef.current;
    refreshInFlightRef.current = (async () => {
      try {
        if (navigator.locks?.request) {
          return await navigator.locks.request('cellarion-token-refresh', doRefresh);
        }
        return await doRefresh(); // pre-Web-Locks browsers: per-tab guard only
      } catch {
        return null;
      } finally {
        refreshInFlightRef.current = null;
      }
    })();
    return refreshInFlightRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ------------------------------------------------------------------
  // apiFetch — stable reference, used by all components instead of fetch
  // ------------------------------------------------------------------

  // True while this tab tells the others that it signs out.
  const announcing = useRef(false);

  // keepQueue: an automatic sign-out (the session ended) keeps the user's
  // unsent offline changes, so they still go out once the same user signs
  // back in. A user-initiated logout deletes everything (hooks/useSignOut
  // confirms first when changes are waiting).
  const logout = useCallback(async ({ keepQueue = false, sessionExpired = false } = {}) => {
    // What was entered in a tasting and never got through, also what a host
    // typed in for others, goes before anything here waits for the network. A
    // tasting still open on this page or in another tab holds it too, and lets
    // go of it when it hears of the sign-out.
    if (!keepQueue) {
      forgetAccountsUnsent();
      announcing.current = true;
      announceSignOut();
      announcing.current = false;
    }
    // Tell the server to end this device's session and clear its cookie. With
    // no network (offline mode) that can't happen now — remember it, and the
    // next start finishes it before anything else (restoreSession).
    const ended = await sendLogout(tokenRef.current);
    markPendingLogout(!ended);
    sessionGenRef.current += 1; // anything still running for this session stops (offline queue)
    // Wipe per-tab user state so chat history etc. don't bleed across logins.
    // Only sessionStorage — localStorage holds theme / language / persisted token.
    try { sessionStorage.clear(); } catch { /* noop */ }
    // After the clear, or the clear takes it: the login page this leads to
    // says why (utils/sessionExpired).
    if (sessionExpired) markSessionExpired();
    // …and the service worker's cached API responses (cellars, bottles, wines),
    // and the profile kept for an offline start.
    await clearApiCaches();
    clearOfflineUser();
    await clearOfflineData({ keepQueue }); // the saved cellar copy, its photos, queued changes
    clearToken();
    setOfflineSession(false);
    setUser(null);
  }, []);

  // Signed out in another tab: the session was this tab's too. What was entered
  // in a tasting is off the device already, and the tab that signs out clears
  // the rest of it. A tab that went on would keep new entries on it, for an
  // account that has signed out.
  useEffect(() => onSignOut(() => {
    if (announcing.current) return; // this tab's own: logout ends it, in its order
    sessionGenRef.current += 1;
    try { sessionStorage.clear(); } catch { /* noop */ }
    clearToken();
    setOfflineSession(false);
    setUser(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  // A refresh that got NO answer (offline, a dead zone in the cellar) or one
  // the server couldn't serve (a deploy, a hiccup) is not a dead session:
  // logging out there would throw the user out — and wipe their offline data —
  // every time the signal drops or the server restarts. Only a real rejection
  // logs out; the caller's request fails and the next one tries again.
  const onRefreshFailed = useCallback(() => {
    if (refreshOutcomeRef.current !== 'rejected') return;
    logout({ keepQueue: true, sessionExpired: true });
  }, [logout]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const apiFetch = useCallback(
    createApiFetch(() => tokenRef.current, handleRefresh, onRefreshFailed, {
      // Offline mode: reads the network can't answer come from the device's copy.
      offlineFallback: (url) => offlineAnswer(url, userIdRef.current),
      // …and writes it can't take are queued on the device (offline mode).
      offlineWriteKey: (url, method) => writeKeyFor(url, method, userIdRef.current),
      offlineWrite: (url, init, key) => queueWrite({ url, method: init.method, body: init.body, key, userId: userIdRef.current }),
      onLive: markLive,
      onMutation: notifyApiMutation,
    }),
    [] // stable: getToken via ref, callbacks are stable via useCallback
  );

  // ------------------------------------------------------------------
  // On mount: restore the session (refresh cookie, or the offline profile)
  // ------------------------------------------------------------------

  useEffect(() => {
    // Tokens live in memory only: remove any still left in web storage
    removeStored('token');
    removeStored('token', 'session');
    removeStored('sessionOnly', 'session');

    // On mount, attempt to restore session via httpOnly refresh cookie
    const restoreSession = async () => {
      // A logout that could not reach the server finishes first — otherwise
      // the refresh below would sign that account straight back in.
      if (hasPendingLogout()) {
        const ended = await sendLogout(null);
        if (!ended) { setLoading(false); return; } // still offline: stay signed out
        markPendingLogout(false);
      }

      const kept = loadOfflineUser(); // null unless offline mode + a recent "remember me" session
      const goOffline = () => {
        setOfflineSession(true);
        setUser(kept);
        setLoading(false);
      };
      const refresh = handleRefresh();
      // One bar of signal hangs rather than fails: with an offline profile,
      // don't wait for it — start offline; the refresh carries on and the
      // reconnect effect picks the session up when it lands.
      let newToken = kept
        ? await Promise.race([refresh, wait(START_WAIT_MS).then(() => TIMED_OUT)])
        : await refresh;
      if (newToken === TIMED_OUT) {
        refresh.then((tok) => { if (tok) window.dispatchEvent(new Event('online')); });
        goOffline();
        return;
      }
      // The server answered but couldn't serve (a deploy restarting it): with
      // no device copy to open instead, give it a few seconds before showing
      // the login page.
      if (!newToken && !kept && refreshOutcomeRef.current === 'unavailable') {
        for (const delay of START_RETRY_DELAYS_MS) {
          await wait(delay);
          newToken = await handleRefresh();
          if (newToken || refreshOutcomeRef.current !== 'unavailable') break;
        }
      }
      if (newToken) {
        const profile = fetchUserProfile(newToken);
        if (kept && (await Promise.race([profile.then(() => true), wait(START_WAIT_MS).then(() => TIMED_OUT)])) === TIMED_OUT) {
          goOffline(); // the profile call applies the session when it lands
        }
        return;
      }
      if (refreshOutcomeRef.current === 'rejected') {
        // The server ended this session (signed out elsewhere, expired,
        // account deleted): nothing of it may stay on this device. The queue
        // is kept for the same user's next sign-in — and swept of what nobody
        // will send any more (an account that never comes back).
        clearOfflineUser();
        await clearOfflineData({ keepQueue: true });
        sweepAbandonedQueue().catch(() => {});
      } else if (kept) {
        // Offline start — no network, or a server that can't answer right
        // now: carry on as the last signed-in user, with no token, until it
        // answers again (reconnect effect below).
        goOffline();
        return;
      }
      setLoading(false);
    };
    restoreSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Once the start has settled who is signed in, or nobody: entries of a
  // tasting that nobody came back for do not outlive that on this device.
  useEffect(() => { if (!loading) sweepUnsent(userIdRef.current); }, [loading]);

  const fetchUserProfile = async (authToken) => {
    // Signed out while this was on its way, here or in another tab: the answer
    // belongs to a session that is gone and must not bring it back.
    const generation = sessionGenRef.current;
    const isOver = () => sessionGenRef.current !== generation;
    // The session was just refreshed, so a profile request that still fails —
    // the server can't answer, the signal dropped — is not a dead session.
    // With a kept profile, carry on offline (as the start would have) instead
    // of showing the login page; only a real rejection signs out.
    const stayOffline = () => {
      if (refreshOutcomeRef.current === 'rejected') return false;
      const kept = loadOfflineUser();
      if (!kept) return false;
      setOfflineSession(true);
      setUser(kept);
      return true;
    };
    const endSession = () => {
      if (isOver() || stayOffline()) return;
      clearToken();
      setUser(null);
    };
    try {
      const getMe = () => fetch('/api/auth/me', {
        headers: { 'Authorization': `Bearer ${authToken}` },
        credentials: 'include'
      });
      let response = await getMe();
      // The token is fresh: a server that can't answer right now (a deploy
      // mid-restart) gets the same few seconds as the refresh does.
      for (const delay of START_RETRY_DELAYS_MS) {
        if (!transientStatus(response.status)) break;
        await wait(delay);
        response = await getMe();
      }
      if (isOver()) return;

      if (response.ok) {
        const data = await response.json();
        if (!isOver()) applySession(authToken, data.user);
      } else if (response.status === 401) {
        // Access token may have expired — try refresh before giving up
        const newToken = await handleRefresh();
        if (newToken) {
          const retry = await fetch('/api/auth/me', {
            headers: { 'Authorization': `Bearer ${newToken}` },
            credentials: 'include'
          });
          if (retry.ok) {
            const data = await retry.json();
            if (!isOver()) applySession(newToken, data.user);
            return;
          }
        }
        endSession();
      } else {
        endSession();
      }
    } catch (error) {
      console.error('Failed to fetch user profile:', error);
      endSession();
    } finally {
      setLoading(false);
    }
  };

  // ------------------------------------------------------------------
  // Offline mode: keep the profile for an offline start, and leave the
  // offline session as soon as the server answers again
  // ------------------------------------------------------------------

  useEffect(() => {
    // No-op unless offline mode is on; a non-"remember me" session is not kept.
    const keep = () => {
      if (user && !offlineSession) saveOfflineUser(user, { persistent: sessionPersistentRef.current });
    };
    keep();
    // …and again when the switch is turned on mid-session (the prompt's yes,
    // Settings): the first start without network needs the profile, not only
    // the cellar copy — without it that start showed the login page.
    window.addEventListener(OFFLINE_MODE_EVENT, keep);
    return () => window.removeEventListener(OFFLINE_MODE_EVENT, keep);
  }, [user, offlineSession]);

  useEffect(() => {
    if (!offlineSession) return undefined;
    let cancelled = false;
    const reconnect = async () => {
      const newToken = await handleRefresh();
      if (cancelled) return;
      if (!newToken) {
        // Still no network: stay. The server rejected the session: end it.
        if (refreshOutcomeRef.current === 'rejected') logout({ keepQueue: true, sessionExpired: true });
        return;
      }
      let res = null;
      try {
        res = await fetch('/api/auth/me', {
          headers: { 'Authorization': `Bearer ${newToken}` },
          credentials: 'include'
        });
      } catch { /* dropped again — the next attempt retries */ }
      if (cancelled || !res) return;
      if (res.ok) {
        const data = await res.json();
        if (cancelled) return;
        applySession(newToken, data.user);
        setOfflineSession(false);
      } else if (res.status === 401 || res.status === 404) {
        logout({ keepQueue: true, sessionExpired: true });
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') reconnect(); };
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(reconnect, 30000);
    return () => {
      cancelled = true;
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offlineSession]);

  // ------------------------------------------------------------------
  // register / login
  // ------------------------------------------------------------------

  const register = async (username, email, password, consentAccepted = false) => {
    try {
      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          username, email, password,
          consentPrivacyPolicy: consentAccepted,
          consentDataProcessing: consentAccepted,
          // Where this visit came from, for the admin "signups by source" stats.
          signupSource: getSignupSource()
        })
      });

      const data = await response.json();
      if (!response.ok) {
        const err = httpError(response, data);
        err.code = data.code;
        throw err;
      }
      track('signup-completed', { method: 'password' });

      if (data.token) {
        // Verification disabled — logged in immediately. A "remember me"
        // session, as the server says: read it like login does, or the offline
        // profile of a new account is discarded at once.
        sessionPersistentRef.current = data.persistent === true;
        applySession(data.token, data.user);
        return { success: true };
      }

      // Verification enabled — user must confirm email before logging in
      return { success: true, email: data.email, requiresVerification: true };
    } catch (error) {
      return { success: false, error: authFailureMessage(error), code: error.code };
    }
  };

  const login = async (username, password, rememberMe = true) => {
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ username, password, rememberMe })
      });

      const data = await response.json();
      if (!response.ok) {
        const err = httpError(response, data);
        err.code = data.code;
        err.email = data.email;
        throw err;
      }

      sessionPersistentRef.current = data.persistent === true;
      applySession(data.token, data.user);
      return { success: true };
    } catch (error) {
      return { success: false, error: authFailureMessage(error), code: error.code, email: error.email };
    }
  };

  // Start an ephemeral demo session — no signup. The backend creates a throwaway,
  // auto-expiring account with a populated (cloned) cellar and returns the same
  // { token, user } shape as login; user.isDemo drives the persistent banner and
  // hides restricted actions app-wide with no further plumbing.
  const demoLogin = async () => {
    try {
      const response = await fetch('/api/auth/demo-login', {
        method: 'POST',
        credentials: 'include'
      });
      // Parse defensively: a non-JSON proxy body (502/504 HTML during a deploy)
      // must not throw a raw SyntaxError that ends up rendered on the public
      // landing page. `serverIssued` tells the caller whether the backend
      // actually sent a message (surface it) or this was a transport/proxy
      // failure (use generic localized copy).
      let data = null;
      try { data = await response.json(); } catch { /* non-JSON body */ }
      if (!response.ok) {
        return { success: false, error: data?.error, code: data?.code, serverIssued: !!data?.error };
      }
      sessionPersistentRef.current = data.persistent === true; // a demo session is never kept offline
      applySession(data.token, data.user);
      return { success: true };
    } catch {
      // Transport failure — fetch rejected; no server-issued message.
      return { success: false, error: null, serverIssued: false };
    }
  };

  const verifyEmail = async (token) => {
    try {
      // POST the token. The endpoint signs the member in
      // only in the browser that registered the account (its httpOnly signup
      // binding cookie rides on this request); anywhere else it only verifies
      // and the member logs in normally afterward, with the username it names.
      const response = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ token })
      });
      const data = await response.json();
      if (!response.ok) throw httpError(response, data, i18n.t('auth.verificationFailed'));
      if (data.token && data.user) {
        sessionPersistentRef.current = data.persistent === true;
        applySession(data.token, data.user);
        return { success: true, signedIn: true };
      }
      return {
        success: true,
        signedIn: false,
        alreadyVerified: data.alreadyVerified === true,
        username: typeof data.username === 'string' ? data.username : '',
      };
    } catch (error) {
      return { success: false, error: authFailureMessage(error) };
    }
  };

  // Only a sign-in and GET /api/auth/me stamp the user with isSuperAdmin (they
  // check the request's address as well as the email) and with the features only
  // the super admin has; the other endpoints that echo the user don't. Keep both
  // when one of those replaces the user, or the SuperAdmin link and those screens
  // would vanish after every preference save until the next reload.
  const replaceUser = (next) => setUser((prev) => (
    prev?.isSuperAdmin !== undefined && next?.isSuperAdmin === undefined
      ? { ...next, isSuperAdmin: prev.isSuperAdmin, ...(prev.superAdminFeatures && { superAdminFeatures: prev.superAdminFeatures }) }
      : next
  ));

  // ------------------------------------------------------------------
  // First sign-in of a new account: save the language it is being shown in
  // and its region's currency as its preferences (utils/localeDefaults.js).
  // Only accounts the server marked at creation (localeDefaultsPending) — an
  // older account's settings are never touched — and the server clears the
  // mark in the same update, so another tab racing this changes nothing. A
  // failed attempt is simply tried again at the next sign-in.
  // ------------------------------------------------------------------

  // The account it was sent for — per account, so a second new account made
  // in the same tab (sign out, register again) still gets its own.
  const localeDefaultsSentForRef = useRef(null);
  const localeDefaultsPending = user?.localeDefaultsPending === true;
  const localeUserId = user ? String(user.id || user._id || '') : '';
  useEffect(() => {
    if (!localeDefaultsPending || !token || offlineSession) return;
    if (localeDefaultsSentForRef.current === localeUserId) return;
    // A translator's ?lng= preview is not the visitor's own language.
    if (hasLanguagePreview()) return;
    localeDefaultsSentForRef.current = localeUserId;
    const generation = sessionGenRef.current;
    const language = i18n.resolvedLanguage || i18n.language;
    const currency = guessCurrency();
    const temperatureUnit = guessTemperatureUnit();
    saveLocaleDefaults(apiFetch, { language, ...(currency ? { currency } : {}), temperatureUnit })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        // Signed out (or into another account) while this was in flight: the
        // answer belongs to a session that is gone and must not bring it back.
        if (sessionGenRef.current !== generation || userIdRef.current !== localeUserId) return;
        if (data?.user) replaceUser(data.user);
      })
      .catch(() => { /* kept pending server-side — the next sign-in retries */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localeDefaultsPending, token, offlineSession, localeUserId]);

  // ------------------------------------------------------------------
  // updatePreferences (uses apiFetch for auto-refresh)
  // ------------------------------------------------------------------

  const updatePreferences = async (prefs) => {
    try {
      const response = await apiFetch('/api/users/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(prefs)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Failed to update preferences');
      replaceUser(data.user);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  // ------------------------------------------------------------------
  // acceptPolicy — record re-consent after a privacy-policy version bump
  // ------------------------------------------------------------------

  const acceptPolicy = async () => {
    try {
      const response = await apiFetch('/api/users/me/accept-policy', { method: 'POST' });
      let data = null;
      try { data = await response.json(); } catch { /* non-JSON body (e.g. proxy 502) */ }
      if (!response.ok) {
        throw new Error((data && data.error) || "Couldn't save your acknowledgement. Please try again.");
      }
      // Refreshed user has requiresPolicyReconsent === false → modal unmounts.
      if (data?.user) replaceUser(data.user);
      return { success: true };
    } catch (error) {
      return { success: false, error: error.message };
    }
  };

  const value = {
    user,
    token,
    loading,
    offlineSession,
    // A number that changes when the session ends (logout) — long-running work
    // compares it to stop acting for a session that is gone.
    getSessionGeneration: () => sessionGenRef.current,
    register,
    login,
    demoLogin,
    logout,
    verifyEmail,
    updatePreferences,
    acceptPolicy,
    apiFetch,
    // What a page calls after a save that echoes the user (the profile form):
    // the stamp-keeping replace, not the raw setter.
    setUser: replaceUser
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
