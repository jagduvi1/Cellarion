// Wine List Helper: an example add-on for Cellarion. A member pastes a restaurant's wine list and sees
// which of the wines they have, how close the others are to their own, and saves one to their wishlist.
// Node 20.6 or later, no packages: node --env-file=.env app.mjs
import { createServer } from 'node:http';
import { cellarion, random } from './cellarion.mjs';
import { MAX_WINES, TYPES, readList } from './list.mjs';

const { CLIENT_ID, CLIENT_SECRET, CELLARION = 'https://cellarion.app', PORT = 8080 } = process.env;
if (!CLIENT_ID || !CLIENT_SECRET) throw new Error('Set CLIENT_ID and CLIENT_SECRET (see README.md)');
const SITE = `http://localhost:${PORT}`;
const RIGHTS = ['wine_match', 'wishlist_add'];
const api = cellarion({
  server: CELLARION, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET,
  returnAddress: `${SITE}/callback`, scope: ['identity', ...RIGHTS].join(' '),
});

// Browsers by their cookie: { id, form, pending, member, list }. Lost at a restart, and never cleared out:
// a real add-on keeps them in a database, with the keys encrypted, and deletes them.
const browsers = new Map();
const newBrowser = () => ({ id: random(), form: random() });

// ── Pages ───────────────────────────────────────────────────────────────────

// Around every value that goes into a page. A wine's name is text another person wrote.
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (body, status = 200) => ({
  status,
  body: `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Wine List Helper</title>
<style>body{font:16px/1.5 system-ui;max-width:46rem;margin:2rem auto;padding:0 1rem}textarea{width:100%;font:inherit;box-sizing:border-box}
li{margin:1rem 0}form{margin:.25rem 0}small{color:#555}</style>
<h1>Wine List Helper</h1>${body}<p><small>An example add-on. Not made by Cellarion.</small></p></html>`,
});
const redirect = (to, headers) => ({ status: 303, headers: { Location: to, ...headers } });
// `form` is a word only our own pages know, so no other site can press a button here.
const button = (browser, action, label, hidden = {}) => `<form method="post" action="${action}">
${Object.entries({ form: browser.form, ...hidden }).map(([name, value]) => `<input type="hidden" name="${name}" value="${esc(value)}">`).join('')}
<button>${esc(label)}</button></form>`;
// Many wines carry the name of their producer already: "Château Margaux", not "Château Margaux Château Margaux".
const nameOf = ({ producer, name }) => (!producer || name.toLowerCase().startsWith(producer.toLowerCase()) ? name : `${producer} ${name}`);

/** What Cellarion said about one wine, in sentences. */
function sentences({ wine, owned, rated, wished, fit }) {
  const lines = [];
  if (owned?.bottles) lines.push(`You have ${owned.bottles}: ${owned.vintages.filter((v) => v.bottles).map((v) => `${v.bottles} of ${v.vintage}`).join(', ')}`);
  // Not "you rated": in a shared cellar the rating can be somebody else's.
  for (const { vintage, average } of rated?.vintages ?? []) lines.push(`${vintage}, rated ${average} of ${rated.ratingScale}`);
  if (wished?.onWishlist) lines.push(['On your wishlist', ...wished.vintages].join(', '));
  if (fit?.percentile != null) lines.push(`Closer to your wines than ${fit.percentile} of 100 wines`);
  else if (fit?.missing === 'too_few_wines') lines.push('You have too few wines in Cellarion to compare it with');
  if (!wine) lines.unshift('Cellarion does not know this wine');
  return lines.map(esc).join('<br>');
}

function wineItem(browser, entry, index, mayWish) {
  const { asked, answer, saved } = entry;
  const onMenu = `<strong>${esc([nameOf(asked.newWine), asked.vintage].filter(Boolean).join(' '))}</strong>`;
  if (answer.error) return `<li>${onMenu}<br>${esc(answer.error)}`;
  if (saved) return `<li>${onMenu}<br>${esc(nameOf(saved))} is on your wishlist`;
  // Several come close: the member chooses, never the add-on.
  const { wine, candidates } = answer;
  const save = ({ _id }, label) => (mayWish ? button(browser, '/wish', label, { index, wine: _id }) : '');
  if (!wine && candidates.length) {
    return `<li>${onMenu}<br>Cellarion has wines that come close. ${mayWish ? 'Is it one of these?' : ''}
      ${candidates.map((c) => save(c.wine, `Save ${nameOf(c.wine)}`) || `<br>${esc(nameOf(c.wine))}`).join('')}`;
  }
  // Which wine it was taken for: on a menu, two wines of one house are easily mixed up.
  const taken = wine ? `<br>${wine.url ? `<a href="${esc(wine.url)}">${esc(nameOf(wine))}</a>` : esc(nameOf(wine))}` : '';
  return `<li>${onMenu}${taken}<br>${sentences(answer)}${wine && !answer.wished?.onWishlist ? save(wine, 'Save to wishlist') : ''}`;
}

function home(browser, me) {
  const has = (right) => me.rights.includes(right);
  const again = '<a href="/connect">Connect again</a>';
  const top = `<p>Hello ${esc(me.username)}</p>${button(browser, '/disconnect', 'Disconnect')}`;
  if (!has('wine_match')) return page(`${top}<p>This add-on needs your permission to ask about wines. ${again}</p>`);
  const { list } = browser;
  const results = list ? `
    ${list.problems.map(({ line, text }) => `<p>Line ${line} could not be read: ${esc(text)}</p>`).join('')}
    ${has('wishlist_add') ? '' : `<p>To save wines, allow adding to your wishlist. ${again}</p>`}
    <ol>${list.entries.map((entry, i) => wineItem(browser, entry, i, has('wishlist_add'))).join('')}</ol>` : '';
  return page(`${top}${results}
    <form method="post" action="/check"><input type="hidden" name="form" value="${browser.form}">
    <label>One wine on each line: Producer; Wine; Country; type; vintage
    <textarea name="wines" rows="8" required placeholder="Château Margaux; Château Margaux; France; red; 2018"></textarea></label>
    <small>Country in English. Type is one of ${TYPES.join(', ')}. Type and vintage may be left out. Up to ${MAX_WINES} wines.</small><br>
    <button>Check the list</button></form>`);
}

// ── What each address does ──────────────────────────────────────────────────

const routes = {
  'GET /': async (browser) => (browser.member?.keys
    ? home(browser, await api.call(browser.member, '/api/add-ons/me'))
    : page('<p>Paste a restaurant\'s wine list, and see which wines you have and which are close to yours.</p><a href="/connect">Connect Cellarion</a>')),

  'GET /connect': (browser) => {
    const { pending, address } = api.startSignIn();
    browser.pending = pending;
    browsers.set(browser.id, browser);
    // On https, add Secure.
    return redirect(address, { 'Set-Cookie': `wine_list=${browser.id}; HttpOnly; SameSite=Lax; Path=/` });
  },

  'GET /callback': async (browser, query) => {
    const { pending } = browser;
    if (!pending || query.get('state') !== pending.state) return page('<p>You did not ask for this.</p><a href="/connect">Connect</a>', 400);
    browser.pending = null; // Good for one answer.
    if (!query.get('code')) return page('<p>Not connected.</p><a href="/">Back</a>');
    browser.member = await api.finishSignIn(pending, query.get('code'));
    browser.list = null; // Another member may have signed in.
    return redirect('/');
  },

  'POST /check': async (browser, form) => {
    const { wines, problems } = readList(form.get('wines') ?? '');
    if (wines.length > MAX_WINES) return page(`<p>That is ${wines.length} wines. Check at most ${MAX_WINES} at once.</p><a href="/">Back</a>`, 400);
    const { results } = wines.length
      ? await api.call(browser.member, '/api/wines/check-list', { body: { wines: wines.map(({ newWine }) => ({ newWine })) } })
      : { results: [] };
    // A word for each wine: pressing Save twice, or again after a lost answer, then saves it once.
    browser.list = { problems, entries: wines.map((asked, i) => ({ asked, answer: results[i], keys: {} })) };
    return redirect('/');
  },

  'POST /wish': async (browser, form) => {
    const entry = browser.list?.entries[form.get('index')];
    const known = entry && [entry.answer.wine, ...(entry.answer.candidates ?? []).map((c) => c.wine)].filter(Boolean);
    const wine = known?.find(({ _id }) => _id === form.get('wine'));
    if (!wine) return page('<p>That list is gone. Check it again.</p><a href="/">Back</a>', 400);
    entry.keys[wine._id] ??= random();
    await api.call(browser.member, '/api/wishlist', {
      body: { wineDefinition: wine._id, ...(entry.asked.vintage && { vintage: entry.asked.vintage }), notes: 'From a wine list' },
      headers: { 'Idempotency-Key': entry.keys[wine._id] },
    });
    entry.saved = wine;
    return redirect('/');
  },

  'POST /disconnect': async (browser) => {
    await api.disconnect(browser.member);
    browsers.delete(browser.id); // And with it everything we held about the member.
    return redirect('/');
  },
};

// ── The server ──────────────────────────────────────────────────────────────

const MAX_BODY = 100_000;
async function readForm(req) {
  let text = '';
  for await (const chunk of req.setEncoding('utf8')) {
    text += chunk;
    if (text.length > MAX_BODY) return null;
  }
  return new URLSearchParams(text);
}

async function answerTo(req) {
  const { pathname, searchParams } = new URL(req.url, SITE);
  const route = `${req.method} ${pathname}`;
  if (!Object.hasOwn(routes, route)) return page('<p>Not found</p>', 404);
  const browser = browsers.get(/(?:^|; )wine_list=([\w-]+)/.exec(req.headers.cookie)?.[1]) ?? newBrowser();
  if (req.method === 'GET') return routes[route](browser, searchParams);
  const form = await readForm(req);
  if (!form) return page('<p>That is too much text.</p><a href="/">Back</a>', 413);
  if (form.get('form') !== browser.form) return page('<p>This page is out of date.</p><a href="/">Start again</a>', 403);
  if (!browser.member?.keys) return redirect('/');
  return routes[route](browser, form);
}

createServer(async (req, res) => {
  let answer;
  try {
    answer = await answerTo(req);
  } catch (err) {
    answer = page(`<p>${esc(err.reason === 'invalid_grant' ? 'The connection to Cellarion has ended.' : err.message)}</p><a href="/">Back</a>`, 502);
  }
  res.writeHead(answer.status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...answer.headers }).end(answer.body);
}).listen(PORT, 'localhost', () => console.log(`Open ${SITE}/`));
