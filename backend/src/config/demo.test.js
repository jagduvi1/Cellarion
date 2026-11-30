/**
 * config/demo: whether this server offers the public demo.
 *
 * WHY THIS TEST EXISTS:
 * The demo must stay on for every install that never set DEMO_ENABLED, and the
 * front page must not show a demo button the server would refuse.
 */
const rateLimitsConfig = require('./rateLimits');
const { demoEnabled, demoOffered } = require('./demo');

const saved = process.env.DEMO_ENABLED;
const startLimits = rateLimitsConfig.get();

afterEach(() => {
  if (saved === undefined) delete process.env.DEMO_ENABLED;
  else process.env.DEMO_ENABLED = saved;
  rateLimitsConfig.set(startLimits);
});

const setCeiling = (globalMax) => {
  const limits = rateLimitsConfig.get();
  rateLimitsConfig.set({ ...limits, demo: { ...limits.demo, globalMax } });
};

test('an install that never set DEMO_ENABLED has the demo', () => {
  delete process.env.DEMO_ENABLED;
  expect(demoEnabled()).toBe(true);
  expect(demoOffered()).toBe(true);

  process.env.DEMO_ENABLED = '';
  expect(demoEnabled()).toBe(true);
  expect(demoOffered()).toBe(true);
});

test('DEMO_ENABLED=false switches the demo off', () => {
  process.env.DEMO_ENABLED = 'false';
  expect(demoEnabled()).toBe(false);
  expect(demoOffered()).toBe(false);
});

test('a ceiling of 0 demo accounts means none is offered, though the switch is on', () => {
  delete process.env.DEMO_ENABLED;
  setCeiling(0);
  expect(demoEnabled()).toBe(true);
  expect(demoOffered()).toBe(false);
});
