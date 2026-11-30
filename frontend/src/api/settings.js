// GET /api/settings — the site settings anyone may read, signed in or not:
// { contactEmail, vapidPublicKey, demoOffered }. Plain fetch for that reason
// (the front page asks before there is a session). Resolves to the settings,
// or to null when the server did not answer with them; rejects when the
// request never arrived or was cancelled through `signal`.
export const getPublicSettings = ({ signal } = {}) =>
  fetch('/api/settings', { signal }).then((res) => (res.ok ? res.json() : null));
