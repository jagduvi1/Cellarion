/**
 * services/lightSceneOps — what a cellar's lights show: a found bottle, a
 * rack view, or nothing.
 *
 * WHY THIS TEST EXISTS:
 * A scene names bottles; the server alone turns them into LEDs, through the
 * same sums the set-up's walk-through lights a place with. On the real Rack A
 * (7 × 7, a strip of 145 LEDs snaking up from the bottom left, one LED for
 * each bottle) place 1 is LED 126, place 7 LED 141, place 25 LED 72, place 43
 * LED 2. Finding a bottle pulses its place over the rack view without ending
 * it; a rack view colours each placed bottle by the rack page's own rules.
 * Every bottle that cannot be shown is named with its reason, so the screen
 * can say why. Each layer holds the newest request; a scene follows the
 * cellar (a drunk or moved bottle goes dark within about a second) with the
 * time it had left; every member may light, viewers too; nothing is stored
 * or audited.
 *
 * The models are fakes; the light store (services/lightBus), the mapping sums,
 * the map checks (services/lightMapOps) and the palette are real.
 */

jest.mock('./audit', () => ({ logAudit: jest.fn(), logger: { warn: jest.fn() }, onCellarChange: jest.fn() }));
jest.mock('../models/Cellar', () => ({ findOne: jest.fn(), find: jest.fn(), exists: jest.fn() }));
jest.mock('../models/Rack', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Bottle', () => ({ find: jest.fn() }));
jest.mock('../models/LightController', () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn(), exists: jest.fn() }));
jest.mock('../models/RackLightMap', () => ({ find: jest.fn(), findOne: jest.fn(), exists: jest.fn() }));
jest.mock('../models/WineVintageProfile', () => ({ find: jest.fn() }));
jest.mock('./drunkRatings', () => ({ drunkRatingsFor: jest.fn(async () => new Map()) }));

const { rackShape } = require('../utils/rackLightRows');
const { gridPlaces } = require('../utils/lightMapping');

const id = (n) => n.toString(16).padStart(24, '0');
const OWNER = id(1); const EDITOR = id(2); const VIEWER = id(3); const STRANGER = id(4);
const CELLAR = id(10); const OTHER_CELLAR = id(11);
const RACK_A = id(20); const RACK_B = id(21); const RACK_C = id(22); const RACK_D = id(23);
const LC1 = id(30); const LC2 = id(31);
const B = (n) => id(100 + n);
const W = (n) => id(200 + n);
const NOW = new Date('2026-06-15T12:00:00.000Z');

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const has = (list, value) => list.map(String).includes(String(value));

// Rack A as it hangs in the cellar: each row's first and last LED, row 1 at
// the top. The strip starts behind row 7.
const RACK_A_ROWS = [[1, 125, 143], [2, 122, 104], [3, 83, 101], [4, 81, 63], [5, 42, 60], [6, 40, 22], [7, 1, 19]];

function gridRack(_id, name, rows, cols, slots) {
  return {
    _id, cellar: CELLAR, name, type: 'grid', rows, cols, isModular: false,
    typeConfig: {}, renumberedAt: null, deletedAt: null, disabledPositions: [],
    slots: slots.map(([position, bottle]) => ({ position, bottle })),
  };
}
const mapOf = (rack, controller, rows, over = {}) => ({
  _id: `map-${rack._id}`, rack: rack._id, cellar: CELLAR, controller, user: OWNER,
  shape: rackShape(rack),
  runs: rows.map(([row, ledFirst, ledLast]) => ({ output: 0, ledFirst, ledLast, places: gridPlaces(row, rack.cols) })),
  ledsPerPlace: 1, nudges: [], ...over,
});

const mockRes = () => ({
  written: [], destroyed: false, writableEnded: false,
  write(text) { this.written.push(text); },
  end() { this.writableEnded = true; },
});

const Cellar = require('../models/Cellar');
const Rack = require('../models/Rack');
const Bottle = require('../models/Bottle');
const LightController = require('../models/LightController');
const RackLightMap = require('../models/RackLightMap');
const WineVintageProfile = require('../models/WineVintageProfile');
const audit = require('./audit');
const lightBus = require('./lightBus');
const ops = require('./lightSceneOps');

// The scenes hear of cellar changes through the audit funnel; this is what
// they gave it.
const follow = audit.onCellarChange.mock.calls[0][0];
let world;

const query = (value) => {
  const q = { select: () => q, populate: () => q, lean: async () => clone(value), then: (ok, ko) => Promise.resolve(clone(value)).then(ok, ko) };
  return q;
};
// A query that answers only once `gate` opens: the racks as they were when it was asked.
const slowQuery = (gate, value) => {
  const q = { select: () => q, lean: async () => { const now = clone(value); await gate; return now; } };
  return q;
};
// The live racks of a cellar, or only those holding one of the named bottles.
const racksOf = (f) => world.racks.filter((r) => String(r.cellar) === String(f.cellar) && !r.deletedAt
  && (!f['slots.bottle'] || r.slots.some((s) => has(f['slots.bottle'].$in, s.bottle))));

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(NOW);

  const rackA = gridRack(RACK_A, 'Rack A', 7, 7, [[1, B(1)], [7, B(2)], [25, B(3)], [43, B(4)], [49, B(5)]]);
  const rackB = gridRack(RACK_B, 'Rack B', 4, 4, [[1, B(6)]]);
  world = {
    cellar: { _id: CELLAR, user: OWNER, deletedAt: null, members: [{ user: EDITOR, role: 'editor' }, { user: VIEWER, role: 'viewer' }] },
    racks: [rackA, rackB],
    maps: [mapOf(rackA, LC1, RACK_A_ROWS)],
    controllers: [
      { _id: LC1, user: OWNER, cellar: CELLAR, name: 'Rack A lights', outputs: [{ leds: 145, kind: 'rgb' }] },
      { _id: LC2, user: EDITOR, cellar: CELLAR, name: 'Hall lights', outputs: [{ leds: 145, kind: 'rgb' }] },
    ],
    bottles: [
      { _id: B(1), cellar: CELLAR, status: 'active', vintage: '2015', rating: 4.5, ratingScale: '5', drinkFrom: 2020, peakFrom: 2022, peakUntil: 2035, wineDefinition: { _id: W(1), type: 'red' } },
      { _id: B(2), cellar: CELLAR, status: 'active', vintage: '2022', rating: 3, ratingScale: '5', wineDefinition: { _id: W(2), type: 'white' } },
      { _id: B(3), cellar: CELLAR, status: 'active', vintage: 'NV', wineDefinition: { _id: W(3), type: 'sparkling', colour: 'rosé' } },
      { _id: B(4), cellar: CELLAR, status: 'active', vintage: '2019', wineDefinition: { _id: W(4), type: 'red', nonWine: true } },
      { _id: B(5), cellar: CELLAR, status: 'active', vintage: '2001', rating: 90, ratingScale: '100', drinkTo: 2010, wineDefinition: null },
      { _id: B(6), cellar: CELLAR, status: 'active', vintage: '2018', wineDefinition: { _id: W(6), type: 'red' } },
      { _id: B(7), cellar: CELLAR, status: 'active', vintage: '2018', wineDefinition: { _id: W(6), type: 'red' } }, // in no rack
      { _id: B(8), cellar: CELLAR, status: 'drank', vintage: '2018', wineDefinition: { _id: W(6), type: 'red' } },
      { _id: B(9), cellar: OTHER_CELLAR, status: 'active', vintage: '2018', wineDefinition: { _id: W(6), type: 'red' } },
    ],
    profiles: [{ wineDefinition: W(2), vintage: '2022', status: 'reviewed', earlyFrom: 2025, earlyUntil: 2027, peakFrom: 2028, peakUntil: 2032 }],
  };

  Cellar.findOne.mockImplementation((f) => query(world.cellar && String(f._id) === CELLAR && !world.cellar.deletedAt ? world.cellar : null));
  Cellar.find.mockImplementation((f) => query([world.cellar, ...(world.moreCellars || [])]
    .filter((c) => c && has(f._id.$in, c._id) && !c.deletedAt)));
  Cellar.exists.mockImplementation(async () => (world.cellar && !world.cellar.deletedAt ? { _id: CELLAR } : null));
  Rack.find.mockImplementation((f) => query(racksOf(f)));
  RackLightMap.exists.mockImplementation(async (f) => (world.maps.some((m) => String(m.cellar) === String(f.cellar)) ? { _id: 'a-map' } : null));
  RackLightMap.find.mockImplementation((f) => query(world.maps.filter((m) => has(f.rack.$in, m.rack))));
  LightController.find.mockImplementation((f) => query(world.controllers.filter((c) => (f.$or
    ? f.$or.some((o) => (o.cellar !== undefined ? String(c.cellar) === String(o.cellar) : has(o._id.$in, c._id)))
    : has(f._id.$in, c._id)))));
  Bottle.find.mockImplementation((f) => query(world.bottles.filter((b) => has(f._id.$in, b._id)
    && (!f.cellar || String(b.cellar) === String(f.cellar))
    && (!f.status || !f.status.$nin.includes(b.status)))));
  WineVintageProfile.find.mockImplementation((f) => query(world.profiles.filter((p) => has(f.wineDefinition.$in, p.wineDefinition))));
});

afterEach(() => {
  // The scenes and the light store are module state: every test starts dark.
  ops.closeAll();
  lightBus.closeAll();
  jest.useRealTimers();
});

const connect = (controllerId) => {
  const res = mockRes();
  lightBus.attach({ controllerId, userId: OWNER, tokenId: `tok-${controllerId}` }, res);
  return res;
};
const setScene = (userId, body) => ops.setScene({ req: { ip: '203.0.113.7' } }, userId, CELLAR, body);
const codeOf = (result) => result.error && [result.error.status, result.error.code];
const ledsLit = (controllerId) => lightBus.getFrame(controllerId).layers.map((l) => [l.color, l.effect, l.level, l.leds]);
// A follow is a chain of reads; let it run to its end.
const settle = async () => { for (let i = 0; i < 100; i += 1) await Promise.resolve(); };
const after = async (ms) => { await jest.advanceTimersByTimeAsync(ms); await settle(); };

describe('finding a bottle (locate)', () => {
  beforeEach(() => connect(LC1));

  test('on Rack A, place 1 pulses at LED 125, bright, for three minutes', async () => {
    const result = await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    expect(result).toEqual({
      layer: 'highlight', scene: 'locate', lens: null, secondsLeft: 180, lit: 1, notShown: {}, notShownBottles: [],
    });
    expect(lightBus.getFrame(LC1)).toEqual({
      rev: 1, ttl: 180, layers: [{ color: 'FFFFFF', effect: 'pulse', level: 100, leds: [[0, 126, 1]] }],
    });
  });

  test('the golden places of Rack A, one LED each, the strip snaking up from the bottom', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(2), B(3), B(4), B(5)] });
    // Places 1, 7, 25, 43, 49 → LEDs 126, 141, 72, 2, 17.
    expect(ledsLit(LC1)).toEqual([['FFFFFF', 'pulse', 100, [[0, 2, 1], [0, 17, 1], [0, 72, 1], [0, 126, 1], [0, 141, 1]]]]);
  });

  test('a nudge and LEDs for each bottle are lit as the set-up lit them', async () => {
    world.maps = [mapOf(world.racks[0], LC1, RACK_A_ROWS, { ledsPerPlace: 3, nudges: [{ place: 1, by: -1 }] })];
    await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(2)] });
    // Place 1 is cell 125-128: three LEDs from 124, cut at the row's first LED.
    expect(ledsLit(LC1)[0][3]).toEqual([[0, 125, 2], [0, 140, 3]]);
  });

  test('every bottle that cannot be shown is named with its reason', async () => {
    world.racks[0].slots.push({ position: 30, bottle: B(10) });
    world.bottles.push({ _id: B(10), cellar: CELLAR, status: 'active', vintage: '2010', wineDefinition: null });
    world.maps = [mapOf(world.racks[0], LC1, RACK_A_ROWS.filter(([row]) => row !== 5))]; // row 5 (places 29–35) left out

    const result = await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(6), B(7), B(8), B(9), B(10), id(999)] });

    expect(result.lit).toBe(1);
    expect(result.notShownBottles).toEqual([
      { id: B(6), reason: 'rack_without_lights' },
      { id: B(7), reason: 'not_in_rack' },
      { id: B(8), reason: 'not_in_cellar' },
      { id: B(9), reason: 'not_in_cellar' },
      { id: B(10), reason: 'place_without_light' },
      { id: id(999), reason: 'not_in_cellar' },
    ]);
    expect(result.notShown).toEqual({ rack_without_lights: 1, not_in_rack: 1, not_in_cellar: 3, place_without_light: 1 });
  });

  test('a rack that changed shape since its lights were set up lights nothing', async () => {
    world.racks[0].rows = 8;
    const result = await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    expect(result.notShownBottles).toEqual([{ id: B(1), reason: 'map_stale' }]);
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('a map whose controller left the cellar lights nothing: the rack has no lights', async () => {
    world.controllers[0].cellar = OTHER_CELLAR;
    const result = await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    expect(result.notShownBottles).toEqual([{ id: B(1), reason: 'rack_without_lights' }]);
  });

  test('a controller that is not connected: said so, and the frame waits for it with the time left', async () => {
    const result = await setScene(OWNER, { scene: 'locate', bottles: [B(2)] });
    expect(result.lit).toBe(1);
    lightBus.dropController(LC1); // the stream ended, the device went away
    const again = await setScene(OWNER, { scene: 'locate', bottles: [B(2)] });
    expect(again.lit).toBe(0);
    expect(again.notShownBottles).toEqual([{ id: B(2), reason: 'controller_away' }]);
    jest.advanceTimersByTime(60_000);
    connect(LC1);
    expect(lightBus.getFrame(LC1)).toMatchObject({ ttl: 120, layers: [{ leds: [[0, 141, 1]] }] });
  });

  test('a new locate replaces the one before; a controller it no longer needs goes dark', async () => {
    const rackC = gridRack(RACK_C, 'Rack C', 7, 7, [[1, B(11)]]);
    world.racks.push(rackC);
    world.maps.push(mapOf(rackC, LC2, RACK_A_ROWS));
    world.bottles.push({ _id: B(11), cellar: CELLAR, status: 'active', vintage: '2016', wineDefinition: null });
    connect(LC2);

    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    expect(ledsLit(LC1)).toHaveLength(1);
    await setScene(OWNER, { scene: 'locate', bottles: [B(11)] });
    expect(ledsLit(LC1)).toEqual([]);
    expect(ledsLit(LC2)).toEqual([['FFFFFF', 'pulse', 100, [[0, 126, 1]]]]);
  });

  test('a saved "Automatic" map on a row to the protocol\'s last LED, no strip reported: the place lights within the frame\'s limits', async () => {
    world.controllers[0].outputs = [];
    world.maps = [mapOf(world.racks[0], LC1, [[1, 0, 2047]], { ledsPerPlace: null })];
    const result = await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(2)] });
    expect(result.lit).toBe(2);
    const [[, , , leds]] = ledsLit(LC1);
    // Place 7 (B(2)) would run to LED 2,149: it ends at the protocol's last LED.
    expect(leds.at(-1)[1] + leds.at(-1)[2]).toBe(2048);
  });

  test('a frame the light store refuses is logged and that controller left dark; the others light, and the scene still ends', async () => {
    const rackC = gridRack(RACK_C, 'Rack C', 7, 7, [[1, B(11)]]);
    world.racks.push(rackC);
    world.maps.push(mapOf(rackC, LC2, RACK_A_ROWS));
    world.bottles.push({ _id: B(11), cellar: CELLAR, status: 'active', vintage: '2016', wineDefinition: null });
    connect(LC2);
    const real = lightBus.setSource;
    const refuse = jest.spyOn(lightBus, 'setSource').mockImplementation((controllerId, ...rest) => (
      String(controllerId) === LC1 ? { problems: ['A frame is at most 16384 bytes'] } : real(controllerId, ...rest)));
    try {
      const result = await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(11)] });
      expect(result.layer).toBe('highlight');
      expect(ledsLit(LC1)).toEqual([]);
      expect(ledsLit(LC2)).toEqual([['FFFFFF', 'pulse', 100, [[0, 126, 1]]]]);
      expect(audit.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ cellarId: CELLAR, controllerId: LC1, layer: 'highlight' }), expect.stringContaining('broke the lights protocol'));
    } finally {
      refuse.mockRestore();
    }
    expect((await ops.getCellarLights({}, OWNER, CELLAR)).scene.highlight).toMatchObject({ scene: 'locate' });
    await after(180_000);
    expect((await ops.getCellarLights({}, OWNER, CELLAR)).scene.highlight).toBeNull();
    expect(ledsLit(LC2)).toEqual([]);
  });

  test('when three minutes are up the light and the scene are gone by themselves', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    await after(180_000);
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
    expect((await ops.getCellarLights({}, OWNER, CELLAR)).scene).toEqual({ base: null, highlight: null });
  });
});

describe('places, not bottles (place)', () => {
  beforeEach(() => connect(LC1));
  const spot = (rack, position) => ({ rack, position });
  const move = (from, to) => ({ ...(from ? { from } : {}), to });
  const place = (...moves) => ({ scene: 'place', moves });
  // Rack A: place 1 is LED 125, place 2 LED 128, place 7 LED 143, place 25 LED 72.

  test('a place with nothing to leave pulses white like a located bottle, for three minutes', async () => {
    const result = await setScene(OWNER, place(move(null, spot(RACK_A, 2))));
    expect(result).toEqual({
      layer: 'highlight', scene: 'place', lens: null, secondsLeft: 180, lit: 1, notShown: {}, notShownBottles: [], notShownPlaces: [],
    });
    expect(lightBus.getFrame(LC1)).toEqual({
      rev: 1, ttl: 180, layers: [{ color: 'FFFFFF', effect: 'pulse', level: 100, leds: [[0, 129, 1]] }],
    });
  });

  test('a move: the place it leaves steady, the place it goes to pulsing, in one hue', async () => {
    const result = await setScene(OWNER, place(move(spot(RACK_A, 1), spot(RACK_A, 2))));
    expect(result.lit).toBe(2);
    expect(ledsLit(LC1)).toEqual([
      ['FF0000', 'steady', 100, [[0, 126, 1]]],
      ['FF0000', 'pulse', 100, [[0, 129, 1]]],
    ]);
  });

  test('each move has its own hue, so the two ends of a move can be matched', async () => {
    await setScene(OWNER, place(
      move(spot(RACK_A, 1), spot(RACK_A, 2)),
      move(spot(RACK_A, 7), spot(RACK_A, 25)),
    ));
    expect(ledsLit(LC1)).toEqual([
      ['FF0000', 'steady', 100, [[0, 126, 1]]],
      ['FF0000', 'pulse', 100, [[0, 129, 1]]],
      ['00FF20', 'steady', 100, [[0, 141, 1]]],
      ['00FF20', 'pulse', 100, [[0, 72, 1]]],
    ]);
  });

  test('a move between racks with their own controllers: each controller shows its end in the move\'s hue', async () => {
    const rackC = gridRack(RACK_C, 'Rack C', 7, 7, []);
    world.racks.push(rackC);
    world.maps.push(mapOf(rackC, LC2, RACK_A_ROWS));
    connect(LC2);
    await setScene(OWNER, place(move(spot(RACK_A, 1), spot(RACK_C, 2))));
    expect(ledsLit(LC1)).toEqual([['FF0000', 'steady', 100, [[0, 126, 1]]]]);
    expect(ledsLit(LC2)).toEqual([['FF0000', 'pulse', 100, [[0, 129, 1]]]]);
  });

  test('it lights the place named, whatever the database holds there', async () => {
    // Place 1 holds a bottle, place 2 none: both light.
    const result = await setScene(OWNER, place(move(spot(RACK_A, 1), spot(RACK_A, 2))));
    expect(result.notShownBottles).toEqual([]);
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  test('what cannot be shown is counted by place, and each such place is named with its reason', async () => {
    const result = await setScene(OWNER, place(
      move(spot(RACK_A, 99), spot(RACK_B, 2)),
      move(spot(id(999), 1), spot(RACK_A, 2)),
    ));
    expect(result.lit).toBe(1);
    expect(result.notShown).toEqual({ place_without_light: 1, rack_without_lights: 2 });
    expect(result.notShownPlaces).toEqual([
      { rack: RACK_A, position: 99, reason: 'place_without_light' },
      { rack: RACK_B, position: 2, reason: 'rack_without_lights' },
      { rack: id(999), position: 1, reason: 'rack_without_lights' },
    ]);
    world.racks[0].rows = 8;
    const stale = await setScene(OWNER, place(move(null, spot(RACK_A, 2))));
    expect(stale.notShown).toEqual({ map_stale: 1 });
    expect(stale.notShownPlaces).toEqual([{ rack: RACK_A, position: 2, reason: 'map_stale' }]);
  });

  test('places none of which has a light leave what the layer shows: a found bottle keeps pulsing', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    const found = lightBus.getFrame(LC1).layers;
    expect(found).toEqual([{ color: 'FFFFFF', effect: 'pulse', level: 100, leds: [[0, 126, 1]] }]);

    const result = await setScene(OWNER, place(move(spot(id(999), 1), spot(RACK_B, 2)), move(null, spot(RACK_A, 99))));
    expect(result).toMatchObject({ layer: 'highlight', scene: 'place', lit: 0, notShown: { rack_without_lights: 2, place_without_light: 1 } });
    expect(result.notShownPlaces).toHaveLength(3);
    expect(result.superseded).toBeUndefined();
    // The bottle is still lit, and the layer still says so.
    expect(lightBus.getFrame(LC1).layers).toEqual(found);
    expect((await ops.getCellarLights({}, OWNER, CELLAR)).scene.highlight).toMatchObject({ scene: 'locate', bottles: [B(1)] });
  });

  test('places none of which has a light, with nothing lit before, leave no scene behind', async () => {
    const result = await setScene(OWNER, place(move(null, spot(id(999), 1))));
    expect(result.lit).toBe(0);
    expect((await ops.getCellarLights({}, OWNER, CELLAR)).scene).toEqual({ base: null, highlight: null });
  });

  test('a controller that is not connected: its places are counted, and the frame waits for it', async () => {
    lightBus.dropController(LC1);
    const result = await setScene(OWNER, place(move(spot(RACK_A, 1), spot(RACK_A, 2))));
    expect(result.lit).toBe(0);
    expect(result.notShown).toEqual({ controller_away: 2 });
    expect(result.notShownPlaces).toEqual([
      { rack: RACK_A, position: 1, reason: 'controller_away' },
      { rack: RACK_A, position: 2, reason: 'controller_away' },
    ]);
    connect(LC1);
    expect(ledsLit(LC1)).toHaveLength(2);
  });

  test.each([
    ['no moves', { scene: 'place' }],
    ['an empty list', { scene: 'place', moves: [] }],
    ['thirteen moves', { scene: 'place', moves: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].map((n) => ({ to: { rack: RACK_A, position: n } })) }],
    ['seven moves with a from (six colours)', { scene: 'place', moves: [1, 7, 25, 43, 49, 3, 4].map((n, i) => ({ from: { rack: RACK_A, position: n }, to: { rack: RACK_A, position: 10 + i } })) }],
    ['a move without its to', { scene: 'place', moves: [{ from: { rack: RACK_A, position: 1 } }] }],
    ['a rack that is not an id', { scene: 'place', moves: [{ to: { rack: 'x', position: 2 } }] }],
    ['a position of 0', { scene: 'place', moves: [{ to: { rack: RACK_A, position: 0 } }] }],
    ['a position as a string', { scene: 'place', moves: [{ to: { rack: RACK_A, position: '2' } }] }],
    ['a from that is not a place', { scene: 'place', moves: [{ from: 3, to: { rack: RACK_A, position: 2 } }] }],
    ['a place that is its own move\'s both ends', { scene: 'place', moves: [{ from: { rack: RACK_A, position: 2 }, to: { rack: RACK_A, position: 2 } }] }],
    ['a place named by two moves (a swap or a chain)', { scene: 'place', moves: [
      { from: { rack: RACK_A, position: 1 }, to: { rack: RACK_A, position: 2 } },
      { from: { rack: RACK_A, position: 2 }, to: { rack: RACK_A, position: 3 } },
    ] }],
  ])('%s is refused before anything is read or lit', async (_, body) => {
    expect(codeOf(await setScene(OWNER, body))).toEqual([400, 'lights_scene_invalid']);
    expect(Cellar.findOne).not.toHaveBeenCalled();
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('six moves are lit, each in its own hue', async () => {
    const moves = [1, 7, 25, 43, 49, 2].map((from, i) => move(spot(RACK_A, from), spot(RACK_A, 10 + i)));
    const result = await setScene(OWNER, { scene: 'place', moves });
    expect(result.lit).toBe(12);
    expect(new Set(lightBus.getFrame(LC1).layers.map((l) => l.color)).size).toBe(6);
  });

  test('twelve places for a full case: all white pulses, no colours to tell apart', async () => {
    const moves = Array.from({ length: 12 }, (_, i) => move(null, spot(RACK_A, 10 + i)));
    const result = await setScene(OWNER, { scene: 'place', moves });
    expect(result.lit).toBe(12);
    const layers = lightBus.getFrame(LC1).layers;
    expect(layers.map((l) => [l.color, l.effect, l.level])).toEqual([['FFFFFF', 'pulse', 100]]);
  });

  test('moves with nothing to leave are white while those with a from take the hues in order', async () => {
    await setScene(OWNER, place(
      move(null, spot(RACK_A, 2)),
      move(spot(RACK_A, 1), spot(RACK_A, 3)),
      move(spot(RACK_A, 7), spot(RACK_A, 25)),
    ));
    expect(ledsLit(LC1)).toEqual([
      ['FFFFFF', 'pulse', 100, [[0, 129, 1]]],
      ['FF0000', 'steady', 100, [[0, 126, 1]]],
      ['FF0000', 'pulse', 100, [[0, 131, 1]]],
      ['00FF20', 'steady', 100, [[0, 141, 1]]],
      ['00FF20', 'pulse', 100, [[0, 72, 1]]],
    ]);
  });

  test('it lights over the rack view without ending it, and the GET says what is lit', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    await setScene(OWNER, place(move(null, spot(RACK_A, 2))));
    const layers = lightBus.getFrame(LC1).layers;
    expect(layers.some((l) => l.effect === 'steady')).toBe(true); // the rack view is still there
    expect(layers[layers.length - 1]).toMatchObject({ effect: 'pulse', leds: [[0, 129, 1]] });
    const lights = await ops.getCellarLights({}, OWNER, CELLAR);
    expect(lights.scene.highlight).toMatchObject({ scene: 'place', secondsLeft: 180 });
    expect(lights.scene.base).toMatchObject({ scene: 'lens' });
  });

  test('a place at the back of a two-deep shelf blinks, in its move\'s hue', () => {
    const { moveStyle } = require('../config/lightPalette');
    expect(moveStyle(1, 'from', { behind: true })).toEqual({ color: '00FF20', level: 100, effect: 'blink' });
    expect(moveStyle(1, 'to', { behind: true })).toEqual({ color: '00FF20', level: 100, effect: 'blink' });
    expect(moveStyle(null, 'to', { behind: true })).toEqual({ color: 'FFFFFF', level: 100, effect: 'blink' });
  });
});

describe('a rack view (lens)', () => {
  beforeEach(() => connect(LC1));

  test('wine type: every placed bottle of the cellar in its type\'s colour, dim, for five minutes', async () => {
    const result = await setScene(OWNER, { scene: 'lens', lens: 'type' });
    expect(result).toMatchObject({ layer: 'base', scene: 'lens', lens: 'type', secondsLeft: 300, lit: 5 });
    // Rack B has no lights: its bottle is counted, the cellar is not listed bottle by bottle.
    expect(result.notShown).toEqual({ rack_without_lights: 1 });
    expect(result.notShownBottles).toEqual([]);
    expect(lightBus.getFrame(LC1).ttl).toBe(300);
    expect(ledsLit(LC1)).toEqual([
      ['FF0018', 'steady', 35, [[0, 17, 1], [0, 126, 1]]], // red: place 1, and place 49 (untyped draws as red)
      ['FFD060', 'steady', 35, [[0, 141, 1]]], // white: place 7
      ['FF2080', 'steady', 35, [[0, 72, 1]]], // a sparkling rosé is rosé: place 25
      ['FFFFFF', 'steady', 12, [[0, 2, 1]]], // not wine: place 43
    ]);
  });

  test('drink window: a bottle\'s own window first, else the reviewed profile, else no data', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'maturity' });
    expect(ledsLit(LC1)).toEqual([
      ['00FF20', 'steady', 35, [[0, 126, 1]]], // peak by its own window
      ['0040FF', 'steady', 35, [[0, 141, 1]]], // early by its profile
      ['FFFFFF', 'steady', 12, [[0, 2, 1], [0, 72, 1]]], // no data
      ['FF0000', 'steady', 35, [[0, 17, 1]]], // declining: drinkTo 2010
    ]);
  });

  test('bottle age and my rating use the rack page\'s bands', async () => {
    const byColour = () => Object.fromEntries(ledsLit(LC1).map(([color, , , leds]) => [color, leds.map((r) => r[1])]));
    await setScene(OWNER, { scene: 'lens', lens: 'age' });
    // In 2026: 2015 is 11 to 20 years, 2022 3 to 5, 2019 6 to 10, 2001 over 20, NV none.
    expect(byColour()).toEqual({ '8000FF': [126], '0080FF': [141], FFFFFF: [72], '0000FF': [2], FF00FF: [17] });

    await setScene(OWNER, { scene: 'lens', lens: 'rating' });
    // 4.5 stars is excellent, 90 points good, 3 stars average, no rating none.
    expect(byColour()).toEqual({ '00FF20': [126], A0FF00: [17], FFB000: [141], FFFFFF: [2, 72] });
  });

  test('my rating: a bottle the owner has not rated lights by the bottles of its wine and vintage they drank', async () => {
    const { drunkRatingsFor } = require('./drunkRatings');
    drunkRatingsFor.mockResolvedValueOnce(new Map([[B(3), { rating: 90, count: 2 }]]));
    const byColour = () => Object.fromEntries(ledsLit(LC1).map(([color, , , leds]) => [color, leds.map((r) => r[1])]));
    // Even when the editor lights the view, it reads the cellar OWNER's bottles drunk.
    await setScene(EDITOR, { scene: 'lens', lens: 'rating' });
    expect(String(drunkRatingsFor.mock.calls.at(-1)[0])).toBe(OWNER);
    // B(3) at place 72 had no rating; 90 on the shared scale is excellent. B(4) stays none.
    expect(byColour()).toEqual({ '00FF20': [72, 126], A0FF00: [17], FFB000: [141], FFFFFF: [2] });
  });

  test('my rating: a failed drunk-rating lookup lights the view without it', async () => {
    const { drunkRatingsFor } = require('./drunkRatings');
    drunkRatingsFor.mockRejectedValueOnce(new Error('db down'));
    const byColour = () => Object.fromEntries(ledsLit(LC1).map(([color, , , leds]) => [color, leds.map((r) => r[1])]));
    await setScene(OWNER, { scene: 'lens', lens: 'rating' });
    expect(byColour()).toEqual({ '00FF20': [126], A0FF00: [17], FFB000: [141], FFFFFF: [2, 72] });
  });

  test('with the rack search\'s finds, only those, and the ones elsewhere are named', async () => {
    const result = await setScene(OWNER, { scene: 'lens', lens: 'type', bottles: [B(2), B(6), B(7)] });
    expect(result.lit).toBe(1);
    expect(result.notShownBottles).toEqual([{ id: B(6), reason: 'rack_without_lights' }, { id: B(7), reason: 'not_in_rack' }]);
    expect(ledsLit(LC1)).toEqual([['FFD060', 'steady', 35, [[0, 141, 1]]]]);
  });

  test('a search that found nothing makes the rack view dark', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    await setScene(OWNER, { scene: 'lens', lens: 'type', bottles: [] });
    expect(ledsLit(LC1)).toEqual([]);
  });

  test('each controller of the cellar gets its own frame', async () => {
    const rackC = gridRack(RACK_C, 'Rack C', 7, 7, [[7, B(11)]]);
    world.racks.push(rackC);
    world.maps.push(mapOf(rackC, LC2, RACK_A_ROWS));
    world.bottles.push({ _id: B(11), cellar: CELLAR, status: 'active', vintage: '2016', wineDefinition: { _id: W(11), type: 'white' } });
    connect(LC2);
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    expect(ledsLit(LC1)).toHaveLength(4);
    expect(ledsLit(LC2)).toEqual([['FFD060', 'steady', 35, [[0, 141, 1]]]]);
  });
});

describe('a zone of a rack', () => {
  // Rack A's zone: places 1 and 43 hold bottles, 4 and 46 are empty.
  const DRINK_SOON = { name: 'Drink soon', color: '#2E7D32', positions: [1, 4, 46, 43] };
  beforeEach(() => {
    connect(LC1);
    world.racks[0].zones = [DRINK_SOON, { name: 'Sweet wines', color: '#C62828', positions: [7] }];
    Rack.findOne.mockImplementation((f) => query(world.racks.find((r) => String(r._id) === String(f._id)
      && String(r.cellar) === String(f.cellar) && !r.deletedAt) || null));
  });

  test('every place of the zone, filled or empty, in the zone\'s colour at full saturation, dim, for five minutes', async () => {
    const result = await setScene(VIEWER, { scene: 'zone', rack: RACK_A, zone: 'Drink soon' });
    expect(result).toEqual({
      layer: 'base', scene: 'zone', lens: null, secondsLeft: 300, lit: 4, notShown: {}, notShownBottles: [],
    });
    // Places 1, 4, 43, 46 → LEDs 126, 134, 2, 10.
    expect(ledsLit(LC1)).toEqual([['00FF0D', 'steady', 35, [[0, 2, 1], [0, 10, 1], [0, 126, 1], [0, 134, 1]]]]);
    expect(lightBus.getFrame(LC1).ttl).toBe(300);
  });

  test('it takes the rack view\'s place and leaves a found bottle; a rack view takes it back', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    await setScene(OWNER, { scene: 'locate', bottles: [B(2)] });
    await setScene(OWNER, { scene: 'zone', rack: RACK_A, zone: 'Sweet wines' });
    expect(ledsLit(LC1)).toEqual([
      ['FF0000', 'steady', 35, [[0, 141, 1]]],
      ['FFFFFF', 'pulse', 100, [[0, 141, 1]]],
    ]);
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    expect(ledsLit(LC1).map((l) => l[0])).not.toContain('FF0000');
  });

  test('a zone of a rack without lights, or one that changed shape, lights nothing and counts its places', async () => {
    world.racks[1].zones = [{ name: 'Later', color: '#1565C0', positions: [1, 2, 3] }];
    expect(await setScene(OWNER, { scene: 'zone', rack: RACK_B, zone: 'Later' }))
      .toMatchObject({ lit: 0, notShown: { rack_without_lights: 3 }, notShownBottles: [] });
    world.racks[0].rows = 8;
    expect(await setScene(OWNER, { scene: 'zone', rack: RACK_A, zone: 'Drink soon' }))
      .toMatchObject({ lit: 0, notShown: { map_stale: 4 } });
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('a zone that is no longer there, or a rack of another cellar, lights nothing', async () => {
    expect(await setScene(OWNER, { scene: 'zone', rack: RACK_A, zone: 'Renamed since' })).toMatchObject({ lit: 0, notShown: {} });
    world.racks[1].cellar = OTHER_CELLAR;
    world.racks[1].zones = [DRINK_SOON];
    expect(await setScene(OWNER, { scene: 'zone', rack: RACK_B, zone: 'Drink soon' })).toMatchObject({ lit: 0, notShown: {} });
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  // The AI connector types a zone's name; the app's chips never mistype one.
  const zoneFor = (userId, rack, name) => ops.lightZone({ req: {}, via: 'mcp' }, userId, CELLAR, rack, name);

  test('a zone named for the AI connector is matched without regard to case and answered by its own name', async () => {
    const result = await zoneFor(VIEWER, RACK_A, '  drink SOON ');
    expect(result).toMatchObject({ layer: 'base', scene: 'zone', lit: 4, zone: 'Drink soon' });
    expect(ledsLit(LC1)[0][3]).toEqual([[0, 2, 1], [0, 10, 1], [0, 126, 1], [0, 134, 1]]);
  });

  test('a zone the rack does not have is refused, naming its zones, and the rack view stays lit', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    const before = ledsLit(LC1);

    const result = await zoneFor(OWNER, RACK_A, 'Top shelf');

    expect(codeOf(result)).toEqual([400, 'lights_scene_invalid']);
    expect(result.error.problems).toEqual(["zone must be one of this rack's zones: Drink soon, Sweet wines"]);
    expect(ledsLit(LC1)).toEqual(before);
  });

  test('a rack of another cellar reads as no rack, and a non-member is told only that the cellar is not found', async () => {
    world.racks[1].cellar = OTHER_CELLAR;
    world.racks[1].zones = [DRINK_SOON];
    expect((await zoneFor(OWNER, RACK_B, 'Drink soon')).error.problems).toEqual(['rack must be a rack of this cellar']);
    expect((await zoneFor(OWNER, 'nope', 'Drink soon')).error.problems).toEqual(['rack must be a rack of this cellar']);

    Rack.findOne.mockClear();
    expect(codeOf(await zoneFor(STRANGER, RACK_A, 'Drink soon'))).toEqual([404, 'cellar_not_found']);
    expect(Rack.findOne).not.toHaveBeenCalled();
  });

  test('a controller that is not connected: its places are counted, and the frame waits for it', async () => {
    lightBus.dropController(LC1);
    expect(await setScene(OWNER, { scene: 'zone', rack: RACK_A, zone: 'Drink soon' }))
      .toMatchObject({ lit: 0, notShown: { controller_away: 4 } });
    connect(LC1);
    expect(lightBus.getFrame(LC1)).toMatchObject({ ttl: 300, layers: [{ color: '00FF0D', leds: [[0, 2, 1], [0, 10, 1], [0, 126, 1], [0, 134, 1]] }] });
  });

  test('it follows the rack: a zone given another place lights there about a second later', async () => {
    await setScene(OWNER, { scene: 'zone', rack: RACK_A, zone: 'Sweet wines' });
    world.racks[0].zones[1].positions = [7, 49];
    follow(CELLAR, 'rack.update');
    await after(1000);
    expect(ledsLit(LC1)).toEqual([['FF0000', 'steady', 35, [[0, 17, 1], [0, 141, 1]]]]);
  });

  test('the GET says which zone is lit', async () => {
    await setScene(OWNER, { scene: 'zone', rack: RACK_A, zone: 'Drink soon' });
    const lights = await ops.getCellarLights({}, VIEWER, CELLAR);
    expect(lights.scene.base).toEqual({ scene: 'zone', lens: null, bottles: null, rack: RACK_A, zone: 'Drink soon', secondsLeft: 300 });
  });
});

describe('one controller for two neighbouring racks', () => {
  // Rack D hangs beside Rack A, numbered and wired the same way.
  const rackD = () => gridRack(RACK_D, 'Rack D', 7, 7, [[1, B(12)], [49, B(13)]]);
  const shifted = (by) => RACK_A_ROWS.map(([row, first, last]) => [row, first + by, last + by]);
  beforeEach(() => {
    world.bottles.push(
      { _id: B(12), cellar: CELLAR, status: 'active', vintage: '2020', wineDefinition: { _id: W(12), type: 'white' } },
      { _id: B(13), cellar: CELLAR, status: 'active', vintage: '2010', wineDefinition: { _id: W(13), type: 'red' } },
    );
    connect(LC1);
  });

  describe('one strip that goes on from Rack A into Rack D: LEDs 146 to 290 of the same output', () => {
    beforeEach(() => {
      const rack = rackD();
      world.racks.push(rack);
      world.maps.push(mapOf(rack, LC1, shifted(145)));
      world.controllers[0].outputs = [{ leds: 290, kind: 'rgb' }];
    });

    test('a rack view lights both racks in one frame of the controller', async () => {
      const result = await setScene(OWNER, { scene: 'lens', lens: 'type' });
      expect(result.lit).toBe(7);
      expect(ledsLit(LC1)).toEqual([
        ['FF0018', 'steady', 35, [[0, 17, 1], [0, 126, 1], [0, 162, 1]]], // red: A 49, A 1, D 49
        ['FFD060', 'steady', 35, [[0, 141, 1], [0, 271, 1]]], // white: A 7, D 1
        ['FF2080', 'steady', 35, [[0, 72, 1]]],
        ['FFFFFF', 'steady', 12, [[0, 2, 1]]],
      ]);
    });

    test('finding a bottle in one rack never blanks the rack view of the other', async () => {
      await setScene(OWNER, { scene: 'lens', lens: 'type' });
      await setScene(OWNER, { scene: 'locate', bottles: [B(13)] });
      expect(ledsLit(LC1)).toHaveLength(5);
      expect(ledsLit(LC1).at(-1)).toEqual(['FFFFFF', 'pulse', 100, [[0, 162, 1]]]);
      await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
      expect(ledsLit(LC1)).toHaveLength(5);
      expect(ledsLit(LC1)[0][3]).toEqual([[0, 17, 1], [0, 126, 1], [0, 162, 1]]);
      expect(ledsLit(LC1).at(-1)).toEqual(['FFFFFF', 'pulse', 100, [[0, 126, 1]]]);
    });

    test('a bottle found in each rack pulse together', async () => {
      await setScene(OWNER, { scene: 'locate', bottles: [B(2), B(12)] });
      expect(ledsLit(LC1)).toEqual([['FFFFFF', 'pulse', 100, [[0, 141, 1], [0, 271, 1]]]]);
    });

    test('a bottle drunk in the second rack goes dark; the first rack stays as it was', async () => {
      await setScene(OWNER, { scene: 'lens', lens: 'type' });
      world.racks[2].slots = world.racks[2].slots.filter((slot) => slot.bottle !== B(13));
      follow(CELLAR, 'bottle.consume');
      await after(1000);
      expect(ledsLit(LC1)[0][3]).toEqual([[0, 17, 1], [0, 126, 1]]);
      expect(ledsLit(LC1)[1][3]).toEqual([[0, 141, 1], [0, 271, 1]]);
    });

    test('the second rack changed shape: only its bottles go dark, and they are named', async () => {
      world.racks[2].rows = 6;
      const result = await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(13)] });
      expect(result.notShownBottles).toEqual([{ id: B(13), reason: 'map_stale' }]);
      expect(ledsLit(LC1)).toEqual([['FFFFFF', 'pulse', 100, [[0, 126, 1]]]]);
    });
  });

  test('two strips on two outputs of the same board: one frame for both', async () => {
    const rack = rackD();
    const map = mapOf(rack, LC1, RACK_A_ROWS);
    map.runs.forEach((run) => { run.output = 1; });
    world.racks.push(rack);
    world.maps.push(map);
    world.controllers[0].outputs = [{ leds: 145, kind: 'rgb' }, { leds: 145, kind: 'rgb' }];

    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    expect(ledsLit(LC1).slice(0, 2)).toEqual([
      ['FF0018', 'steady', 35, [[0, 17, 1], [0, 126, 1], [1, 17, 1]]],
      ['FFD060', 'steady', 35, [[0, 141, 1], [1, 126, 1]]],
    ]);
    await setScene(OWNER, { scene: 'locate', bottles: [B(12)] });
    expect(ledsLit(LC1).at(-1)).toEqual(['FFFFFF', 'pulse', 100, [[1, 126, 1]]]);
    expect(ledsLit(LC1)).toHaveLength(5);
  });
});

describe('the two layers', () => {
  beforeEach(() => connect(LC1));

  test('a found bottle pulses over the rack view; ending it leaves the rack view; off ends both', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    await setScene(OWNER, { scene: 'locate', bottles: [B(2)] });
    const layers = lightBus.getFrame(LC1).layers;
    expect(layers.at(-1)).toEqual({ color: 'FFFFFF', effect: 'pulse', level: 100, leds: [[0, 141, 1]] });
    expect(layers).toHaveLength(5);
    expect(lightBus.getFrame(LC1).ttl).toBe(180); // until the found bottle ends

    expect(await setScene(OWNER, { scene: 'off', layer: 'highlight' })).toEqual({ off: ['highlight'] });
    expect(lightBus.getFrame(LC1)).toMatchObject({ ttl: 300 });
    expect(ledsLit(LC1)).toHaveLength(4);

    await setScene(OWNER, { scene: 'locate', bottles: [B(2)] });
    expect(await setScene(OWNER, { scene: 'off' })).toEqual({ off: ['base', 'highlight'] });
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('a set-up step lights over a rack view for its minute, and the rack view is back after it', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    lightBus.setFrame(LC1, { layers: [{ color: '00FF40', level: 60, leds: [[0, 50, 1]] }], ttlS: 60 });
    expect(ledsLit(LC1)).toHaveLength(5);
    jest.advanceTimersByTime(60_000);
    expect(ledsLit(LC1)).toHaveLength(4);
    expect(lightBus.getFrame(LC1).ttl).toBe(240);
  });

  test('the newest request for a layer wins, even when an older one answers last', async () => {
    let release;
    const slow = new Promise((resolve) => { release = resolve; });
    Rack.find.mockImplementationOnce((f) => slowQuery(slow, racksOf(f)));

    const first = setScene(OWNER, { scene: 'lens', lens: 'maturity' });
    const second = await setScene(EDITOR, { scene: 'lens', lens: 'type' });
    release();
    expect(await first).toMatchObject({ lens: 'maturity', superseded: true });
    expect(second.superseded).toBeUndefined();
    expect(ledsLit(LC1)[0][0]).toBe('FF0018'); // the type view, not the drink window
    expect((await ops.getCellarLights({}, OWNER, CELLAR)).scene.base).toMatchObject({ lens: 'type' });
  });

  test('an off sent while a scene is worked out is not undone by it', async () => {
    let release;
    const slow = new Promise((resolve) => { release = resolve; });
    Rack.find.mockImplementationOnce((f) => slowQuery(slow, racksOf(f)));
    const pending = setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    await setScene(OWNER, { scene: 'off', layer: 'highlight' });
    release();
    expect((await pending).superseded).toBe(true);
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });
});

describe('a scene follows the cellar', () => {
  beforeEach(() => connect(LC1));

  test('the scenes listen to every audited change in a cellar', () => {
    expect(follow).toBe(ops.cellarChanged);
  });

  test('a bottle taken out of its rack goes dark about a second later; the others stay, with the time they had left', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(2)] });
    jest.advanceTimersByTime(30_000);
    world.racks[0].slots = world.racks[0].slots.filter((s) => s.bottle !== B(1)); // drunk
    follow(CELLAR, 'bottle.consume');

    await after(999);
    expect(ledsLit(LC1)[0][3]).toEqual([[0, 126, 1], [0, 141, 1]]);
    await after(1);
    expect(ledsLit(LC1)[0][3]).toEqual([[0, 141, 1]]);
    expect(lightBus.getFrame(LC1).ttl).toBe(149);
  });

  test('a bottle moved to another place lights there', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    world.racks[0].slots.find((s) => s.bottle === B(1)).position = 43 + 6; // place 49 holds B(5); a test move
    world.racks[0].slots = world.racks[0].slots.filter((s) => s.bottle !== B(5));
    follow(CELLAR, 'rack.slot_move');
    await after(1000);
    expect(ledsLit(LC1)[0][3]).toEqual([[0, 17, 1]]);
  });

  test('a racking session of many changes lights the scene again once, not once a change', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    const before = Rack.find.mock.calls.length;
    for (let i = 0; i < 25; i += 1) follow(CELLAR, 'rack.slot_assign');
    await after(1000);
    expect(Rack.find.mock.calls.length - before).toBe(1);
  });

  test('a change while the scene is being worked out again is followed once more afterwards', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1), B(2)] });
    let release;
    const slow = new Promise((resolve) => { release = resolve; });
    // The first follow reads the racks as they are, then waits.
    Rack.find.mockImplementationOnce((f) => slowQuery(slow, racksOf(f)));
    follow(CELLAR, 'rack.slot_clear');
    await after(1000);
    world.racks[0].slots = world.racks[0].slots.filter((s) => s.bottle !== B(2));
    follow(CELLAR, 'rack.slot_clear');
    release();
    await after(0);
    expect(ledsLit(LC1)[0][3]).toEqual([[0, 126, 1], [0, 141, 1]]);
    await after(1000);
    expect(ledsLit(LC1)[0][3]).toEqual([[0, 126, 1]]);
  });

  test('nothing is worked out for a cellar that has no scene lit, or another cellar', async () => {
    follow(CELLAR, 'bottle.consume');
    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    const before = Rack.find.mock.calls.length;
    follow(OTHER_CELLAR, 'bottle.consume');
    await after(2000);
    expect(Rack.find.mock.calls.length).toBe(before);
  });

  test('a cellar put in the trash goes dark', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    world.cellar.deletedAt = new Date();
    follow(CELLAR, 'cellar.delete');
    await after(1000);
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('a controller that moved to another cellar is not made dark by this cellar\'s scene', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    world.controllers[0].cellar = OTHER_CELLAR;
    // Another cellar's scene lit it since.
    lightBus.setSource(LC1, 'highlight', { layers: [{ color: '00FF00', leds: [[0, 5, 1]] }], ttlS: 100 });
    follow(CELLAR, 'rack.update');
    await after(1000);
    expect(ledsLit(LC1)).toEqual([['00FF00', 'steady', 100, [[0, 5, 1]]]]);
  });

  test('a controller taken out of the cellar (placed nowhere) goes dark with the cellar\'s next follow', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type' });
    expect(ledsLit(LC1)).toHaveLength(4);
    // Its owner was removed from the cellar, or took it out: it is placed nowhere.
    world.controllers[0].cellar = null;
    follow(CELLAR, 'cellar.share.remove');
    await after(1000);
    expect(ledsLit(LC1)).toEqual([]);
  });

  test('a follow that fails is logged, and the light stays as it was', async () => {
    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    Rack.find.mockImplementationOnce(() => ({ select: () => ({ lean: async () => { throw new Error('database away'); } }) }));
    follow(CELLAR, 'rack.update');
    await after(1000);
    expect(audit.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ cellarId: CELLAR }), expect.stringContaining('could not follow'));
    expect(ledsLit(LC1)).toHaveLength(1);
  });
});

describe('who may', () => {
  beforeEach(() => connect(LC1));

  test.each([['the owner', OWNER], ['an editor', EDITOR], ['a viewer', VIEWER]])('%s may light', async (_, user) => {
    expect((await setScene(user, { scene: 'locate', bottles: [B(1)] })).lit).toBe(1);
    expect((await ops.getCellarLights({}, user, CELLAR)).racks).toHaveLength(1);
  });

  test('someone who is no member is told the cellar is not found, and nothing lights', async () => {
    expect(codeOf(await setScene(STRANGER, { scene: 'locate', bottles: [B(1)] }))).toEqual([404, 'cellar_not_found']);
    expect(codeOf(await ops.getCellarLights({}, STRANGER, CELLAR))).toEqual([404, 'cellar_not_found']);
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('a cellar in the trash and an id that is not one read alike', async () => {
    expect(codeOf(await ops.setScene({}, OWNER, 'nope', { scene: 'off' }))).toEqual([404, 'cellar_not_found']);
    world.cellar.deletedAt = new Date();
    expect(codeOf(await setScene(OWNER, { scene: 'off' }))).toEqual([404, 'cellar_not_found']);
  });

  test('nothing is stored and no audit row is written', async () => {
    await setScene(VIEWER, { scene: 'lens', lens: 'type' });
    await setScene(VIEWER, { scene: 'locate', bottles: [B(1)] });
    await setScene(VIEWER, { scene: 'off' });
    expect(audit.logAudit).not.toHaveBeenCalled();
  });
});

// An assistant names bottles from a search over all the user's cellars; each
// cellar they are in lights them as its own pages would.
describe('lighting bottles wherever they are (the AI connector)', () => {
  beforeEach(() => connect(LC1));
  const light = (userId, ids, opts) => ops.lightBottles({ req: {}, via: 'mcp' }, userId, ids, opts);

  test('the bottles of a cellar pulse as Show in cellar does; every other one is named with its reason, in the order asked', async () => {
    const result = await light(OWNER, [id(999), B(1), B(9), B(7), B(2), B(8)]);

    expect(result.cellars).toEqual([expect.objectContaining({
      cellarId: CELLAR, bottles: [B(1), B(2), B(7)], layer: 'highlight', scene: 'locate', secondsLeft: 180, lit: 2,
    })]);
    // B(9) is in a cellar this user is no member of: it reads as a bottle that is not there.
    expect(result.notShownBottles).toEqual([
      { id: id(999), reason: 'not_in_cellar' },
      { id: B(9), reason: 'not_in_cellar' },
      { id: B(7), reason: 'not_in_rack' },
      { id: B(8), reason: 'not_in_cellar' },
    ]);
    expect(ledsLit(LC1)).toEqual([['FFFFFF', 'pulse', 100, [[0, 126, 1], [0, 141, 1]]]]);
  });

  test('with a Color by, the bottles glow in that view\'s colours, as the rack view with a search lights them', async () => {
    await setScene(OWNER, { scene: 'lens', lens: 'type', bottles: [B(1), B(2)] });
    const fromThePage = ledsLit(LC1);
    await setScene(OWNER, { scene: 'off' });

    const result = await light(OWNER, [B(1), B(2)], { lens: 'type' });

    expect(result.cellars[0]).toMatchObject({ layer: 'base', scene: 'lens', lens: 'type', secondsLeft: 300, lit: 2 });
    expect(result.notShownBottles).toEqual([]);
    expect(ledsLit(LC1)).toEqual(fromThePage);
  });

  test('someone who is no member of the cellar lights nothing and learns nothing of its bottles', async () => {
    const result = await light(STRANGER, [B(1), B(7)]);
    expect(result).toEqual({
      cellars: [],
      notShownBottles: [{ id: B(1), reason: 'not_in_cellar' }, { id: B(7), reason: 'not_in_cellar' }],
    });
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('a list the scene would refuse is refused before anything is read', async () => {
    expect(codeOf(await light(OWNER, []))).toEqual([400, 'lights_scene_invalid']);
    expect(codeOf(await light(OWNER, [], { lens: 'type' }))).toEqual([400, 'lights_scene_invalid']);
    expect(codeOf(await light(OWNER, ['x']))).toEqual([400, 'lights_scene_invalid']);
    expect(codeOf(await light(OWNER, [B(1)], { lens: 'price' }))).toEqual([400, 'lights_scene_invalid']);
    expect(Bottle.find).not.toHaveBeenCalled();
  });

  test('nothing is stored and no audit row is written', async () => {
    await light(VIEWER, [B(1)]);
    expect(audit.logAudit).not.toHaveBeenCalled();
  });

  test('a drunk bottle reads not_in_cellar and its cellar keeps what it showed', async () => {
    await setScene(EDITOR, { scene: 'locate', bottles: [B(2)] });
    const before = ledsLit(LC1);

    const result = await light(OWNER, [B(8)]);

    expect(result).toEqual({ cellars: [], notShownBottles: [{ id: B(8), reason: 'not_in_cellar' }] });
    expect(ledsLit(LC1)).toEqual(before);
  });

  test('membership of every cellar is read once; a cellar the caller is no member of is never looked into', async () => {
    await light(OWNER, [B(9), B(1)]);
    expect(Cellar.find).toHaveBeenCalledTimes(1);
    expect(Cellar.findOne.mock.calls.map(([f]) => String(f._id))).not.toContain(OTHER_CELLAR);
  });

  test('bottles in more cellars than one call may light are refused before anything lights', async () => {
    world.moreCellars = [];
    for (let i = 0; i < ops.MAX_SCENE_CELLARS; i += 1) {
      world.moreCellars.push({ _id: id(300 + i), user: OWNER, deletedAt: null, members: [] });
      world.bottles.push({ _id: id(400 + i), cellar: id(300 + i), status: 'active', vintage: '2018', wineDefinition: null });
    }
    const ids = [B(1), ...world.moreCellars.map((c, i) => id(400 + i))];

    const result = await light(OWNER, ids);

    expect(codeOf(result)).toEqual([400, 'lights_scene_invalid']);
    expect(result.error.problems).toEqual([`bottles must be in at most ${ops.MAX_SCENE_CELLARS} cellars; light them in several calls`]);
    expect(lightBus.getFrame(LC1).layers).toEqual([]);
  });

  test('a cellar that fails to light is said to have failed and is logged; nothing is thrown', async () => {
    RackLightMap.exists.mockRejectedValueOnce(new Error('connection lost'));

    const result = await light(OWNER, [B(1), B(7)]);

    expect(result).toEqual({ cellars: [], notShownBottles: [{ id: B(1), reason: 'failed' }, { id: B(7), reason: 'failed' }] });
    expect(audit.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ cellarId: CELLAR }), expect.any(String));
  });

  test('the light_bottles tool takes as many bottles as a scene does', () => {
    const { z } = require('zod');
    require('../mcp/tools/lights');
    const { allTools } = require('../mcp/registry');
    const { inputSchema } = allTools().find((t) => t.name === 'light_bottles');
    expect(z.toJSONSchema(z.object(inputSchema)).properties.bottle_ids.maxItems).toBe(ops.MAX_SCENE_BOTTLES);
  });
});

describe('what a request may ask', () => {
  test.each([
    ['no object', null, 'must be a JSON object'],
    ['an unknown scene', { scene: 'party' }, 'scene must be locate, place, lens, zone or off'],
    ['a zone without a rack', { scene: 'zone', zone: 'Drink soon' }, 'rack must be a rack id'],
    ['a zone without its name', { scene: 'zone', rack: RACK_A }, 'zone must be the name of a zone'],
    ['a zone name no zone can have', { scene: 'zone', rack: RACK_A, zone: 'x'.repeat(41) }, 'at most 40 characters'],
    ['a zone named by an object', { scene: 'zone', rack: RACK_A, zone: { $ne: null } }, 'zone must be the name of a zone'],
    ['locate without bottles', { scene: 'locate' }, 'locate needs at least one bottle'],
    ['locate with an empty list', { scene: 'locate', bottles: [] }, 'locate needs at least one bottle'],
    ['a lens that is not a view', { scene: 'lens', lens: 'price' }, 'lens must be one of type, maturity, age, rating'],
    ['a lens without one', { scene: 'lens' }, 'lens must be one of'],
    ['bottles that are not ids', { scene: 'locate', bottles: ['x', { $ne: null }] }, 'bottles must be bottle ids'],
    ['bottles that are not a list', { scene: 'locate', bottles: B(1) }, 'at most 500 bottle ids'],
    ['more than 500 bottles', { scene: 'lens', lens: 'type', bottles: Array.from({ length: 501 }, (_, i) => id(1000 + i)) }, 'at most 500 bottle ids'],
    ['a layer that is not one', { scene: 'off', layer: 'all' }, 'layer must be highlight or base'],
  ])('%s → 400 lights_scene_invalid, nothing read', async (_, body, problem) => {
    const result = await setScene(OWNER, body);
    expect(codeOf(result)).toEqual([400, 'lights_scene_invalid']);
    expect(result.error.problems.join(' ')).toContain(problem);
    expect(Cellar.findOne).not.toHaveBeenCalled();
  });

  test('500 bottles are fine, and one named twice counts once', async () => {
    connect(LC1);
    const ids = [B(1), B(1), ...Array.from({ length: 498 }, (_, i) => id(1000 + i))];
    const result = await setScene(OWNER, { scene: 'locate', bottles: ids });
    expect(result.lit).toBe(1);
    expect(result.notShownBottles).toHaveLength(498);
  });
});

describe('GET: what the screens need', () => {
  test('the controllers placed here, the racks with a map and whether each may light, and what is lit', async () => {
    connect(LC1);
    const rackC = gridRack(RACK_C, 'Rack C', 7, 7, []);
    world.racks.push(rackC);
    world.maps.push({ ...mapOf(rackC, LC2, RACK_A_ROWS), shape: { ...rackShape(rackC), rows: 6 } });
    await setScene(OWNER, { scene: 'locate', bottles: [B(1)] });
    jest.advanceTimersByTime(20_000);
    await setScene(VIEWER, { scene: 'lens', lens: 'age', bottles: [B(1), B(2)] });

    expect(clone(await ops.getCellarLights({}, VIEWER, CELLAR))).toEqual({
      controllers: [
        { id: LC1, name: 'Rack A lights', connected: true },
        { id: LC2, name: 'Hall lights', connected: false },
      ],
      racks: [
        { id: RACK_A, name: 'Rack A', state: 'usable', controller: LC1, connected: true },
        { id: RACK_C, name: 'Rack C', state: 'stale', controller: LC2, connected: false },
      ],
      scene: {
        base: { scene: 'lens', lens: 'age', bottles: 2, secondsLeft: 300 },
        highlight: { scene: 'locate', lens: null, bottles: [B(1)], secondsLeft: 160 },
      },
    });
  });

  test('a map whose controller left the cellar: controller_away, the device neither named nor said to be connected', async () => {
    connect(LC2);
    const rackC = gridRack(RACK_C, 'Rack C', 7, 7, []);
    world.racks.push(rackC);
    world.maps.push(mapOf(rackC, LC2, RACK_A_ROWS));
    // The editor who placed it lost the cellar; it is connected in a cellar of theirs.
    world.controllers[1].cellar = OTHER_CELLAR;

    const answer = clone(await ops.getCellarLights({}, VIEWER, CELLAR));
    expect(answer.racks.find((r) => r.id === RACK_C)).toEqual({ id: RACK_C, name: 'Rack C', state: 'controller_away', controller: null, connected: false });
    expect(answer.controllers.map((c) => c.id)).toEqual([LC1]);
    expect(JSON.stringify(answer)).not.toContain('Hall lights');
  });

  test('a cellar without lights says so', async () => {
    world.maps = [];
    world.controllers = [];
    expect(await ops.getCellarLights({}, OWNER, CELLAR)).toEqual({
      controllers: [], racks: [], scene: { base: null, highlight: null },
    });
  });
});

describe('a cellar without a light map is answered without reading its racks', () => {
  beforeEach(() => {
    world.maps = [];
    connect(LC1);
  });

  test('GET: one indexed read of the maps, no rack read; its controllers are still listed', async () => {
    expect(clone(await ops.getCellarLights({}, VIEWER, CELLAR))).toEqual({
      controllers: [{ id: LC1, name: 'Rack A lights', connected: true }, { id: LC2, name: 'Hall lights', connected: false }],
      racks: [],
      scene: { base: null, highlight: null },
    });
    expect(RackLightMap.exists).toHaveBeenCalledWith({ cellar: CELLAR });
    expect(Rack.find).not.toHaveBeenCalled();
    expect(RackLightMap.find).not.toHaveBeenCalled();
  });

  test('a rack view lights nothing and reads no rack', async () => {
    const result = await setScene(VIEWER, { scene: 'lens', lens: 'type' });
    expect(result).toMatchObject({ lit: 0, notShown: {}, notShownBottles: [] });
    expect(Rack.find).not.toHaveBeenCalled();
    expect(ledsLit(LC1)).toEqual([]);
  });

  test('finding bottles says why each is not lit, reading only the racks that hold them', async () => {
    const result = await setScene(VIEWER, { scene: 'locate', bottles: [B(1), B(7), B(8)] });
    expect(result.notShownBottles).toEqual([
      { id: B(1), reason: 'rack_without_lights' },
      { id: B(7), reason: 'not_in_rack' },
      { id: B(8), reason: 'not_in_cellar' },
    ]);
    expect(Rack.find).toHaveBeenCalledTimes(1);
    expect(Rack.find.mock.calls[0][0]).toEqual({ cellar: CELLAR, deletedAt: null, 'slots.bottle': { $in: [B(1), B(7), B(8)] } });
  });

  test('a cellar with a map reads its racks lean, with only the fields the lights use', async () => {
    world.maps = [mapOf(world.racks[0], LC1, RACK_A_ROWS)];
    const select = jest.fn();
    const lean = jest.fn();
    Rack.find.mockImplementationOnce((f) => {
      const q = { select: (fields) => { select(fields); return q; }, lean: async () => { lean(); return clone(racksOf(f)); } };
      return q;
    });
    expect((await setScene(VIEWER, { scene: 'locate', bottles: [B(1)] })).lit).toBe(1);
    expect(lean).toHaveBeenCalledTimes(1);
    expect(select.mock.calls[0][0].split(' ').sort()).toEqual(
      ['cellar', 'cols', 'deletedAt', 'isModular', 'name', 'renumberedAt', 'rows', 'slots.bottle', 'slots.position', 'type', 'typeConfig'],
    );
  });
});
