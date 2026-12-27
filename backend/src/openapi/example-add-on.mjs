// A small add-on: a member connects it, describes a wine, and reads what Cellarion knows about the two.
// Node 20.6 or later, no packages. Put CLIENT_ID=… and CLIENT_SECRET=… in a file .env, then run:
//   node --env-file=.env example-add-on.mjs
// SPDX-License-Identifier: MIT-0
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const { CLIENT_ID, CLIENT_SECRET, CELLARION = 'https://cellarion.app', PORT = 8080 } = process.env;
if (!CLIENT_ID || !CLIENT_SECRET) throw new Error('Set CLIENT_ID and CLIENT_SECRET');
const RETURN_ADDRESS = `http://localhost:${PORT}/callback`;
const sessions = new Map(); // By cookie, lost at a restart. A real add-on keeps the keys encrypted in a database.
const random = () => randomBytes(32).toString('base64url');
const send = (path, options) => fetch(CELLARION + path, { signal: AbortSignal.timeout(15000), ...options });
const page = (body, status = 200) => ({ status, body: `<!doctype html><title>My add-on</title>${body}` });
const redirect = (to, headers) => ({ status: 302, headers: { Location: to, ...headers } });
// Around every value that goes into a page.
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// A new pair of keys, for a code or for a refresh token.
async function getKeys(grant) {
  const res = await send('/api/mcp/oauth/token', {
    method: 'POST', body: new URLSearchParams(grant), headers: { Authorization: `Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}` },
  });
  const answer = await res.json().catch(() => null);
  if (!res.ok || !answer) throw Object.assign(new Error(answer?.error_description ?? `HTTP ${res.status}`), { reason: answer?.error });
  return { access: answer.access_token, refresh: answer.refresh_token };
}

// One refresh at a time: calls that need it at the same moment wait for the same one.
function refresh(session) {
  const renew = () => getKeys({ grant_type: 'refresh_token', refresh_token: session.keys.refresh });
  return session.refreshing ??= renew()
    .catch((err) => { if (err.reason) throw err; return renew(); }) // No answer came: the same token once more.
    .then((keys) => { session.keys = keys; })
    .catch((err) => { if (err.reason === 'invalid_grant') sessions.delete(session.id); throw err; }) // It is over: forget the member.
    .finally(() => { session.refreshing = null; });
}

async function call(session, path, body) {
  const ask = () => send(path, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${session.keys.access}`, 'Content-Type': 'application/json' },
  });
  const used = session.keys;
  let res = await ask();
  if (res.status === 401) { // Once, never in a loop, and not when another page has renewed the keys since.
    if (session.keys === used) await refresh(session);
    res = await ask();
  }
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.error ?? `HTTP ${res.status}`);
  return answer;
}

const nameOf = ({ producer, name }) => esc([producer, name].filter(Boolean).join(' '));
function resultOf(asked, { wine, candidates, owned, rated, wished, fit }) {
  if (!wine && candidates.length) {
    const choices = candidates.map((c) => `<li><a href="/?wine=${esc(c.wine._id)}">${nameOf(c.wine)}</a>`);
    const none = new URLSearchParams({ ...asked, none: 'yes' });
    return `<p>Which one is it?</p><ul>${choices.join('')}<li><a href="/?${esc(none)}">None of these</a></ul>`;
  }
  const lines = [wine ? nameOf(wine) : 'Cellarion does not know this wine yet.'];
  if (wine?.url) lines[0] = `<a href="${esc(wine.url)}">${lines[0]}</a>`;
  if (owned) lines.push(`Bottles you have: ${esc(owned.bottles)}`);
  for (const { vintage, average } of rated?.vintages ?? []) lines.push(`${esc(vintage)}, rated ${esc(average)} of ${esc(rated.ratingScale)}`);
  if (wished?.onWishlist) lines.push(['On your wishlist', ...wished.vintages.map(esc)].join(', '));
  if (fit?.missing === 'type_needed') lines.push('Choose the type to see how close it is to your wines.');
  else if (fit?.percentile != null) lines.push(`Closer to your wines than ${esc(fit.percentile)} of 100 wines`);
  return `<p>${lines.join('<br>')}</p>`;
}
const FORM = `<form><input name="producer" placeholder="Producer"> <input name="name" placeholder="Wine" required>
  <input name="country" placeholder="Country, in English" required> <select name="type"><option value="">Type</option>
  ${['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'].map((type) => `<option>${type}`).join('')}</select> <button>Check</button></form>`;

const routes = {
  '/connect': (session) => {
    Object.assign(session, { state: random(), verifier: random() });
    sessions.set(session.id, session);
    const request = new URLSearchParams({
      response_type: 'code', client_id: CLIENT_ID, redirect_uri: RETURN_ADDRESS, scope: 'identity wine_match', state: session.state,
      code_challenge: createHash('sha256').update(session.verifier).digest('base64url'), code_challenge_method: 'S256',
    });
    const cookie = `session=${session.id}; HttpOnly; SameSite=Lax; Path=/`; // On https, add Secure.
    return redirect(`${CELLARION}/api/mcp/oauth/authorize?${request}`, { 'Set-Cookie': cookie });
  },
  '/callback': async (session, query) => {
    if (!session.state || query.get('state') !== session.state) return page('You did not ask for this. <a href="/connect">Connect</a>', 400);
    session.state = null; // Good for one answer.
    if (!query.get('code')) return page('Not connected. <a href="/">Back</a>');
    session.keys = await getKeys({ grant_type: 'authorization_code', code: query.get('code'), code_verifier: session.verifier });
    return redirect('/');
  },
  '/': async (session, query) => {
    if (!session.keys) return page('<a href="/connect">Connect Cellarion</a>');
    const me = await call(session, '/api/add-ons/me');
    const hello = `<p>Hello ${esc(me.username)}</p>`;
    if (!me.rights.includes('wine_match')) return page(`${hello}You did not allow the wine check. <a href="/connect">Connect again</a>`);
    if (!query.size) return page(hello + FORM);
    const asked = Object.fromEntries([...query].filter(([field, value]) => value && ['name', 'producer', 'country', 'type'].includes(field)));
    const question = query.has('wine') ? { wineDefinition: query.get('wine') } : { newWine: { ...asked, confirmCreate: query.has('none') } };
    return page(hello + resultOf(asked, await call(session, '/api/wines/check', question)) + FORM);
  },
};

createServer(async (req, res) => {
  let answer;
  try {
    const { pathname, searchParams } = new URL(req.url, RETURN_ADDRESS);
    const session = sessions.get(/(?:^|; )session=([\w-]+)/.exec(req.headers.cookie)?.[1]) ?? { id: random() };
    answer = Object.hasOwn(routes, pathname) ? await routes[pathname](session, searchParams) : page('Not found', 404);
  } catch (err) { answer = page(`<p>${esc(err.message)}</p><a href="/">Back</a>`, 502); }
  res.writeHead(answer.status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...answer.headers }).end(answer.body);
}).listen(PORT, 'localhost', () => console.log(`Open http://localhost:${PORT}/`));
