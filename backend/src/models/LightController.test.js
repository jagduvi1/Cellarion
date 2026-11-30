/**
 * The light controller's own limits (models/LightController).
 *
 * What a device may report about itself is bounded by the lights protocol: at
 * most 8 outputs and 2,048 LEDs on all of them together. The model refuses
 * anything larger, so a later route that stores a device's report cannot be
 * talked into keeping more. Validation only; nothing here touches a database.
 */
const mongoose = require('mongoose');
const LightController = require('./LightController');

const { MAX_CONTROLLERS_PER_USER, MAX_OUTPUTS, MAX_LEDS, OUTPUT_KINDS, NAME_MAX } = LightController;

const oid = () => new mongoose.Types.ObjectId();
const build = (over = {}) => new LightController({ user: oid(), token: oid(), name: 'Cellar rack', ...over });
const problems = (doc) => Object.keys(doc.validateSync()?.errors || {});

describe('the limits', () => {
  test('are the ones the protocol names', () => {
    expect([MAX_OUTPUTS, MAX_LEDS, NAME_MAX]).toEqual([8, 2048, 100]);
    expect(OUTPUT_KINDS).toEqual(['rgb', 'rgbw']);
  });

  test('five controllers for a user unless the server says otherwise', () => {
    // The cap is read once, when the model loads: load it again with the
    // setting in place.
    const capWith = (value) => {
      let cap;
      jest.isolateModules(() => {
        process.env.LIGHTS_MAX_CONTROLLERS_PER_USER = value;
        cap = require('./LightController').MAX_CONTROLLERS_PER_USER;
      });
      delete process.env.LIGHTS_MAX_CONTROLLERS_PER_USER;
      return cap;
    };
    expect(MAX_CONTROLLERS_PER_USER).toBe(5);
    expect(capWith('2')).toBe(2);
    expect(capWith('not a number')).toBe(5);
    expect(capWith('0')).toBe(5);
  });
});

describe('a new controller', () => {
  test('needs an owner, a token and a name; it starts unplaced and unreported', () => {
    expect(problems(new LightController({})).sort()).toEqual(['name', 'token', 'user']);

    const controller = build();
    expect(problems(controller)).toEqual([]);
    expect(controller.cellar).toBeNull();
    expect(controller.firmware).toBe('');
    expect(controller.outputs).toHaveLength(0);
    expect([controller.budgetMa, controller.lastRssi, controller.lastSeenAt]).toEqual([null, null, null]);
  });

  test('a name is trimmed and at most 100 characters', () => {
    expect(build({ name: '  Cellar rack  ' }).name).toBe('Cellar rack');
    expect(problems(build({ name: 'x'.repeat(NAME_MAX) }))).toEqual([]);
    expect(problems(build({ name: 'x'.repeat(NAME_MAX + 1) }))).toEqual(['name']);
  });
});

describe('what a device reports', () => {
  const outputs = (n, leds = 10) => Array.from({ length: n }, () => ({ leds }));

  test('up to 8 outputs', () => {
    expect(problems(build({ outputs: outputs(MAX_OUTPUTS) }))).toEqual([]);
    expect(problems(build({ outputs: outputs(MAX_OUTPUTS + 1) }))).toEqual(['outputs']);
  });

  test('up to 2,048 LEDs on all outputs together', () => {
    expect(problems(build({ outputs: [{ leds: 1024 }, { leds: 1024 }] }))).toEqual([]);
    expect(problems(build({ outputs: [{ leds: 1024 }, { leds: 1025 }] }))).toEqual(['outputs']);
  });

  test('an output has at least one LED and a known kind, rgb unless it says rgbw', () => {
    const controller = build({ outputs: [{ leds: 145 }, { leds: 60, kind: 'rgbw' }] });
    expect(problems(controller)).toEqual([]);
    expect(controller.outputs.map((o) => o.kind)).toEqual(['rgb', 'rgbw']);
    expect(problems(build({ outputs: [{ leds: 0 }] }))).toEqual(['outputs.0.leds']);
    expect(problems(build({ outputs: [{ leds: 10, kind: 'analog' }] }))).toEqual(['outputs.0.kind']);
  });

  test('a power budget is not negative', () => {
    expect(problems(build({ budgetMa: 500 }))).toEqual([]);
    expect(problems(build({ budgetMa: -1 }))).toEqual(['budgetMa']);
  });
});
