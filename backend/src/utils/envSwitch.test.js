/**
 * utils/envSwitch: a yes/no setting that is on until someone turns it off.
 *
 * WHY THIS TEST EXISTS:
 * docker-compose passes a variable nobody set as an empty string. A switch
 * that read "empty" as off would turn its feature off on every install that
 * never mentioned it.
 */
const { envSwitchOn } = require('./envSwitch');

const NAME = 'ENV_SWITCH_UNDER_TEST';
afterEach(() => { delete process.env[NAME]; });

const withValue = (value) => {
  if (value === undefined) delete process.env[NAME];
  else process.env[NAME] = value;
  return envSwitchOn(NAME);
};

test('a variable that is missing or empty leaves the switch on', () => {
  expect(withValue(undefined)).toBe(true);
  expect(withValue('')).toBe(true);
  expect(withValue('   ')).toBe(true);
});

test('the words for off turn it off, in any letter case and with stray spaces', () => {
  for (const word of ['false', 'FALSE', 'False', ' false ', '0', 'off', 'OFF', 'no']) {
    expect({ word, on: withValue(word) }).toEqual({ word, on: false });
  }
});

test('the words for on, and anything it does not know, leave it on', () => {
  for (const word of ['true', '1', 'on', 'yes', 'flase', 'disabled']) {
    expect({ word, on: withValue(word) }).toEqual({ word, on: true });
  }
});

test('the variable is read on every call', () => {
  expect(withValue('false')).toBe(false);
  expect(withValue('true')).toBe(true);
});
