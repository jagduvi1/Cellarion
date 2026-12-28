import { JSON_HEADERS } from './apiConstants';

// POST /api/auth/change-password — body: { currentPassword, newPassword }.
// On success the backend invalidates all other sessions, rotates the refresh
// cookie for THIS browser and returns a fresh access token, so the current
// session keeps working via the normal apiFetch auto-refresh flow.
// Errors: 400 (policy violation / missing fields), 401 (wrong current
// password), 429 (auth rate limit).
export const changePassword = (apiFetch, { currentPassword, newPassword }) =>
  apiFetch('/api/auth/change-password', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ currentPassword, newPassword })
  });

// POST /api/auth/forgot-password — body: { email }. Deliberately plain fetch
// (the endpoint is unauthenticated): the login page uses it for forgotten
// passwords, and Settings reuses it so an SSO-only account can SET its first
// password through the same email-verified reset flow (SetPasswordNotice).
// The response is always the same generic 200 to prevent email enumeration.
// A staff account that signs in with a provider only gets that 200 and no
// link: the server never adds a password to one (backend routes/auth.js).
// Its own JSON says so (canSetPassword false), and SetPasswordNotice then
// makes no offer.
export const requestPasswordReset = (email) =>
  fetch('/api/auth/forgot-password', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ email })
  });

// POST /api/users/me/signup-source — body: { signupSource }. Sent once when the
// app returns from a single sign-on provider, carrying where the visit came
// from (utils/signupSource). The server records it only on an account created
// minutes ago with no source yet; { recorded: true } therefore also means
// "this sign-on created the account".
export const recordSignupSource = (apiFetch, signupSource) =>
  apiFetch('/api/users/me/signup-source', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ signupSource })
  });

// POST /api/users/me/locale-defaults — body: { language, currency }. Sent once,
// on an account's first sign-in (user.localeDefaultsPending), so a new account
// keeps the language it signed up in and gets its region's currency. The
// server applies it only while that flag is set and clears it in the same
// update; answers { applied, user }.
export const saveLocaleDefaults = (apiFetch, { language, currency, temperatureUnit }) =>
  apiFetch('/api/users/me/locale-defaults', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ language, currency, temperatureUnit })
  });
