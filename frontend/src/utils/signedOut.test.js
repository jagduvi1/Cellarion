import { memoryStorage, blockedStorage } from '../components/tastings/__fixtures__/tasting';
import { announceSignOut, onSignOut } from './signedOut';

// Whoever holds something of an account in memory hears of a sign-out, on this
// page and in every other tab.

let stop;
const listen = () => { const heard = vi.fn(); stop = onSignOut(heard); return heard; };
const show = () => window.dispatchEvent(new Event('pageshow'));

beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()));
afterEach(() => { stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

test('it is heard on the page that made it, once each time, until the listener stops', () => {
  const heard = listen();
  announceSignOut();
  expect(heard).toHaveBeenCalledTimes(1);
  // Something else that changes in storage is no sign-out.
  window.dispatchEvent(new StorageEvent('storage', { key: 'theme' }));
  show();
  expect(heard).toHaveBeenCalledTimes(1);
  announceSignOut();
  expect(heard).toHaveBeenCalledTimes(2);
  stop();
  announceSignOut();
  expect(heard).toHaveBeenCalledTimes(2);
});

test('a page that lay in the browser\'s history meanwhile hears of it when it is shown again', () => {
  vi.useFakeTimers();
  announceSignOut();
  const heard = listen();
  show();
  expect(heard).not.toHaveBeenCalled();
  // Another tab signs out; this page is told nothing.
  vi.setSystemTime(Date.now() + 1000);
  const quiet = vi.spyOn(window, 'dispatchEvent').mockImplementation(() => true);
  announceSignOut();
  quiet.mockRestore();
  expect(heard).not.toHaveBeenCalled();
  show();
  expect(heard).toHaveBeenCalledTimes(1);
});

test('with storage blocked it is still heard on its own page', () => {
  vi.stubGlobal('localStorage', blockedStorage());
  const heard = listen();
  announceSignOut();
  expect(heard).toHaveBeenCalledTimes(1);
});
