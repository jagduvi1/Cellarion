/**
 * MCP cellar-lights tools: the wiring onto services/lightSceneOps (whose rules
 * are covered in services/lightSceneOps.test.js): scopes, the request each
 * tool makes of the service, snake_case answers that name every bottle not
 * lit with its reason, the error-code mapping, and the server instructions
 * naming every tool.
 */
jest.mock('../services/lightSceneOps', () => ({
  getCellarLights: jest.fn(), setScene: jest.fn(), lightBottles: jest.fn(), lightZone: jest.fn(),
}));

const ops = require('../services/lightSceneOps');
require('./tools/lights');
const { allTools } = require('./registry');
const { INSTRUCTIONS } = require('./instructions');

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const CTX = { user: { id: 'u1' }, req: { user: { id: 'u1' } } };
const VIA = { req: CTX.req, via: 'mcp' };
const C1 = 'cccccccccccccccccccccc01';
const C2 = 'cccccccccccccccccccccc02';
const R1 = 'dddddddddddddddddddddd01';
const B = (n) => `aaaaaaaaaaaaaaaaaaaaaa0${n}`;
const TOOLS = ['get_cellar_lights', 'light_bottles', 'light_cellar', 'turn_off_lights'];

beforeEach(() => jest.clearAllMocks());

test('reading the lights is read-scoped; lighting and turning off are write-scoped', () => {
  expect(tool('get_cellar_lights').scope).toBe('read');
  expect(tool('get_cellar_lights').annotations.readOnlyHint).toBe(true);
  for (const n of ['light_bottles', 'light_cellar', 'turn_off_lights']) {
    expect(tool(n).scope).toBe('write');
    expect(tool(n).annotations.readOnlyHint).toBe(false);
  }
});

test('the server instructions name every lights tool', () => {
  for (const n of TOOLS) expect(INSTRUCTIONS).toContain(n);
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
