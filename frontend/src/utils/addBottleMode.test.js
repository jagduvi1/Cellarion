import { startAddMode, rememberAddMode } from './addBottleMode';

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};
const pointer = (kind) => vi.stubGlobal('matchMedia', (q) => ({ matches: q.includes(`pointer: ${kind}`) }));

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

test('a phone starts with the camera, a computer with typing', () => {
  pointer('coarse');
  expect(startAddMode()).toBe('camera');
  pointer('fine');
  expect(startAddMode()).toBe('search');
});

test('what the device did last wins over what kind of device it is', () => {
  pointer('fine');
  rememberAddMode('camera');
  expect(startAddMode()).toBe('camera');
});

test('what the link asks for wins over both, and is not remembered', () => {
  pointer('fine');
  rememberAddMode('search');
  expect(startAddMode('camera')).toBe('camera');
  expect(startAddMode()).toBe('search');
});

test('a value nobody wrote, blocked storage or a browser without matchMedia fall back to the camera', () => {
  vi.stubGlobal('matchMedia', undefined);
  vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
  expect(startAddMode('telepathy')).toBe('camera');
  expect(() => rememberAddMode('search')).not.toThrow();
});
