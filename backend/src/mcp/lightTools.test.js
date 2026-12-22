/**
 * MCP cellar-lights tools: the wiring onto services/lightSceneOps (whose rules
 * are covered in services/lightSceneOps.test.js): scopes, the request each
 * tool makes of the service, snake_case answers that name every bottle and
 * every place of a move not lit with its reason, the error-code mapping, and
 * the server instructions naming every tool.
 */
jest.mock('../services/lightSceneOps', () => ({
  getCellarLights: jest.fn(), setScene: jest.fn(), lightBottles: jest.fn(), lightZone: jest.fn(),
}));
jest.mock('./lightBudget', () => ({ takeLightSlot: jest.fn(() => true) }));

const { z } = require('zod');
const ops = require('../services/lightSceneOps');
const { takeLightSlot } = require('./lightBudget');
require('./tools/lights');
const { allTools } = require('./registry');
const { INSTRUCTIONS } = require('./instructions');
const { MAX_MOVES, MAX_PAIRED_MOVES, MOVE_HUE_NAMES, UNPAIRED_MOVE_NAME } = require('../config/lightPalette');

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const CTX = { user: { id: 'u1' }, req: { user: { id: 'u1' } } };
const VIA = { req: CTX.req, via: 'mcp' };
const C1 = 'cccccccccccccccccccccc01';
const C2 = 'cccccccccccccccccccccc02';
const R1 = 'dddddddddddddddddddddd01';
const R2 = 'dddddddddddddddddddddd02';
const B = (n) => `aaaaaaaaaaaaaaaaaaaaaa0${n}`;
const TOOLS = ['get_cellar_lights', 'light_bottles', 'light_cellar', 'light_places', 'turn_off_lights'];

beforeEach(() => {
  jest.clearAllMocks();
  takeLightSlot.mockReturnValue(true);
});

test('reading the lights is read-scoped; lighting and turning off are write-scoped', () => {
  expect(tool('get_cellar_lights').scope).toBe('read');
  expect(tool('get_cellar_lights').annotations.readOnlyHint).toBe(true);
  for (const n of ['light_bottles', 'light_cellar', 'light_places', 'turn_off_lights']) {
    expect(tool(n).scope).toBe('write');
    expect(tool(n).annotations.readOnlyHint).toBe(false);
  }
});

test('the server instructions name every lights tool', () => {
  for (const n of TOOLS) expect(INSTRUCTIONS).toContain(n);
});

describe('the lights budget', () => {
  const WRITES = [
    ['light_bottles', { bottle_ids: [B(1)] }],
    ['light_cellar', { cellar_id: C1, color_by: 'type' }],
    ['light_places', { cellar_id: C1, moves: [{ to: { rack_id: R1, position: 1 } }] }],
    ['turn_off_lights', { cellar_id: C1 }],
  ];

  test('lighting is not a cellar change: the tools keep off the write budget and count on their own', () => {
    for (const [name] of WRITES) expect(tool(name).selfBudgeted).toBe(true);
    expect(tool('get_cellar_lights').selfBudgeted).toBeFalsy();
  });

  test.each(WRITES)('%s takes one lights call for the caller', async (name, args) => {
    ops.lightBottles.mockResolvedValue({ cellars: [], notShownBottles: [] });
    ops.setScene.mockResolvedValue({ layer: 'base', scene: 'lens', lens: 'type', secondsLeft: 300, lit: 0, notShown: {}, notShownBottles: [], notShownPlaces: [], off: [] });
    await tool(name).handler(args, CTX);
    expect(takeLightSlot).toHaveBeenCalledTimes(1);
    expect(takeLightSlot).toHaveBeenCalledWith('u1');
  });

  test.each(WRITES)('%s past the budget is rate_limited and lights nothing', async (name, args) => {
    takeLightSlot.mockReturnValue(false);
    const res = parse(await tool(name).handler(args, CTX));
    expect(res.error.code).toBe('rate_limited');
    expect(res.error.message).toMatch(/Changes to the cellar still work/);
    for (const fn of Object.values(ops)) expect(fn).not.toHaveBeenCalled();
  });
});

test('get_cellar_lights: controllers, racks and what is lit now, in snake_case', async () => {
  ops.getCellarLights.mockResolvedValue({
    controllers: [{ id: 'lc1', name: 'Rack A lights', connected: true }, { id: 'lc2', name: 'Hall', connected: false }],
    racks: [{ id: R1, name: 'Rack A', state: 'usable', controller: 'lc1', connected: true }],
    scene: {
      highlight: { scene: 'locate', lens: null, bottles: [B(1)], secondsLeft: 120 },
      base: { scene: 'zone', lens: null, bottles: null, rack: R1, zone: 'Drink soon', secondsLeft: 200 },
    },
  });
  const res = parse(await tool('get_cellar_lights').handler({ cellar_id: C1 }, CTX));
  expect(ops.getCellarLights).toHaveBeenCalledWith(VIA, 'u1', C1);
  expect(res.summary).toBe('1 rack(s) with lights, 1 of 2 controller(s) connected');
  expect(res.data).toEqual({
    controllers: [
      { controller_id: 'lc1', name: 'Rack A lights', connected: true },
      { controller_id: 'lc2', name: 'Hall', connected: false },
    ],
    racks: [{ rack_id: R1, name: 'Rack A', state: 'usable', controller_id: 'lc1', connected: true }],
    lit_now: {
      highlight: { scene: 'locate', color_by: null, bottles: [B(1)], seconds_left: 120 },
      base: { scene: 'zone', color_by: null, bottles: null, rack_id: R1, zone: 'Drink soon', seconds_left: 200 },
    },
  });
});

describe('light_bottles', () => {
  test('lights bottles across cellars and names every one not lit with its reason', async () => {
    ops.lightBottles.mockResolvedValue({
      cellars: [
        { cellarId: C1, bottles: [B(1), B(2), B(3)], layer: 'highlight', scene: 'locate', lens: null, secondsLeft: 180, lit: 1, notShown: { not_in_rack: 1, controller_away: 1 }, notShownBottles: [] },
        { cellarId: C2, bottles: [B(4)], layer: 'highlight', scene: 'locate', lens: null, secondsLeft: 180, lit: 1, notShown: {}, notShownBottles: [] },
      ],
      notShownBottles: [{ id: B(2), reason: 'not_in_rack' }, { id: B(3), reason: 'controller_away' }, { id: B(5), reason: 'not_in_cellar' }],
    });
    const res = parse(await tool('light_bottles').handler({ bottle_ids: [B(1), B(2), B(3), B(4), B(5)] }, CTX));
    expect(ops.lightBottles).toHaveBeenCalledWith(VIA, 'u1', [B(1), B(2), B(3), B(4), B(5)], { lens: null });
    expect(res.summary).toBe('2 of 5 bottle(s) lit for 3 minutes');
    expect(res.data).toEqual({
      lit: [B(1), B(4)],
      not_lit: [
        { bottle_id: B(2), reason: 'not_in_rack' },
        { bottle_id: B(3), reason: 'controller_away' },
        { bottle_id: B(5), reason: 'not_in_cellar' },
      ],
      cellars: [
        { cellar_id: C1, layer: 'highlight', scene: 'locate', color_by: null, seconds_left: 180, lit: 1, not_shown: { not_in_rack: 1, controller_away: 1 } },
        { cellar_id: C2, layer: 'highlight', scene: 'locate', color_by: null, seconds_left: 180, lit: 1, not_shown: {} },
      ],
    });
  });

  test('color_by asks for that view; a cellar whose lights a newer request took shows none of them', async () => {
    ops.lightBottles.mockResolvedValue({
      cellars: [{ cellarId: C1, bottles: [B(1), B(2)], layer: 'base', scene: 'lens', lens: 'maturity', secondsLeft: 300, lit: 1, notShown: { not_in_rack: 1 }, notShownBottles: [{ id: B(2), reason: 'not_in_rack' }], superseded: true }],
      notShownBottles: [{ id: B(2), reason: 'not_in_rack' }],
    });
    const res = parse(await tool('light_bottles').handler({ bottle_ids: [B(1), B(2)], color_by: 'maturity' }, CTX));
    expect(ops.lightBottles).toHaveBeenCalledWith(VIA, 'u1', [B(1), B(2)], { lens: 'maturity' });
    expect(res.summary).toBe('None of 2 bottle(s) could be lit');
    expect(res.data.lit).toEqual([]);
    // The bottle the newer request overtook says so; the one that could not light anyway keeps its own reason.
    expect(res.data.not_lit).toEqual([{ bottle_id: B(1), reason: 'superseded' }, { bottle_id: B(2), reason: 'not_in_rack' }]);
    expect(res.data.cellars[0]).toMatchObject({ color_by: 'maturity', superseded: true });
  });

  test('a list the service refuses is invalid_input, with its problems', async () => {
    ops.lightBottles.mockResolvedValue({ error: { status: 400, message: 'The lights cannot show that.', problems: ['bottles must be bottle ids'] } });
    const res = parse(await tool('light_bottles').handler({ bottle_ids: [B(1)] }, CTX));
    expect(res.error).toEqual({ code: 'invalid_input', message: 'The lights cannot show that.: bottles must be bottle ids' });
  });
});

describe('light_cellar', () => {
  test('color_by shows the whole cellar in that view', async () => {
    ops.setScene.mockResolvedValue({ layer: 'base', scene: 'lens', lens: 'type', secondsLeft: 300, lit: 14, notShown: { controller_away: 2 }, notShownBottles: [] });
    const res = parse(await tool('light_cellar').handler({ cellar_id: C1, color_by: 'type' }, CTX));
    expect(ops.setScene).toHaveBeenCalledWith(VIA, 'u1', C1, { scene: 'lens', lens: 'type' });
    expect(res.summary).toBe('the cellar by type lit: 14 place(s) for 5 minutes');
    expect(res.data).toEqual({ layer: 'base', scene: 'lens', color_by: 'type', seconds_left: 300, lit: 14, not_shown: { controller_away: 2 } });
  });

  test('rack_id and zone show that zone, checked first, by the name the rack gives it', async () => {
    ops.lightZone.mockResolvedValue({ layer: 'base', scene: 'zone', lens: null, secondsLeft: 300, lit: 7, notShown: {}, notShownBottles: [], zone: 'Drink soon' });
    const res = parse(await tool('light_cellar').handler({ cellar_id: C1, rack_id: R1, zone: 'drink soon' }, CTX));
    expect(ops.lightZone).toHaveBeenCalledWith(VIA, 'u1', C1, R1, 'drink soon');
    expect(ops.setScene).not.toHaveBeenCalled();
    expect(res.summary).toBe('zone "Drink soon" lit: 7 place(s) for 5 minutes');
    expect(res.data.zone).toBe('Drink soon');
  });

  test('a zone the rack does not have is invalid_input, naming the zones it has', async () => {
    ops.lightZone.mockResolvedValue({ error: { status: 400, message: 'The lights cannot show that.', problems: ["zone must be one of this rack's zones: Drink soon"] } });
    const res = parse(await tool('light_cellar').handler({ cellar_id: C1, rack_id: R1, zone: 'Top shelf' }, CTX));
    expect(res.error).toEqual({ code: 'invalid_input', message: "The lights cannot show that.: zone must be one of this rack's zones: Drink soon" });
  });

  test.each([
    ['neither', {}],
    ['both', { color_by: 'type', rack_id: R1, zone: 'Drink soon' }],
    ['a zone without its rack', { zone: 'Drink soon' }],
    ['a rack without its zone', { rack_id: R1 }],
  ])('%s is invalid_input and lights nothing', async (_, args) => {
    const res = parse(await tool('light_cellar').handler({ cellar_id: C1, ...args }, CTX));
    expect(res.error.code).toBe('invalid_input');
    expect(ops.setScene).not.toHaveBeenCalled();
  });

  test('a cellar the user is no member of is not_found, with the canonical hint', async () => {
    ops.setScene.mockResolvedValue({ error: { status: 404, message: 'Cellar not found', code: 'cellar_not_found' } });
    const res = parse(await tool('light_cellar').handler({ cellar_id: C1, color_by: 'age' }, CTX));
    expect(res.error.code).toBe('not_found');
    expect(res.error.message).toMatch(/list_cellars/);
  });
});

describe('light_places', () => {
  const at = (rack_id, position) => ({ rack_id, position });
  const placeAnswer = (more) => ({
    layer: 'highlight', scene: 'place', lens: null, secondsLeft: 180, lit: 0, notShown: {}, notShownBottles: [], notShownPlaces: [], ...more,
  });
  const input = () => z.object(tool('light_places').inputSchema);

  test('asks for a place scene of the moves, and answers each move with its colour and whether each end lit', async () => {
    ops.setScene.mockResolvedValue(placeAnswer({
      lit: 4, notShown: { rack_without_lights: 1 }, notShownPlaces: [{ rack: R2, position: 9, reason: 'rack_without_lights' }],
    }));
    const res = parse(await tool('light_places').handler({
      cellar_id: C1,
      moves: [
        { from: at(R1, 4), to: at(R1, 12) },
        { to: at(R1, 20) },
        { from: at(R1, 7), to: at(R2.toUpperCase(), 9) },
      ],
    }, CTX));
    expect(ops.setScene).toHaveBeenCalledWith(VIA, 'u1', C1, {
      scene: 'place',
      moves: [
        { from: { rack: R1, position: 4 }, to: { rack: R1, position: 12 } },
        { to: { rack: R1, position: 20 } },
        { from: { rack: R1, position: 7 }, to: { rack: R2.toUpperCase(), position: 9 } },
      ],
    });
    expect(res.summary).toBe('4 of 5 place(s) lit for 3 minutes');
    expect(res.data).toEqual({
      layer: 'highlight', scene: 'place', color_by: null, seconds_left: 180, lit: 4, not_shown: { rack_without_lights: 1 },
      places: 5,
      moves: [
        { color: 'red', from: { rack_id: R1, position: 4, lit: true }, to: { rack_id: R1, position: 12, lit: true } },
        // A move with no place to leave is white and takes no colour from the moves that have one.
        { color: 'white', to: { rack_id: R1, position: 20, lit: true } },
        { color: 'green', from: { rack_id: R1, position: 7, lit: true }, to: { rack_id: R2, position: 9, lit: false, reason: 'rack_without_lights' } },
      ],
    });
  });

  test('nothing lit says so', async () => {
    ops.setScene.mockResolvedValue(placeAnswer({
      notShown: { controller_away: 1 }, notShownPlaces: [{ rack: R1, position: 3, reason: 'controller_away' }],
    }));
    const res = parse(await tool('light_places').handler({ cellar_id: C1, moves: [{ to: at(R1, 3) }] }, CTX));
    expect(res.summary).toBe('None of 1 place(s) could be lit');
    expect(res.data.moves).toEqual([{ color: 'white', to: { rack_id: R1, position: 3, lit: false, reason: 'controller_away' } }]);
  });

  test('a newer request for the lights came first: no place of this one shows, and one that could not light keeps its reason', async () => {
    ops.setScene.mockResolvedValue(placeAnswer({
      lit: 1, notShown: { map_stale: 1 }, notShownPlaces: [{ rack: R2, position: 2, reason: 'map_stale' }], superseded: true,
    }));
    const res = parse(await tool('light_places').handler({ cellar_id: C1, moves: [{ from: at(R1, 1), to: at(R2, 2) }] }, CTX));
    expect(res.summary).toBe('A newer request for these lights came first; it is shown instead');
    expect(res.data.superseded).toBe(true);
    // Overtaken means nothing of it lit, whatever the service had worked out.
    expect(res.data.lit).toBe(0);
    expect(res.data.moves).toEqual([{
      color: 'red',
      from: { rack_id: R1, position: 1, lit: false, reason: 'superseded' },
      to: { rack_id: R2, position: 2, lit: false, reason: 'map_stale' },
    }]);
  });

  test('moves the service refuses are invalid_input, with its problems', async () => {
    ops.setScene.mockResolvedValue({ error: { status: 400, message: 'The lights cannot show that.', problems: ['a place may be named once: it is one LED, one colour (light a move that needs it in a step of its own)'] } });
    const res = parse(await tool('light_places').handler({ cellar_id: C1, moves: [{ from: at(R1, 1), to: at(R1, 2) }, { from: at(R1, 2), to: at(R1, 3) }] }, CTX));
    expect(res.error.code).toBe('invalid_input');
    expect(res.error.message).toMatch(/a place may be named once/);
  });

  test('a cellar the user is no member of is not_found, with the canonical hint', async () => {
    ops.setScene.mockResolvedValue({ error: { status: 404, message: 'Cellar not found', code: 'cellar_not_found' } });
    const res = parse(await tool('light_places').handler({ cellar_id: C1, moves: [{ to: at(R1, 1) }] }, CTX));
    expect(res.error.code).toBe('not_found');
    expect(res.error.message).toMatch(/list_cellars/);
  });

  test('the input takes as many moves as a place scene, each a rack id and a position from 1', () => {
    const moves = (n) => Array.from({ length: n }, (_, i) => ({ to: at(R1, i + 1) }));
    expect(input().safeParse({ cellar_id: C1, moves: moves(MAX_MOVES) }).success).toBe(true);
    expect(input().safeParse({ cellar_id: C1, moves: moves(MAX_MOVES + 1) }).success).toBe(false);
    expect(input().safeParse({ cellar_id: C1, moves: [] }).success).toBe(false);
    expect(input().safeParse({ cellar_id: C1, moves: [{ to: at(R1, 0) }] }).success).toBe(false);
    expect(input().safeParse({ cellar_id: C1, moves: [{ to: at('x', 1) }] }).success).toBe(false);
    expect(input().safeParse({ cellar_id: C1, moves: [{ from: at(R1, 1) }] }).success).toBe(false);
    expect(input().safeParse({ cellar_id: C1, moves: [{ from: at(R1, 1), to: at(R1, 2) }] }).success).toBe(true);
  });

  test('the instructions send the assistant to get_cellar_lights for whether a rack has lights', () => {
    expect(INSTRUCTIONS).toMatch(/offer it when get_cellar_lights lists the rack among those with lights/);
  });

  test('its description names every colour a move can have and both limits', () => {
    const { description } = tool('light_places');
    for (const name of [...MOVE_HUE_NAMES, UNPAIRED_MOVE_NAME]) expect(description).toContain(name);
    expect(description).toContain(`at most ${MAX_PAIRED_MOVES} such moves`);
    expect(description).toContain(`at most ${MAX_MOVES} moves`);
  });
});

test('turn_off_lights ends one layer, or both when none is named', async () => {
  ops.setScene.mockResolvedValue({ off: ['highlight'] });
  let res = parse(await tool('turn_off_lights').handler({ cellar_id: C1, layer: 'highlight' }, CTX));
  expect(ops.setScene).toHaveBeenLastCalledWith(VIA, 'u1', C1, { scene: 'off', layer: 'highlight' });
  expect(res.data).toEqual({ off: ['highlight'] });

  ops.setScene.mockResolvedValue({ off: ['base', 'highlight'] });
  res = parse(await tool('turn_off_lights').handler({ cellar_id: C1 }, CTX));
  expect(ops.setScene).toHaveBeenLastCalledWith(VIA, 'u1', C1, { scene: 'off' });
  expect(res.summary).toBe('Turned off: base and highlight');
});
