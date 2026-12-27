/**
 * What the developer guide (openapi/guide.js) says about add-ons, in each state
 * of that feature's flag.
 *
 * WHY THIS TEST EXISTS:
 * While add-ons are closed the guide is the text a reader has today, and with
 * them open it is that text with the add-on parts in it. Nothing of the first
 * may get lost or changed on the way, and no copy of it stands here: the two
 * forms are compared with each other. The chapter is written by hand, so what it
 * says of rights, calls and codes is held against the code.
 */
const fs = require('fs');
const path = require('path');
const { buildOpenApiDocument } = require('./document');
const { guideMarkdown, codeSamples } = require('./guide');
const { ADDON_BASE_SCOPE, REGISTRABLE_SCOPES, ADDON_LIMITS } = require('../config/addOnRights');
const { ERROR_CODES } = require('../config/errorCodes');
const { SCOPE_ALLOWLIST } = require('../middleware/apiTokenAuth');
const { authServerMetadata, openIdMetadata } = require('../services/mcpOAuth');
const { normalizeBarcode } = require('../utils/barcode');
const { readLabel } = require('../utils/labelRanking');

const SERVER = 'https://cellar.example.org';
const guide = (addOns, base = SERVER) => guideMarkdown(base, { addOns });
const CHAPTER = /\n## Build an add-on\n[\s\S]*?(?=\n## )/;
const chapterOf = (state, base) => guide(state, base).match(CHAPTER)[0];

test('while add-ons are off, the guide does not speak of them; left out is off', () => {
  expect(guide('off')).not.toMatch(/add-?ons?\b|oauth/i);
  expect(guideMarkdown(SERVER)).toBe(guide('off'));
});

test.each([
  ['beta', ['row', 'experimental', 'money', 'others']],
  ['everyone', ['row', 'money', 'others']],
])('%s: the guide is the one without add-ons, with a chapter in it, and only these lines are others', (state, expected) => {
  const PLACES = {
    row: /^\| An app or a service for other members \| An \*\*add-on\*\*/,
    experimental: /^An operation whose description starts with \*\*Experimental\*\*/,
    money: /^- \*\*Keep it free/,
    others: /^- \*\*If other people use your service,\*\*/,
  };
  const off = guide('off').split('\n');
  const open = guide(state).replace(CHAPTER, '').split('\n');
  const places = (lines) => lines.map((line) => Object.keys(PLACES).find((name) => PLACES[name].test(line)) || line);
  const onlyIn = (lines, others) => lines.filter((line) => !others.includes(line));

  expect(places(open).filter((line) => line !== 'row')).toEqual(places(off));
  expect(places(onlyIn(open, off))).toEqual(expected);
  // Every one of them is there because of add-ons.
  for (const line of onlyIn(open, off)) expect(line).toMatch(/add-on/i);
});

test('early access is mentioned while it lasts, and by that name', () => {
  expect(chapterOf('beta')).toMatch(/early access/);
  expect(chapterOf('everyone')).not.toMatch(/early access|experimental/i);
  for (const state of ['beta', 'everyone']) expect(guide(state)).not.toMatch(/\bbeta\b/i);
});

test('the introduction denies no right the table lists', () => {
  const [introduction, rest] = chapterOf('everyone').split('### Register it');
  for (const right of ['cellar_read', 'bottles_drink', 'bottles_change']) expect(rest).toContain(`| \`${right}\` |`);
  expect(introduction).toMatch(/read the wishlist, the taste and the cellars, mark a bottle as drunk, and change and move bottles/);
  expect(introduction).not.toMatch(/cannot read|cannot change/);
});

test('a builder reads that more can be opened, and that the six months count for add-ons once they are open', () => {
  expect(guide('everyone')).toMatch(/takes effect \*\*no sooner than six months later\*\*/);
  for (const state of ['beta', 'everyone']) expect(chapterOf(state)).toMatch(/We are open to more of both/);
  expect(chapterOf('everyone')).toMatch(/What is here stays:\*\* the promises under/);
  expect(chapterOf('beta')).toMatch(/What is here stays:\*\* when add-ons leave early access, the promises under/);
});

test('the rule for an Idempotency-Key is the one the server holds a key to', () => {
  const { KEY_PATTERN } = require('../middleware/idempotency');
  expect(guide('everyone')).toContain('16 to 100 letters, digits, `-` or `_`');
  for (const [length, good] of [[15, false], [16, true], [100, true], [101, false]]) expect(KEY_PATTERN.test('aZ9-_'.repeat(21).slice(0, length))).toBe(good);
});

test('the chapter shows this server\'s address and no other, and the example file as it is', () => {
  const example = fs.readFileSync(path.join(__dirname, 'example-add-on.mjs'), 'utf8');
  for (const state of ['beta', 'everyone']) {
    expect(chapterOf(state)).not.toContain('cellarion.app');
    expect(chapterOf(state, 'https://cellarion.app')).toContain(`\`\`\`js\n${example}\`\`\``);
  }
  expect(chapterOf('beta')).toContain(`CELLARION = '${SERVER}'`);
});

test('the table of rights names the calls each right opens, and every call', () => {
  const rows = [...chapterOf('beta').matchAll(/^\| `(\w+)` \| (.+) \|$/gm)];
  const calls = Object.fromEntries(rows.map(([, right, text]) => [right, [...text.matchAll(/`([A-Z]+) (\/api\/[\w/{}-]+)`/g)].map(([, method, address]) => ({ method, address: address.replace(/\{\w+\}/g, 'a'.repeat(24)) }))]));
  expect(Object.keys(calls).sort()).toEqual([ADDON_BASE_SCOPE, ...REGISTRABLE_SCOPES].sort());
  for (const [right, named] of Object.entries(calls)) {
    const rules = SCOPE_ALLOWLIST[right] || []; // a right can open nothing by itself
    expect([right, named.length]).toEqual([right, rules.length]);
    for (const rule of rules) expect([right, named.some((c) => c.method === rule.method && rule.pattern.test(c.address))]).toEqual([right, true]);
  }
});

/** One section of the chapter, by its heading. */
const section = (heading, state = 'beta') => chapterOf(state).split('\n### ').find((part) => part.startsWith(`${heading}\n`));

test('the places in the app are named as the app names them', () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../frontend/src/locales/en/translation.json'), 'utf8'));
  const inConnections = (title) => `*Settings → ${en.settings.groups.connections.title} → ${title}*`;
  const own = `*${en.addOns.list.title} → ${en.addOns.tabs.build}*`;
  for (const heading of ['Register it', 'Keep the connection', 'Limits and money', 'Be seen by everybody']) expect(section(heading)).toContain(own);
  expect(section('Keep the connection')).toContain(inConnections(en.addOns.connected.title));
});

test('signing in is described for both open states, with the addresses a sign-in library asks for', () => {
  const before = process.env.FRONTEND_URL;
  try {
    process.env.FRONTEND_URL = SERVER;
    const { authorization_endpoint: authorize, token_endpoint: token } = authServerMetadata();
    for (const state of ['beta', 'everyone']) {
      const text = section('Sign in with Cellarion', state);
      expect([...text.matchAll(/`(https:[^`]+)`/g)].map(([, address]) => address)).toEqual([
        openIdMetadata().issuer, `${SERVER}/.well-known/openid-configuration`, authorize, token, openIdMetadata().userinfo_endpoint,
      ]);
    }
  } finally {
    if (before === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = before;
  }
});

test.each([
  ['a right that is not on the add-on is left out without an error', 'Connect a member', /only the rights you have ticked in \*Add-ons → Build your own\*/],
  ['what to do when two refreshes meet', 'Keep the connection', /`invalid_grant` although the connection lives on: use the keys the other one got/],
  ['what to do when the answer to a refresh is lost', 'Keep the connection', /Send the same refresh token again, also days later\. It works until one of the keys you were sent has been used/],
  ['which server answers', 'Connect a member', /`iss`, the address of the server that answers/],
  ['there is no bulk add, and a rack comes after', 'Check a wine and add it', /no bulk add[^]+To put it in a rack, move it there afterwards \(`bottles_change`\)/],
  ['nothing is ever deleted', 'Change and move bottles', /There is no call that removes a bottle, a rack or a cellar/],
  ['a label\'s wine can be the wrong one, so there is always a way out', 'Check a wine and add it', /Always offer "None of these", also beside a `wine`/],
  ['the back of a bottle is for a second try', 'Check a wine and add it', /Start with the front alone.+Send the text of the back only when that answer names no `wine`/],
  ['what happens to the text of a label', 'Check a wine and add it', /The text is used for the search and not kept/],
  ['the year that was read can be another one', 'Check a wine and add it', /`read\.vintage` is a guess at the vintage.+let the member confirm it/],
  ['an add is silent about the wishlist, and a check tells it for one wine', 'Check a wine and add it', /`wished\.vintages`.+is empty when no single year is known[^]+`POST \/api\/wishlist` does not tell you .+A wine check tells it \(`wished`\)/],
  ['a year that is not wished for by name is not a wrong one', 'Check a wine and add it', /When the year of the bottle is not among them, do not call it the wrong one: another wish can be for any year, and the answer does not show that/],
  ['nothing is told without the member', 'Tell Cellarion about a wine', /\*\*Never send it on your own\.\*\* Looking a wine up keeps nothing/],
  ['what a told wine is not yet', 'Tell Cellarion about a wine', /Say "Cellarion will look at it", not "added"/],
  ['what a wine at home that is like it does not say', 'Check a wine and add it', /`similar`.+there only when the member allowed `wine_similar`.+An empty list means that nothing at home is much like it\. Null means that it cannot be told.+do not say that it is as good/],
  ['the check after a choice counts too', 'Limits and money', /so does the second check after a member has chosen a wine/],
  ['how long a member takes a place', 'Limits and money', new RegExp(`counts for ${ADDON_LIMITS.memberIdleDays} days after their keys were last issued or refreshed, also when the connection has ended`)],
])('the chapter says what a builder would not find out from an error: %s', (_what, heading, words) => {
  expect(section(heading)).toMatch(words);
});

// WineCheck: "Read each key by itself, and do not conclude from one what another holds."
test('the sample of a wine check reads no key that can be null without looking, and no candidates before the wine they may stand beside', () => {
  const { source } = codeSamples(SERVER).checkWine.find(({ lang }) => lang === 'Python');
  expect(source).toContain('answer["fit"] or {}');
  expect(source.indexOf('answer["wine"]')).toBeLessThan(source.indexOf('answer["candidates"]'));
  expect(source).not.toMatch(/answer\["(?:wine|owned|rated|wished|fit)"\]\[/);
});

test('the label in the chapter is one the call takes, with a barcode it can read', () => {
  const { label } = JSON.parse(section('Check a wine and add it').match(/```json\n(.+)\n```/)[1]);
  const documented = buildOpenApiDocument({ version: '1.0.0', serverUrl: SERVER, addOns: 'beta' }).components.schemas.WineCheckRequest.properties.label;
  expect(Object.keys(label)).toEqual(Object.keys(documented.properties));
  expect(normalizeBarcode(label.barcode)).toBe(label.barcode);
  const { queries, vintage } = readLabel(label.lines);
  expect([queries, vintage]).toEqual([['pauillac', 'chateau exemple'], '2016']);
});

test('the list in the chapter is one the call takes: wines, and no text', () => {
  const { wines } = JSON.parse([...section('Check a wine and add it').matchAll(/```json\n(.+)\n```/g)][1][1]);
  const { NewWine } = buildOpenApiDocument({ version: '1.0.0', serverUrl: SERVER, addOns: 'beta' }).components.schemas;
  expect(wines.map((asked) => Object.keys(asked))).toEqual([['newWine'], ['newWine']]);
  for (const { newWine } of wines) expect(Object.keys(NewWine.properties)).toEqual(expect.arrayContaining(Object.keys(newWine)));
});

test('every refusal the chapter names is one the server sends', () => {
  const named = [...chapterOf('beta').matchAll(/`code: (\w+)`/g)].map(([, code]) => code);
  expect(named).toContain('addon_right_missing');
  expect(named.filter((code) => !(code in ERROR_CODES))).toEqual([]);
});
