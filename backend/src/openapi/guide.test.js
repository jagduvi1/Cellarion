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
const { guideMarkdown } = require('./guide');
const { ADDON_BASE_SCOPE, REGISTRABLE_SCOPES } = require('../config/addOnRights');
const { ERROR_CODES } = require('../config/errorCodes');
const { SCOPE_ALLOWLIST } = require('../middleware/apiTokenAuth');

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
  const calls = Object.fromEntries(rows.map(([, right, text]) => [right, [...text.matchAll(/`([A-Z]+) (\/api\/[\w/-]+)`/g)].map(([, method, address]) => ({ method, address }))]));
  expect(Object.keys(calls).sort()).toEqual([ADDON_BASE_SCOPE, ...REGISTRABLE_SCOPES].sort());
  for (const [right, named] of Object.entries(calls)) {
    const rules = SCOPE_ALLOWLIST[right];
    expect([right, named.length]).toEqual([right, rules.length]);
    for (const rule of rules) expect([right, named.some((c) => c.method === rule.method && rule.pattern.test(c.address))]).toEqual([right, true]);
  }
});

test('every refusal the chapter names is one the server sends', () => {
  const named = [...chapterOf('beta').matchAll(/`code: (\w+)`/g)].map(([, code]) => code);
  expect(named).toContain('addon_right_missing');
  expect(named.filter((code) => !(code in ERROR_CODES))).toEqual([]);
});
