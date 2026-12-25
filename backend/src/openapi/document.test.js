/**
 * The public API document (openapi/document.js) is well-formed, its examples
 * match its own schemas, and its enums are the code's. Without a database;
 * contract.test.js checks real answers against it.
 */
const { buildOpenApiDocument } = require('./document');
const { developersPageHtml } = require('./crawlerPage');
const { createValidator } = require('./validator');
const { ADDON_BASE_SCOPE, REGISTRABLE_SCOPES } = require('../config/addOnRights');
const { ERROR_CODES } = require('../config/errorCodes');
const { authServerMetadata } = require('../services/mcpOAuth');
const { RACK_TYPES } = require('../models/Rack');
const { BOX_KINDS, SECTION_NAMES, boxCapacity } = require('../utils/wallGeometry');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const SweetnessTerm = require('../models/SweetnessTerm');
const { TOKEN_SCOPES } = require('../models/ApiToken');
const { TYPES: PERSONAL_TYPES } = require('../utils/personalDataTypes');
const { CONSUMED_STATUSES } = require('../config/constants');
const { CATEGORIES: SWEETNESS_CATEGORIES, BASES: SWEETNESS_BASES } = require('../services/sweetnessCategory');
const { normalizeBarcode } = require('../utils/barcode');
const { LIMITS: LABEL_LIMITS } = require('../utils/labelRanking');
const { EFFECTS, LIMITS } = require('../utils/lightFrames');
const LightController = require('../models/LightController');

const SERVER = 'https://cellar.example.org';
// The document has a form for each state of the add-ons flag (openapi/addOns.js).
const STATES = ['off', 'beta', 'everyone'];
const build = (addOns) => buildOpenApiDocument({ version: '9.9.9', serverUrl: SERVER, addOns });

const doc = build('off');
const v = createValidator(doc);
const S = doc.components.schemas;
const values = (schema) => (schema.enum || []).filter((x) => x !== null);

test('is an OpenAPI 3.1 document for this server and version', () => {
  expect(doc.openapi).toBe('3.1.0');
  expect(doc.info.version).toBe('9.9.9');
  expect(doc.servers).toEqual([{ url: 'https://cellar.example.org' }]);
  expect(buildOpenApiDocument({ version: '1.2.3' }).servers[0].url).toBe('https://cellarion.app');
});

describe.each(STATES)('the document with add-ons %s', (state) => {
  const doc = build(state);
  const v = createValidator(doc);
  const S = doc.components.schemas;

  test('every operation has a unique id, a known tag, a summary and described responses', () => {
    const ops = v.operations();
    const ids = ops.map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    const tags = new Set(doc.tags.map((t) => t.name));
    for (const o of ops) {
      expect(o.op.tags.every((t) => tags.has(t))).toBe(true);
      expect(o.op.summary).toEqual(expect.any(String));
      for (const r of Object.values(o.op.responses)) expect(v.resolve(r).description).toEqual(expect.any(String));
    }
    // Every tag is used.
    expect([...tags].filter((t) => !ops.some((o) => o.op.tags.includes(t)))).toEqual([]);
  });

  test('every operation has a curl and a Python sample, on this server\'s address', () => {
    for (const o of v.operations()) {
      const samples = o.op['x-codeSamples'] || [];
      expect([o.operationId, samples.map((s) => s.label)]).toEqual([o.operationId, ['curl', 'Python']]);
      for (const s of samples) {
        const urls = s.source.match(/https?:\/\/[^\s"/]+/g) || [];
        expect([o.operationId, urls.filter((u) => u !== 'https://cellar.example.org')]).toEqual([o.operationId, []]);
      }
    }
    expect(doc.info.description).toContain('## Getting started');
    expect(doc.info.description).toContain('## Terms of use');
    expect(doc.info.termsOfService).toBe('https://cellar.example.org/developers#section/Terms-of-use');
    expect(doc.info.description).toContain('curl -H "Authorization: Bearer $CELLARION_TOKEN" "https://cellar.example.org/api/inventory"');
  });

  test('every $ref resolves', () => {
    const refs = JSON.stringify(doc).match(/"\$ref":"[^"]+"/g) || [];
    const broken = refs
      .map((r) => r.slice(8, -1))
      .filter((r) => {
        const [, kind, name] = r.match(/^#\/components\/(\w+)\/(.+)$/) || [];
        return !kind || !doc.components[kind] || !doc.components[kind][name];
      });
    expect(broken).toEqual([]);
  });

  test('every schema compiles in strict mode', () => {
    for (const name of Object.keys(S)) {
      expect(() => v.check({ $ref: `#/components/schemas/${name}` }, null, name)).not.toThrow();
    }
  });

  test('every example matches its own schema', () => {
    const errors = [];
    const visit = (content, where) => {
      for (const [type, m] of Object.entries(content || {})) {
        if (type !== 'application/json') continue;
        if (m.example !== undefined) errors.push(...v.check(m.schema, m.example, where));
        for (const [name, { value }] of Object.entries(m.examples || {})) errors.push(...v.check(m.schema, value, `${where} ${name}`));
      }
    };
    for (const o of v.operations()) {
      if (o.op.requestBody) visit(o.op.requestBody.content, `${o.operationId} request`);
      for (const [status, r] of Object.entries(o.op.responses)) visit(v.resolve(r).content, `${o.operationId} ${status}`);
    }
    for (const [name, r] of Object.entries(doc.components.responses)) visit(r.content, `responses.${name}`);
    expect(errors).toEqual([]);
  });
});

test('the validator rejects what the document does not allow', () => {
  expect(v.validateResponse('whoAmI', { status: 200, contentType: 'application/json', body: { id: 42 } })).not.toEqual([]);
  expect(v.validateResponse('whoAmI', { status: 200, contentType: 'application/json', body: {} })).not.toEqual([]);
  expect(v.validateResponse('whoAmI', { status: 418, contentType: 'application/json', body: {} })).not.toEqual([]);
  expect(v.validateResponse('whoAmI', { status: 200, contentType: 'text/html', body: '<html>' })).not.toEqual([]);
  expect(v.validateResponse('getInventory', { status: 304, body: '' })).toEqual([]);
  expect(v.validateResponse('getInventory', { status: 200, contentType: 'application/json', body: { schema: 1 } })).not.toEqual([]);
  // A new field is fine: schemas stay open.
  expect(v.validateResponse('whoAmI', { status: 200, contentType: 'application/json', body: { id: '66f0a1b2c3d4e5f6a7b8c901', extra: true } })).toEqual([]);
});

test('enums are the code\'s', () => {
  expect(S.RackSummary.properties.type.enum).toEqual(RACK_TYPES);
  // A place is in a box that holds bottles: every kind but the closed one.
  expect(values(S.WallPlace.properties.kind)).toEqual(BOX_KINDS.filter((kind) => boxCapacity({ kind, perSection: 1, rows: 1, cols: 1 }) > 0));
  expect([...values(S.WallPlace.properties.section)].sort())
    .toEqual([...new Set(Object.values(SECTION_NAMES).flat().filter(Boolean))].sort());
  expect([...values(S.Bottle.properties.status)].sort()).toEqual([...Bottle.schema.path('status').enumValues].sort());
  expect(values(S.ConsumeRequest.properties.reason)).toEqual(CONSUMED_STATUSES);
  expect(values(S.Bottle.properties.consumedReason)).toEqual(CONSUMED_STATUSES);
  expect(values(S.WineSummary.properties.type)).toEqual(WineDefinition.schema.path('type').enumValues);
  expect(values(S.PersonalEntry.properties.type)).toEqual(PERSONAL_TYPES);
  expect(values(S.SweetnessStyle.properties.source)).toEqual(WineDefinition.SWEETNESS_STYLE_SOURCES);
  expect(values(S.SweetnessStyle.properties.band)).toEqual(SweetnessTerm.ALL_BANDS);
  expect(values(S.SweetnessStyle.properties.scale)).toEqual(SweetnessTerm.SCALES);
  for (const schema of [S.WineSummary, S.InventoryWine]) {
    expect(values(schema.properties.sweetnessCategory)).toEqual(SWEETNESS_CATEGORIES);
    expect(values(schema.properties.sweetnessCategoryBasis)).toEqual(SWEETNESS_BASES);
  }
  for (const o of v.operations()) for (const s of o.scopes.flat()) expect(TOKEN_SCOPES).toContain(s);
  expect(values(S.LightLayer.properties.effect)).toEqual(EFFECTS);
  expect(values(S.LightStatus.properties.outputs.items.properties.kind)).toEqual(LightController.OUTPUT_KINDS);
});

test('a frame\'s limits are the lights protocol\'s', () => {
  expect(S.LightFrame.properties.layers.maxItems).toBe(LIMITS.layers);
  expect(S.LightFrame.properties.ttl.maximum).toBe(LIMITS.ttl);
  expect(S.LightLayer.properties.leds.maxItems).toBe(LIMITS.ranges);
  expect(S.LightRange.prefixItems.map((p) => p.maximum)).toEqual([LIMITS.outputs - 1, LIMITS.leds - 1, LIMITS.leds]);
  expect(S.LightStatus.properties.outputs.maxItems).toBe(LIMITS.outputs);
  expect(S.LightStatus.properties.outputs.items.properties.leds.maximum).toBe(LIMITS.leds);
  expect(S.LightStatus.properties.firmware.maxLength).toBe(LightController.FIRMWARE_MAX);
  expect(S.LightStatus.properties.budgetMa.maximum).toBe(LightController.MAX_BUDGET_MA);
});

test('no operation is labelled experimental: cellar lights is stable, on its own lights scope', () => {
  const experimental = v.operations().filter((o) => /^\*\*Experimental/.test(o.op.description || '')).map((o) => o.operationId);
  expect(experimental).toEqual([]);
  const lights = v.operations().filter((o) => o.op.tags.includes('Cellar lights'));
  expect(lights.map((o) => o.operationId).sort()).toEqual(['getLightFrame', 'reportLightStatus', 'streamLights']);
  for (const o of lights) expect(o.scopes).toEqual([['lights']]);
  // The label stays defined in the guide for a feature in early access later,
  // and says that none carries it now.
  expect(doc.info.description).toContain('### Experimental operations');
  expect(doc.info.description).toContain('No operation carries the label today.');
  expect(doc.info.description).not.toMatch(/light client \(experimental\)|\(experimental;/);
});

describe('add-ons', () => {
  const OPEN = ['beta', 'everyone'];
  const operations = (state) => Object.fromEntries(createValidator(build(state)).operations().map((o) => [o.operationId, o]));
  const ADDON_OPERATIONS = ['addToWishlist', 'changeAddOnBottle', 'checkWine', 'checkWines', 'drinkAddOnBottle', 'getAddOnInventory', 'getAddOnTaste', 'listAddOnCellars', 'listAddOnWishlist', 'placeAddOnBottle', 'tellAboutWine', 'whoAmIAddOn'];

  /** Where `now` is not `was` with more added: a key or an entry gone, a value changed, a text that does not begin with the old one. */
  const reworded = (was, now, path = '') => {
    if (typeof was === 'string' && typeof now === 'string') return now.startsWith(was) ? [] : [path];
    if (was === null || typeof was !== 'object') return Object.is(was, now) ? [] : [path];
    if (now === null || typeof now !== 'object') return [path];
    return Object.keys(was).flatMap((key) => reworded(was[key], now[key], `${path}/${key}`));
  };

  test('while they are off, no word of the document or of its page speaks of them', () => {
    const word = /add-?ons?\b|oauth/i;
    expect(JSON.stringify(build('off')).match(word)).toBeNull();
    expect(developersPageHtml({ siteUrl: SERVER, version: '9.9.9', addOns: 'off' }).match(word)).toBeNull();
    // Left out is off.
    expect(buildOpenApiDocument({ version: '9.9.9', serverUrl: SERVER })).toEqual(build('off'));
    expect(JSON.stringify(build('beta'))).toMatch(word);
  });

  test.each(OPEN)('%s: what a personal token is told keeps its words, with more after some of them', (state) => {
    // The guide gets a chapter in its middle.
    expect(reworded(build('off'), build(state))).toEqual(['/info/description']);
    const [was, now] = [operations('off'), operations(state)];
    expect(Object.keys(now).filter((id) => !was[id]).sort()).toEqual(ADDON_OPERATIONS);
    const changed = Object.keys(was).filter((id) => JSON.stringify(was[id].op) !== JSON.stringify(now[id].op));
    expect(changed.sort()).toEqual(['addBottle', 'revokeOwnToken']);
    for (const id of changed) {
      const { description, security, ...rest } = now[id].op;
      const { description: before, security: own, ...same } = was[id].op;
      expect(rest).toEqual(same);
      expect([security.length, security[0]]).toEqual([2, own[0]]);
      expect(Object.keys(security[1])).toEqual(['addOn']);
      expect(description.startsWith(`${before}\n\n`)).toBe(true);
    }
  });

  test('building one form leaves the others as they are', () => {
    const before = STATES.map((state) => JSON.stringify(build(state)));
    expect([...STATES].reverse().map((state) => JSON.stringify(build(state))).reverse()).toEqual(before);
  });

  test('in early access their operations are labelled experimental, and addBottle says it of its add-on half; later neither does', () => {
    const labelled = (state) => Object.values(operations(state)).filter((o) => /^\*\*Experimental:\*\*/.test(o.op.description || '')).map((o) => o.operationId).sort();
    expect(STATES.map(labelled)).toEqual([[], ADDON_OPERATIONS, []]);
    const half = (state) => operations(state).addBottle.op.description.split('**With an add-on\'s key**')[1];
    expect([/experimental/i.test(half('beta')), /experimental/i.test(half('everyone'))]).toEqual([true, false]);
    // Early access is what it is called for readers.
    for (const state of OPEN) expect(JSON.stringify(build(state)).match(/\bbeta\b/i)).toBeNull();
  });

  test('the sign-in offers the rights a builder can ask for, at this server\'s own addresses', () => {
    const { type, flows } = build('beta').components.securitySchemes.addOn;
    expect([type, Object.keys(flows)]).toEqual(['oauth2', ['authorizationCode']]);
    const { scopes, authorizationUrl, tokenUrl, refreshUrl } = flows.authorizationCode;
    expect(Object.keys(scopes)).toEqual([ADDON_BASE_SCOPE, ...REGISTRABLE_SCOPES]);
    const before = process.env.FRONTEND_URL;
    try {
      process.env.FRONTEND_URL = SERVER;
      const { authorization_endpoint: authorize, token_endpoint: token } = authServerMetadata();
      expect([authorizationUrl, tokenUrl, refreshUrl]).toEqual([authorize, token, token]);
    } finally {
      if (before === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = before;
    }
  });

  test('a label is told by the limits it is read to, and what is said of it stands apart from the wine', () => {
    const { WineCheckRequest, WineCheck } = build('beta').components.schemas;
    const { lines, barcode } = WineCheckRequest.properties.label.properties;
    for (const limit of [LABEL_LIMITS.lines, LABEL_LIMITS.lineChars, LABEL_LIMITS.words]) expect(lines.description).toMatch(new RegExp(`\\b${limit}\\b`));
    for (const code of barcode.examples) expect(normalizeBarcode(code)).toBe(code);
    // A back label sent at once turns nearly every sure answer into a list.
    expect(lines.description).toMatch(/Send the front alone first\. Only when that answer names no `wine`, send the front and the back together/);
    // MongoDB writes a slow search to a log of its own, so no more is promised than that the text is not kept.
    const { description } = operations('beta').checkWine.op;
    expect(description).toMatch(/Cellarion does not keep it/);
    expect(description).not.toMatch(/\blog\b/);
    // A label's score is not the identity's: a wrong wine can have all of it.
    expect(JSON.stringify(build('beta').components.schemas)).not.toMatch(/same identity/);
    // One has a right of its own, and only a label is answered with the other: a program without them may not wait for them.
    expect(Object.keys(WineCheck.properties)).toEqual([...WineCheck.required, 'similar', 'read']);
    expect(WineCheck.properties.candidates.description).toMatch(/can stand beside a `wine`/);
    const { examples } = operations('beta').checkWine.op.responses[200].content['application/json'];
    for (const [name, { value }] of Object.entries(examples)) expect([name, 'read' in value]).toEqual([name, name === 'label']);
  });

  test('the wishlist: the add tells nothing of it and says which call does, and the check says what an empty list of years means', () => {
    const { AddWishResponse, WineCheck, WishedWine } = build('beta').components.schemas;
    for (const text of [operations('beta').addToWishlist.op.description, AddWishResponse.properties.onWishlist.description]) expect(text).toMatch(/`wished`.*`wine_match`/);
    expect(operations('beta').checkWine.op.description).toMatch(/whether it is on their wishlist \(`wished`\)/);
    expect(build('beta').components.securitySchemes.addOn.flows.authorizationCode.scopes.wine_match).toMatch(/whether it is on their wishlist/);
    expect(WineCheck.properties.wished.oneOf).toEqual([{ type: 'null' }, { $ref: '#/components/schemas/WishedWine' }]);
    // By hand: another key would tell more of a wish than the member has allowed.
    expect([Object.keys(WishedWine.properties), WishedWine.required]).toEqual([['onWishlist', 'vintages'], ['onWishlist', 'vintages']]);
    expect(WishedWine.properties.vintages.description).toMatch(/An empty list beside `onWishlist: true` means that the wish names no year, or something that is not one year.+: say only that the wine is on the wishlist/);
    expect(WishedWine.properties.vintages.description).toMatch(/`NV` and `Unknown` are no year here/);
  });

  // The member reads on the consent screen that a wine goes to Cellarion when they send it, and a builder has to keep that.
  test('telling a wine: only when the member asks, answered without a word on who else did, with a photo as large as the call takes', () => {
    const { TellWineRequest, TellWineResponse } = build('beta').components.schemas;
    const { description, responses } = operations('beta').tellAboutWine.op;
    expect(description).toMatch(/\*\*Send it only when the member asks for it,\*\*/);
    expect(description).toMatch(/A wine check keeps nothing/);
    expect(TellWineResponse.properties.told.description).toMatch(/The answer is the same when the member told the wine before/);
    expect([Object.keys(TellWineResponse.properties), Object.keys(TellWineResponse.properties.wine.properties)]).toEqual([['told', 'wine'], ['name', 'producer']]);
    // routes/wineTell.mongo.test.js sends one of each size.
    expect(TellWineRequest.properties.photo.description).toMatch(/at most about 600 kB and 4096 x 4096 pixels.+The whole request can be 900 kB/);
    expect(responses[413].description).toMatch(/Make the photo smaller, to at most about 600 kB/);
    expect(responses[200]).toBeDefined();
    expect(description).toMatch(/Show it, and do not say that the wine was told/);
    expect(Object.keys(responses[200].content['application/json'].examples)).toEqual(['known', 'close']);
  });

  // On such a server it is neither the wine nor the moment, and asking again never helps.
  test('a missing closeness is explained for a server with few members too', () => {
    const { missing } = build('beta').components.schemas.WineFit.properties;
    expect(missing.description.match(/^- `not_available`: .*$/m)[0]).toMatch(/this server has too few wines of other members/);
  });

  test('a code that is named to them is one the server knows', () => {
    const named = new Set(JSON.stringify({ paths: build('beta').paths, components: build('beta').components })
      .match(/\b(?:addon|cellar|label|wine|wishlist)_(?:\w+_)?(?:missing|refused|limit|found|invalid)\b/g));
    expect(named.size).toBeGreaterThan(5);
    expect([...named].filter((code) => !(code in ERROR_CODES))).toEqual([]);
  });

  test('the page for crawlers names the right beside the scope', () => {
    const html = developersPageHtml({ siteUrl: SERVER, version: '9.9.9', addOns: 'beta' });
    const needs = (id) => html.match(new RegExp(`<article id="${id}">[\\s\\S]*?</h3>\\s*<p>(.*?)</p>`))[1];
    expect(['whoAmIAddOn', 'checkWine', 'addBottle', 'revokeOwnToken', 'addBottles', 'getHealth'].map(needs)).toEqual([
      'Add-on right: identity', 'Add-on right: wine_match', 'Token scope: write. Add-on right: bottles_add',
      'Any personal API token. Any add-on&#39;s key', 'Token scope: write', 'No token needed',
    ]);
    // The first of several examples.
    expect(html).toContain('&quot;percentile&quot;: 85');
  });
});
