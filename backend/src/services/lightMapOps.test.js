/**
 * services/lightMapOps — a rack's light map and the steps that set it up.
 *
 * WHY THIS TEST EXISTS:
 * The server, never the browser, turns a rack's rows into the places a map
 * stores, so the places must be the rack's own numbering: on a 7 × 7 grid
 * whose strip snakes up from the bottom left, three marked rows give every
 * place its LED, three apart, place 1 top left. Every member reads a map;
 * only the owner of a controller placed in the cellar sets one up, and a
 * map another member's controller still lights is theirs alone. A map whose
 * rack changed shape is stale and lights nothing until it is saved again;
 * neither does one whose controller left the cellar, and such a map names no
 * device and says nothing of its connection. A member who is removed or made
 * a viewer loses their maps in the cellar. A set-up step lights
 * only a connected controller. Racks the set-up cannot number yet are
 * refused with a code. Each refusal a person can meet carries its code;
 * saving and removing write their audit rows, the steps write none.
 *
 * The models and the in-memory light store are fakes; the mapping sums and
 * the rack numbering (utils/lightMapping, utils/rackLightRows) are real.
 */

jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() } }));
jest.mock('./lightBus', () => ({ isConnected: jest.fn(), setFrame: jest.fn() }));
jest.mock('../models/Rack', () => ({ findOne: jest.fn(), find: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findOne: jest.fn() }));
jest.mock('../models/LightController', () => ({ findOne: jest.fn(), findById: jest.fn(), exists: jest.fn() }));
jest.mock('../models/RackLightMap', () => ({
  findOne: jest.fn(), findOneAndUpdate: jest.fn(), deleteOne: jest.fn(), find: jest.fn(), deleteMany: jest.fn(),
}));

const Rack = require('../models/Rack');
const Cellar = require('../models/Cellar');
const LightController = require('../models/LightController');
const RackLightMap = require('../models/RackLightMap');
const { logAudit } = require('./audit');
const lightBus = require('./lightBus');
const { ledsForPlace } = require('../utils/lightMapping');
const {
  getLightMap, saveLightMap, removeLightMap, suggestLightRows, probeLights, removeMapsOfController, mapState,
} = require('./lightMapOps');

const id = (n) => n.toString(16).padStart(24, '0');
const OWNER = id(1); const EDITOR = id(2); const VIEWER = id(3); const STRANGER = id(4);
const CELLAR = id(10); const OTHER_CELLAR = id(11);
const RACK = id(20);
const OWNER_LC = id(30); const EDITOR_LC = id(31); const AWAY_LC = id(32);
const REQ = { ip: '203.0.113.7' };

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));

// ── Fakes ────────────────────────────────────────────────────────────────
let rack;
let cellarDoc;
let controllers;
let maps;
let otherRacks; // racks beside `rack` that other maps light

const bottle = (n, name, vintage) => ({ _id: id(100 + n), vintage, wineDefinition: { name, producer: 'Made-up Estate' } });
function sevenBySeven(over = {}) {
  return {
    _id: RACK, cellar: CELLAR, name: 'Rack A', type: 'grid', rows: 7, cols: 7, isModular: false,
    typeConfig: { hexFlip: false, hexEqualRows: false }, renumberedAt: undefined, deletedAt: null,
    disabledPositions: [9],
    slots: [
      { position: 1, bottle: bottle(1, 'Clos Imaginaire', '2015') },
      { position: 8, bottle: bottle(2, 'Domaine Fictif', '2019') },
      { position: 43, bottle: { _id: id(103), vintage: 'NV', wineDefinition: null, pendingWineRequest: { wineName: 'Cuvée en attente', producer: 'Maison Inventée' } } },
    ],
    populate: jest.fn(async function populate() { return this; }),
    ...over,
  };
}
const controller = (_id, user, cellar, outputs = [{ leds: 145, kind: 'rgb' }]) => ({ _id, user, cellar, name: `Lights ${_id.slice(-2)}`, outputs });
const query = (value) => { const q = { select: () => q, lean: async () => clone(value) }; return q; };

beforeEach(() => {
  jest.clearAllMocks();
  rack = sevenBySeven();
  cellarDoc = {
    _id: CELLAR, user: OWNER, deletedAt: null,
    members: [{ user: EDITOR, role: 'editor' }, { user: VIEWER, role: 'viewer' }],
  };
  controllers = [
    controller(OWNER_LC, OWNER, CELLAR),
    controller(EDITOR_LC, EDITOR, CELLAR),
    controller(AWAY_LC, OWNER, OTHER_CELLAR),
  ];
  maps = new Map();
  otherRacks = [];

  Rack.findOne.mockImplementation(async (f) => (rack && String(f._id) === String(rack._id) && !rack.deletedAt ? rack : null));
  Cellar.findOne.mockImplementation(async (f) => (cellarDoc && String(f._id) === String(cellarDoc._id) && !cellarDoc.deletedAt ? cellarDoc : null));
  LightController.findOne.mockImplementation(async (f) => controllers.find((c) => c._id === String(f._id) && c.user === String(f.user)) || null);
  LightController.findById.mockImplementation((cid) => query(controllers.find((c) => c._id === String(cid)) || null));
  LightController.exists.mockImplementation(async (f) => (controllers.some((c) => c._id === String(f._id) && String(c.cellar) === String(f.cellar)) ? { _id: f._id } : null));
  RackLightMap.findOne.mockImplementation((f) => query(maps.get(String(f.rack)) || null));
  RackLightMap.find.mockImplementation((f) => query([...maps.values()]
    .filter((m) => String(m.controller) === String(f.controller) && String(m.rack) !== String(f.rack.$ne)
      && (f.cellar === undefined || String(m.cellar) === String(f.cellar)))));
  Rack.find.mockImplementation((f) => query(otherRacks.filter((r) => f._id.$in.map(String).includes(String(r._id)) && !r.deletedAt
    && (f.cellar === undefined || String(r.cellar) === String(f.cellar)))));
  RackLightMap.findOneAndUpdate.mockImplementation(async (f, update) => {
    const doc = { _id: `map-${f.rack}`, rack: String(f.rack), ...(maps.get(String(f.rack)) || {}), ...clone(update.$set), updatedAt: new Date('2026-02-01T10:00:00.000Z') };
    maps.set(String(f.rack), doc);
    return { toObject: () => clone(doc) };
  });
  RackLightMap.deleteOne.mockImplementation(async (f) => {
    for (const [key, doc] of maps) if (doc._id === f._id) maps.delete(key);
    return { deletedCount: 1 };
  });
  lightBus.isConnected.mockReturnValue(true);
  lightBus.setFrame.mockImplementation((cid, { layers, ttlS }) => ({ frame: { rev: 1, ttl: ttlS, layers } }));
});

// The strip starts behind the bottom row and snakes upward.
const MARKED = [{ row: 1, ledFirst: 125, ledLast: 143 }, { row: 2, ledFirst: 122, ledLast: 104 }, { row: 7, ledFirst: 1, ledLast: 19 }];
const draftFrom = (rows, over = {}) => ({ controllerId: OWNER_LC, output: 0, rows, ledsPerPlace: 1, nudges: [], ...over });
async function savedSnake(over = {}) {
  const { rows } = await suggestLightRows({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, marked: MARKED });
  const draft = draftFrom(rows.map(({ row, ledFirst, ledLast }) => ({ row, ledFirst, ledLast })), over);
  return { draft, result: await saveLightMap({ req: REQ }, OWNER, RACK, draft) };
}
const codeOf = (result) => result.error && [result.error.status, result.error.code];

describe('the 7 × 7 grid whose strip snakes up from the bottom left', () => {
  test('rows 1, 2 and 7 marked: every row guessed, the strip turning at each row', async () => {
    const result = await suggestLightRows({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, marked: MARKED });
    expect(result.alternates).toBe(true);
    expect(result.warnings).toEqual([]);
    expect(result.rows.map((r) => [r.row, r.ledFirst, r.ledLast, r.marked])).toEqual([
      [1, 125, 143, true], [2, 122, 104, true], [3, 83, 101, false], [4, 81, 63, false],
      [5, 42, 60, false], [6, 40, 22, false], [7, 1, 19, true],
    ]);
    // A guess changes nothing and writes no audit row.
    expect(RackLightMap.findOneAndUpdate).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('saved with one LED for each place: the server builds the places, two or three LEDs apart, place 1 at LED 126', async () => {
    const { result } = await savedSnake();
    expect(result.error).toBeUndefined();

    const stored = maps.get(RACK);
    expect(stored.runs).toHaveLength(7);
    expect(stored.runs[0].places).toEqual([[1], [2], [3], [4], [5], [6], [7]]);
    expect(stored.runs[6].places).toEqual([[43], [44], [45], [46], [47], [48], [49]]);
    expect(stored).toMatchObject({ cellar: CELLAR, controller: OWNER_LC, user: OWNER, ledsPerPlace: 1, nudges: [] });
    expect(stored.shape).toEqual({ type: 'grid', rows: 7, cols: 7, isModular: false, renumberedAt: null, config: '{"doubleHeightRows":[]}' });

    const ledOf = (place) => ledsForPlace(stored, place, [145]);
    expect(ledOf(1)).toEqual({ output: 0, first: 126, count: 1, behind: false });
    expect(ledOf(8)).toEqual({ output: 0, first: 120, count: 1, behind: false });
    expect(ledOf(43)).toEqual({ output: 0, first: 2, count: 1, behind: false });
    for (let row = 0; row < 7; row++) {
      for (let col = 1; col < 7; col++) {
        const place = row * 7 + col + 1;
        const gap = Math.abs(ledOf(place).first - ledOf(place - 1).first);
        expect([place, gap === 2 || gap === 3]).toEqual([place, true]);
      }
    }
    // No two places share an LED anywhere on the strip.
    const all = Array.from({ length: 49 }, (_, i) => ledOf(i + 1).first);
    expect(new Set(all).size).toBe(49);
  });

  test('the answer fills the set-up table again: the rows, the bottles by place, the controller', async () => {
    const { result } = await savedSnake();
    expect(result.map.rows.map((r) => [r.row, r.ledFirst, r.ledLast])).toEqual([
      [1, 125, 143], [2, 122, 104], [3, 83, 101], [4, 81, 63], [5, 42, 60], [6, 40, 22], [7, 1, 19],
    ]);
    expect(result.map.controller).toEqual({ id: OWNER_LC, name: 'Lights 1e', connected: true, mine: true, here: true });
    expect(result).toMatchObject({ supported: true, stale: false, usable: true, disabled: [9] });
    expect(result.layout.rows[0]).toEqual({ row: 1, places: [1, 2, 3, 4, 5, 6, 7] });
    expect(result.bottles).toEqual([
      { place: 1, id: id(101), name: 'Clos Imaginaire', producer: 'Made-up Estate', vintage: '2015' },
      { place: 8, id: id(102), name: 'Domaine Fictif', producer: 'Made-up Estate', vintage: '2019' },
      { place: 43, id: id(103), name: 'Cuvée en attente', producer: 'Maison Inventée', vintage: 'NV' },
    ]);
  });

  test('the walk-through lights a place of the draft for a minute: place 8 is LED 120, nudged one along', async () => {
    const { rows } = await suggestLightRows({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, marked: MARKED });
    const draft = draftFrom(rows.map(({ row, ledFirst, ledLast }) => ({ row, ledFirst, ledLast })), { nudges: [{ place: 8, by: 1 }] });

    const result = await probeLights({ req: REQ }, OWNER, RACK, { draft, place: 8 });

    expect(result.leds).toEqual({ output: 0, first: 121, count: 1 });
    expect(lightBus.setFrame).toHaveBeenCalledWith(OWNER_LC, {
      layers: [{ color: '00FF40', effect: 'steady', level: 60, leds: [[0, 121, 1]] }], ttlS: 60,
    });
    // Nothing is stored by a step.
    expect(maps.size).toBe(0);
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('a nudge of size alone is kept, saved and answered; one that moves and widens nothing is dropped', async () => {
    const { rows } = await suggestLightRows({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, marked: MARKED });
    const draft = draftFrom(rows.map(({ row, ledFirst, ledLast }) => ({ row, ledFirst, ledLast })), {
      nudges: [{ place: 1, by: 0, size: 1 }, { place: 2, by: -1 }, { place: 3, by: 0, size: 0 }, { place: 4, by: 0 }],
    });
    const result = await saveLightMap({ req: REQ }, OWNER, RACK, draft);
    expect(result.error).toBeUndefined();
    const expected = [{ place: 1, by: 0, size: 1 }, { place: 2, by: -1 }];
    expect(maps.get(RACK).nudges).toEqual(expected);
    expect(result.map.nudges).toEqual(expected);
  });

  test('saving audits it, with the caller named when it names itself', async () => {
    await savedSnake();
    expect(logAudit).toHaveBeenCalledWith(REQ, 'lights.map.saved', { type: 'rack', id: RACK, cellarId: CELLAR },
      { controller: OWNER_LC, rows: 7, ledsPerPlace: 1, nudges: 0, replaced: false });
    logAudit.mockClear();
    await saveLightMap({ req: REQ, via: 'mcp' }, OWNER, RACK, draftFrom(MARKED));
    expect(logAudit.mock.calls[0][3]).toEqual({ via: 'mcp', controller: OWNER_LC, rows: 3, ledsPerPlace: 1, nudges: 0, replaced: true });
  });

  test('rows left out light nothing; a map of the three marked rows is a map', async () => {
    const result = await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED));
    expect(result.error).toBeUndefined();
    const stored = maps.get(RACK);
    expect(stored.runs.map((r) => r.places[0][0])).toEqual([1, 8, 43]);
    expect(ledsForPlace(stored, 15, [145])).toBeNull();
  });
});

describe('who may', () => {
  test('any member reads the map, a viewer too', async () => {
    await savedSnake();
    const result = await getLightMap({ req: REQ }, VIEWER, RACK);
    expect(result.error).toBeUndefined();
    expect(result.map.controller).toMatchObject({ id: OWNER_LC, mine: false, here: true });
  });

  test.each([
    ['someone who is no member', STRANGER, RACK],
    ['a rack id that is not one', OWNER, 'not-an-id'],
    ['a rack that does not exist', OWNER, id(99)],
  ])('%s: rack not found, nothing told', async (_, user, rackId) => {
    expect(codeOf(await getLightMap({ req: REQ }, user, rackId))).toEqual([404, 'rack_not_found']);
    expect(codeOf(await saveLightMap({ req: REQ }, user, rackId, draftFrom(MARKED)))).toEqual([404, 'rack_not_found']);
  });

  test('a rack in the trash, or a cellar in the trash, reads as not found and is never used', async () => {
    rack.deletedAt = new Date();
    expect(codeOf(await getLightMap({ req: REQ }, OWNER, RACK))).toEqual([404, 'rack_not_found']);
    rack.deletedAt = null;
    cellarDoc.deletedAt = new Date();
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, led: 3 }))).toEqual([404, 'rack_not_found']);
    expect(lightBus.setFrame).not.toHaveBeenCalled();
  });

  test('a viewer cannot set up, guess, light or remove', async () => {
    expect(codeOf(await saveLightMap({ req: REQ }, VIEWER, RACK, draftFrom(MARKED)))).toEqual([403, 'lights_map_edit_denied']);
    expect(codeOf(await suggestLightRows({ req: REQ }, VIEWER, RACK, { controllerId: OWNER_LC, marked: MARKED }))).toEqual([403, 'lights_map_edit_denied']);
    expect(codeOf(await probeLights({ req: REQ }, VIEWER, RACK, { controllerId: OWNER_LC, led: 3 }))).toEqual([403, 'lights_map_edit_denied']);
    expect(codeOf(await removeLightMap({ req: REQ }, VIEWER, RACK))).toEqual([403, 'lights_map_edit_denied']);
  });

  test('an editor sets up the rack with their own controller placed in the cellar', async () => {
    const result = await saveLightMap({ req: REQ }, EDITOR, RACK, draftFrom(MARKED, { controllerId: EDITOR_LC }));
    expect(result.error).toBeUndefined();
    expect(maps.get(RACK)).toMatchObject({ controller: EDITOR_LC, user: EDITOR });
  });

  test('only the owner of a controller uses it: another member\'s controller is not found', async () => {
    const draft = draftFrom(MARKED, { controllerId: OWNER_LC });
    expect(codeOf(await saveLightMap({ req: REQ }, EDITOR, RACK, draft))).toEqual([404, 'lights_controller_not_found']);
    expect(codeOf(await probeLights({ req: REQ }, EDITOR, RACK, { controllerId: OWNER_LC, led: 3 }))).toEqual([404, 'lights_controller_not_found']);
    expect(codeOf(await suggestLightRows({ req: REQ }, EDITOR, RACK, { controllerId: OWNER_LC, marked: MARKED }))).toEqual([404, 'lights_controller_not_found']);
  });

  test('a controller placed in another cellar, or in none, is refused with its code', async () => {
    expect(codeOf(await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED, { controllerId: AWAY_LC })))).toEqual([409, 'lights_controller_not_here']);
    controllers[2].cellar = null;
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, { controllerId: AWAY_LC, led: 3 }))).toEqual([409, 'lights_controller_not_here']);
    expect(maps.size).toBe(0);
  });

  test('a map another member\'s controller still lights is theirs: not replaced, not removed', async () => {
    await saveLightMap({ req: REQ }, EDITOR, RACK, draftFrom(MARKED, { controllerId: EDITOR_LC }));
    logAudit.mockClear();
    expect(codeOf(await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED)))).toEqual([403, 'lights_map_not_yours']);
    expect(codeOf(await removeLightMap({ req: REQ }, OWNER, RACK))).toEqual([403, 'lights_map_not_yours']);
    expect(maps.get(RACK).controller).toBe(EDITOR_LC);
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('once that controller has left the cellar, its map lights nothing, and any owner or editor may replace or remove it', async () => {
    await saveLightMap({ req: REQ }, EDITOR, RACK, draftFrom(MARKED, { controllerId: EDITOR_LC }));
    controllers[1].cellar = null; // detached when the editor lost the cellar

    const read = await getLightMap({ req: REQ }, OWNER, RACK);
    expect(read).toMatchObject({ stale: false, usable: false });
    expect(read.map.controller).toMatchObject({ id: EDITOR_LC, mine: false, here: false });

    expect((await removeLightMap({ req: REQ }, OWNER, RACK)).error).toBeUndefined();
    expect(maps.size).toBe(0);
    await saveLightMap({ req: REQ }, EDITOR, RACK, draftFrom(MARKED, { controllerId: EDITOR_LC })); // refused: not here
    expect(maps.size).toBe(0);
  });

  test('a map lights, blocks and names its device only while its maker may edit the cellar, even with the controller still placed', async () => {
    const editorIs = (role) => { cellarDoc.members = [...(role ? [{ user: EDITOR, role }] : []), { user: VIEWER, role: 'viewer' }]; };
    for (const role of ['viewer', null]) { // made a viewer, or removed; the controller was never detached
      editorIs('editor');
      maps.clear();
      await saveLightMap({ req: REQ }, EDITOR, RACK, draftFrom(MARKED, { controllerId: EDITOR_LC }));
      editorIs(role);
      const read = await getLightMap({ req: REQ }, OWNER, RACK);
      expect(read).toMatchObject({ usable: false });
      expect(read.map.controller).toEqual({ id: EDITOR_LC, mine: false, here: false });
      expect((await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED))).error).toBeUndefined();
      expect(maps.get(RACK).controller).toBe(OWNER_LC);
    }
    // Made an editor again: their map, kept, lights again.
    editorIs('editor');
    maps.clear();
    await saveLightMap({ req: REQ }, EDITOR, RACK, draftFrom(MARKED, { controllerId: EDITOR_LC }));
    editorIs('viewer');
    expect(await getLightMap({ req: REQ }, OWNER, RACK)).toMatchObject({ usable: false });
    editorIs('editor');
    const back = await getLightMap({ req: REQ }, OWNER, RACK);
    expect(back).toMatchObject({ usable: true });
    expect(back.map.controller).toMatchObject({ id: EDITOR_LC, here: true });
  });

  test('a map whose controller left the cellar names no device and says nothing of its connection, to any member', async () => {
    await saveLightMap({ req: REQ }, EDITOR, RACK, draftFrom(MARKED, { controllerId: EDITOR_LC }));
    controllers[1].cellar = OTHER_CELLAR; // moved to a cellar of its own, where it is connected
    lightBus.isConnected.mockClear();
    for (const user of [OWNER, VIEWER, EDITOR]) {
      const read = await getLightMap({ req: REQ }, user, RACK);
      expect([user, read.map.controller]).toEqual([user, { id: EDITOR_LC, mine: user === EDITOR, here: false }]);
      expect(read.usable).toBe(false);
    }
    // Asked only for a controller placed here: whether it is connected elsewhere is not this cellar's.
    expect(lightBus.isConnected).not.toHaveBeenCalledWith(EDITOR_LC);
  });
});

describe('a member who may no longer set up lights in the cellar', () => {
  test('their light maps there go, one audit row each, saying why; others\' and other cellars\' stay', async () => {
    const stored = [
      { _id: 'm1', rack: RACK, cellar: CELLAR, controller: EDITOR_LC, user: EDITOR },
      { _id: 'm2', rack: id(21), cellar: CELLAR, controller: EDITOR_LC, user: EDITOR },
      { _id: 'm3', rack: id(22), cellar: CELLAR, controller: OWNER_LC, user: OWNER },
      { _id: 'm4', rack: id(23), cellar: OTHER_CELLAR, controller: EDITOR_LC, user: EDITOR },
    ];
    RackLightMap.find.mockImplementation((f) => query(stored.filter((m) => m.cellar === String(f.cellar) && m.user === String(f.user))));
    RackLightMap.deleteMany.mockResolvedValue({ deletedCount: 2 });
    const { removeMapsOfMember } = require('./lightMapOps');

    expect(await removeMapsOfMember({ req: REQ }, CELLAR, EDITOR)).toBe(2);

    expect(RackLightMap.find).toHaveBeenCalledWith({ cellar: CELLAR, user: EDITOR });
    expect(RackLightMap.deleteMany).toHaveBeenCalledWith({ _id: { $in: ['m1', 'm2'] } });
    expect(logAudit.mock.calls.map((c) => [c[1], c[2], c[3]])).toEqual([
      ['lights.map.removed', { type: 'rack', id: RACK, cellarId: CELLAR }, { controller: EDITOR_LC, reason: 'member_removed' }],
      ['lights.map.removed', { type: 'rack', id: id(21), cellarId: CELLAR }, { controller: EDITOR_LC, reason: 'member_removed' }],
    ]);
  });

  test('a member with no maps there: nothing removed, nothing audited', async () => {
    RackLightMap.find.mockImplementation(() => query([]));
    const { removeMapsOfMember } = require('./lightMapOps');
    expect(await removeMapsOfMember({ req: REQ, via: 'mcp' }, CELLAR, VIEWER)).toBe(0);
    expect(RackLightMap.deleteMany).not.toHaveBeenCalled();
    expect(logAudit).not.toHaveBeenCalled();
  });
});

describe('racks the set-up cannot number yet', () => {
  test.each([
    ['a hex rack', { type: 'hex' }],
    ['a wall', { type: 'wall', typeConfig: { boxes: [] } }],
    ['a modular rack', { isModular: true, modules: [{ type: 'grid', rows: 2, cols: 2 }] }],
    ['a cabinet', { type: 'cabinet', typeConfig: { shelfRows: [1, 1, 1, 1, 1, 1, 1] } }],
    ['a shelf with two bottles in a cell', { type: 'shelf', typeConfig: { bottlesPerCell: 2 } }],
  ])('%s: setting up is refused with a code; reading says so', async (_, change) => {
    Object.assign(rack, change);
    expect(codeOf(await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED)))).toEqual([409, 'lights_rack_not_supported']);
    expect(codeOf(await suggestLightRows({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, marked: MARKED }))).toEqual([409, 'lights_rack_not_supported']);
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, led: 3 }))).toEqual([409, 'lights_rack_not_supported']);
    const read = await getLightMap({ req: REQ }, OWNER, RACK);
    expect(read).toMatchObject({ supported: false, layout: null, map: null });
    expect(lightBus.setFrame).not.toHaveBeenCalled();
  });

  test('a shelf of single bottles numbers like a grid and is set up the same way', async () => {
    Object.assign(rack, { type: 'shelf', typeConfig: { bottlesPerCell: 1 } });
    expect((await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED))).error).toBeUndefined();
    expect(maps.get(RACK).shape).toMatchObject({ type: 'shelf', config: '{"backCols":0,"bottlesPerCell":1}' });
  });
});

describe('a rack that changed since its lights were set up', () => {
  test.each([
    ['resized', (r) => { r.rows = 8; }],
    ['another type', (r) => { r.type = 'shelf'; }],
    ['renumbered', (r) => { r.renumberedAt = new Date('2026-03-01T00:00:00.000Z'); }],
    ['a double-height row added', (r) => { r.typeConfig = { doubleHeightRows: [3] }; }],
  ])('%s: the map is stale and lights nothing; its places are kept as stored', async (_, change) => {
    await savedSnake();
    const before = clone(maps.get(RACK).runs);
    change(rack);
    const read = await getLightMap({ req: REQ }, OWNER, RACK);
    expect(read).toMatchObject({ stale: true, usable: false });
    expect(maps.get(RACK).runs).toEqual(before);
    // The rows are read in the shape the map was saved in.
    expect(read.map.rows[1]).toEqual({ row: 2, ledFirst: 122, ledLast: 104 });
  });

  test('saving again takes the new shape, and the map is in use again', async () => {
    await savedSnake();
    rack.rows = 8;
    const result = await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED));
    expect(result).toMatchObject({ stale: false, usable: true });
    expect(maps.get(RACK).shape.rows).toBe(8);
  });

  test('a rename, a zone or a place marked unusable changes nothing', async () => {
    await savedSnake();
    Object.assign(rack, { name: 'Rack A, left', zones: [{ name: 'Reds', positions: [1, 2] }], disabledPositions: [9, 10] });
    expect(await getLightMap({ req: REQ }, OWNER, RACK)).toMatchObject({ stale: false, usable: true });
  });

  test('mapState names why a map lights nothing', () => {
    const map = { rack: RACK, cellar: CELLAR, controller: OWNER_LC, shape: { type: 'grid', rows: 7, cols: 7, isModular: false, renumberedAt: null, config: '{"doubleHeightRows":[]}' } };
    const here = { _id: OWNER_LC, cellar: CELLAR, user: OWNER };
    expect(mapState(null, rack, here, cellarDoc)).toBe('none');
    expect(mapState(map, rack, here, cellarDoc)).toBe('usable');
    expect(mapState(map, { ...rack, deletedAt: new Date() }, here, cellarDoc)).toBe('rack_gone');
    expect(mapState(map, rack, { ...here, cellar: null }, cellarDoc)).toBe('controller_away');
    expect(mapState(map, rack, null, cellarDoc)).toBe('controller_away');
    expect(mapState(map, { ...rack, cols: 6 }, here, cellarDoc)).toBe('stale');
    // Placed by someone who may no longer edit the cellar, or without the cellar to tell.
    expect(mapState(map, rack, { ...here, user: VIEWER }, cellarDoc)).toBe('controller_away');
    expect(mapState(map, rack, { ...here, user: STRANGER }, cellarDoc)).toBe('controller_away');
    expect(mapState(map, rack, here, null)).toBe('controller_away');
    expect(mapState(map, rack, here, { ...cellarDoc, _id: OTHER_CELLAR })).toBe('controller_away');
  });
});

describe('a map that does not fit is refused in the rack\'s rows', () => {
  test('a row past the end of the strip the controller reported', async () => {
    const draft = draftFrom([{ row: 1, ledFirst: 130, ledLast: 148 }]);
    expect(await saveLightMap({ req: REQ }, OWNER, RACK, draft)).toEqual({ error: {
      status: 400, code: 'lights_map_past_strip', row: 1, count: 145,
      message: 'Row 1 goes past the end of the strip, which has 145 LEDs.',
    } });
  });

  test('a controller that has reported no strip is checked against no length', async () => {
    controllers[0].outputs = [];
    const draft = draftFrom([{ row: 1, ledFirst: 1000, ledLast: 1018 }]);
    expect((await saveLightMap({ req: REQ }, OWNER, RACK, draft)).error).toBeUndefined();
  });

  test('two rows on the same LEDs', async () => {
    const draft = draftFrom([{ row: 1, ledFirst: 125, ledLast: 143 }, { row: 3, ledFirst: 140, ledLast: 122 }]);
    expect(codeOf(await saveLightMap({ req: REQ }, OWNER, RACK, draft))).toEqual([400, 'lights_map_rows_overlap']);
    expect((await saveLightMap({ req: REQ }, OWNER, RACK, draft)).error).toMatchObject({ row: 1, otherRow: 3 });
  });

  test('a row with fewer LEDs than places, and a row on one LED', async () => {
    expect((await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom([{ row: 4, ledFirst: 10, ledLast: 13 }]))).error)
      .toMatchObject({ status: 400, code: 'lights_map_row_too_short', row: 4 });
    expect(codeOf(await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom([{ row: 4, ledFirst: 10, ledLast: 10 }]))))
      .toEqual([400, 'lights_map_row_too_short']);
  });

  test.each([
    ['no rows', { rows: [] }],
    ['a row the rack does not have', { rows: [{ row: 8, ledFirst: 0, ledLast: 18 }] }],
    ['a row given twice', { rows: [MARKED[0], MARKED[0]] }],
    ['an LED that is not one', { rows: [{ row: 1, ledFirst: -1, ledLast: 18 }] }],
    ['LEDs for each bottle that are not 1 to 4', { ledsPerPlace: 5 }],
    ['a nudge too far', { nudges: [{ place: 1, by: 21 }] }],
    ['a nudge that widens too far', { nudges: [{ place: 1, by: 0, size: 4 }] }],
    ['a nudge size that is not a whole number', { nudges: [{ place: 1, by: 0, size: 0.5 }] }],
    ['a nudge of a place no given row holds', { nudges: [{ place: 15, by: 1 }] }],
    ['a strip the controller does not have', { output: 1 }],
  ])('%s: the map is invalid, with the problems for developers', async (_, change) => {
    const result = await saveLightMap({ req: REQ }, OWNER, RACK, { ...draftFrom(MARKED), ...change });
    expect(codeOf(result)).toEqual([400, 'lights_map_invalid']);
    expect(result.error.problems.length).toBeGreaterThan(0);
    expect(maps.size).toBe(0);
  });

  test('a nudge of 0 is dropped; ledsPerPlace null is the automatic share', async () => {
    await saveLightMap({ req: REQ }, OWNER, RACK, draftFrom(MARKED, { ledsPerPlace: null, nudges: [{ place: 1, by: 0 }, { place: 2, by: -1 }] }));
    expect(maps.get(RACK)).toMatchObject({ ledsPerPlace: null, nudges: [{ place: 2, by: -1 }] });
  });

  test('LEDs for each bottle left out: one', async () => {
    const { ledsPerPlace, ...draft } = draftFrom(MARKED);
    expect(ledsPerPlace).toBe(1);
    await saveLightMap({ req: REQ }, OWNER, RACK, draft);
    expect(maps.get(RACK).ledsPerPlace).toBe(1);
  });
});

describe('the guess', () => {
  test('needs rows 1 and 2 marked', async () => {
    expect(codeOf(await suggestLightRows({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, marked: [MARKED[0], MARKED[2]] })))
      .toEqual([400, 'lights_suggest_needs_rows']);
  });

  test('warns when a guessed row would run past the end of the strip', async () => {
    controllers[0].outputs = [{ leds: 130, kind: 'rgb' }];
    const result = await suggestLightRows({ req: REQ }, OWNER, RACK, {
      controllerId: OWNER_LC, marked: [{ row: 1, ledFirst: 1, ledLast: 19 }, { row: 2, ledFirst: 40, ledLast: 22 }],
    });
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'past_last_led', count: 130 })]);
  });

  test('a marked row the rack does not have is invalid', async () => {
    expect(codeOf(await suggestLightRows({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, marked: [...MARKED, { row: 9, ledFirst: 0, ledLast: 1 }] })))
      .toEqual([400, 'lights_map_invalid']);
  });
});

describe('a set-up step lights only a connected controller', () => {
  test('the slider lights one white LED for a minute', async () => {
    const result = await probeLights({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, led: 60 });
    expect(result.frame.layers).toEqual([{ color: 'FFFFFF', effect: 'steady', level: 60, leds: [[0, 60, 1]] }]);
    expect(lightBus.setFrame).toHaveBeenCalledWith(OWNER_LC, expect.objectContaining({ ttlS: 60 }));
    expect(logAudit).not.toHaveBeenCalled();
  });

  test('a colour and a few LEDs may be asked for; the last LED of the strip is the end', async () => {
    await probeLights({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, led: 143, count: 5, color: 'ff0000' });
    expect(lightBus.setFrame.mock.calls[0][1].layers[0]).toMatchObject({ color: 'FF0000', leds: [[0, 143, 2]] });
  });

  test('not connected → 409 with its code, nothing sent', async () => {
    lightBus.isConnected.mockReturnValue(false);
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, led: 3 }))).toEqual([409, 'lights_controller_not_connected']);
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, { draft: draftFrom(MARKED), place: 1 }))).toEqual([409, 'lights_controller_not_connected']);
    expect(lightBus.isConnected).toHaveBeenCalledWith(OWNER_LC);
    expect(lightBus.setFrame).not.toHaveBeenCalled();
  });

  test('an LED past the end of the strip → 400 naming the last one', async () => {
    expect((await probeLights({ req: REQ }, OWNER, RACK, { controllerId: OWNER_LC, led: 145 })).error)
      .toMatchObject({ status: 400, code: 'lights_probe_led_invalid', max: 144 });
    expect(lightBus.setFrame).not.toHaveBeenCalled();
  });

  test('a place in no marked row → 400 naming the place', async () => {
    expect((await probeLights({ req: REQ }, OWNER, RACK, { draft: draftFrom(MARKED), place: 15 })).error)
      .toMatchObject({ status: 400, code: 'lights_probe_place_not_mapped', place: 15 });
  });

  test('with no strip reported, a place of a long "Automatic" row or nudged past the end lights what a frame may carry, never a 500', async () => {
    const { validateFrame, LIMITS } = require('../utils/lightFrames');
    controllers[0].outputs = [];
    const long = draftFrom([{ row: 1, ledFirst: 0, ledLast: LIMITS.leds - 1 }], { ledsPerPlace: null });
    const result = await probeLights({ req: REQ }, OWNER, RACK, { draft: long, place: 7 });
    expect(result.error).toBeUndefined();
    expect(result.leds.first + result.leds.count).toBeLessThanOrEqual(LIMITS.leds);
    expect(validateFrame({ ttl: 60, layers: lightBus.setFrame.mock.calls[0][1].layers })).toEqual([]);
    // Saved, the same map is accepted, and lights the same LEDs.
    expect((await saveLightMap({ req: REQ }, OWNER, RACK, long)).error).toBeUndefined();

    lightBus.setFrame.mockClear();
    const nudged = draftFrom([{ row: 1, ledFirst: LIMITS.leds - 8, ledLast: LIMITS.leds - 1 }], { nudges: [{ place: 7, by: 20 }] });
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, { draft: nudged, place: 7 }))).toEqual([400, 'lights_probe_place_not_mapped']);
    expect(lightBus.setFrame).not.toHaveBeenCalled();
  });

  test('a draft that does not fit is refused as saving it would be', async () => {
    const draft = draftFrom([{ row: 1, ledFirst: 130, ledLast: 150 }]);
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, { draft, place: 1 }))).toEqual([400, 'lights_map_past_strip']);
  });

  test.each([
    ['no LED', { controllerId: OWNER_LC }],
    ['too many LEDs', { controllerId: OWNER_LC, led: 3, count: 11 }],
    ['a colour that is not one', { controllerId: OWNER_LC, led: 3, color: 'green' }],
    ['a draft without a place', { draft: draftFrom(MARKED) }],
  ])('%s → invalid', async (_, body) => {
    expect(codeOf(await probeLights({ req: REQ }, OWNER, RACK, body))).toEqual([400, 'lights_map_invalid']);
  });
});

describe('removing', () => {
  test('the owner of the controller removes the map; audited', async () => {
    await savedSnake();
    logAudit.mockClear();
    expect(await removeLightMap({ req: REQ }, OWNER, RACK)).toEqual({ message: 'Light map removed' });
    expect(maps.size).toBe(0);
    expect(logAudit).toHaveBeenCalledWith(REQ, 'lights.map.removed', { type: 'rack', id: RACK, cellarId: CELLAR }, { controller: OWNER_LC });
  });

  test('no map → 404 with its code', async () => {
    expect(codeOf(await removeLightMap({ req: REQ }, OWNER, RACK))).toEqual([404, 'lights_map_not_found']);
  });

  test('a removed controller takes its maps with it, one audit row for each rack', async () => {
    RackLightMap.find.mockReturnValue(query([{ rack: RACK, cellar: CELLAR }, { rack: id(21), cellar: CELLAR }]));
    RackLightMap.deleteMany.mockResolvedValue({ deletedCount: 2 });

    expect(await removeMapsOfController({ req: REQ, via: 'mcp' }, OWNER_LC)).toBe(2);

    expect(RackLightMap.deleteMany).toHaveBeenCalledWith({ controller: OWNER_LC });
    expect(logAudit.mock.calls.map((c) => [c[1], c[2].id, c[3]])).toEqual([
      ['lights.map.removed', RACK, { via: 'mcp', controller: OWNER_LC, reason: 'controller_removed' }],
      ['lights.map.removed', id(21), { via: 'mcp', controller: OWNER_LC, reason: 'controller_removed' }],
    ]);
  });
});

describe('one controller for several racks', () => {
  // Rack D hangs beside Rack A; the same strip goes on behind it.
  const RACK_D = id(23);
  const neighbour = (rows, over = {}) => {
    otherRacks.push({ _id: RACK_D, cellar: CELLAR, name: 'Rack D', deletedAt: null, ...over });
    maps.set(RACK_D, {
      _id: 'map-d', rack: RACK_D, cellar: over.cellar || CELLAR, controller: OWNER_LC, user: OWNER, ledsPerPlace: 1,
      runs: rows.map(([output, ledFirst, ledLast]) => ({ output, ledFirst, ledLast, places: [[1], [2], [3], [4], [5], [6], [7]] })),
    });
  };
  beforeEach(() => { controllers[0].outputs = [{ leds: 290, kind: 'rgb' }, { leds: 145, kind: 'rgb' }]; });

  test('the next rack on the same strip, LEDs 146 to 290, is saved beside Rack A', async () => {
    neighbour([[0, 146, 164], [0, 167, 185]]);
    const { result } = await savedSnake();
    expect(result.error).toBeUndefined();
    expect(result.usable).toBe(true);
  });

  test('a row on LEDs another rack of the same controller and strip uses is refused, naming that rack', async () => {
    neighbour([[0, 100, 118]]);
    const { result } = await savedSnake();
    expect(result.error).toMatchObject({ status: 400, code: 'lights_map_overlaps_rack', rack: 'Rack D' });
    expect([2, 3]).toContain(result.error.row); // rows 2 (122–104) and 3 (83–101) both touch 100–118
    expect(RackLightMap.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('the same LEDs on another strip of the board, or a map of a rack in the trash, are no clash', async () => {
    neighbour([[1, 100, 118]]);
    expect((await savedSnake()).result.error).toBeUndefined();
    maps.clear();
    otherRacks = [];
    neighbour([[0, 100, 118]], { deletedAt: new Date() });
    expect((await savedSnake()).result.error).toBeUndefined();
  });

  test('a map the controller left behind in a cellar it is no longer placed in is no clash, and that rack is never named', async () => {
    // The controller lit a rack in another cellar before it was moved here.
    neighbour([[0, 100, 118]], { cellar: OTHER_CELLAR, name: 'Their old rack' });
    const { result } = await savedSnake();
    expect(result.error).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('Their old rack');
    expect(RackLightMap.find).toHaveBeenCalledWith({ controller: OWNER_LC, cellar: CELLAR, rack: { $ne: RACK } });
  });
});
