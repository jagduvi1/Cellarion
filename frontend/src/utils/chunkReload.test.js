import { importOptional, reloadForMissingChunk } from './chunkReload';

// A code file that cannot be fetched. A page's own code: the app is reloaded
// once onto the build that is served now. Code nobody asked for: nothing.

let reload;
const realLocation = window.location;
beforeEach(() => {
  window.sessionStorage.clear();
  reload = vi.fn();
  // jsdom's location.reload cannot be replaced; the whole object can.
  delete window.location;
  window.location = { reload, href: 'https://cellarion.app/' };
  window.addEventListener('vite:preloadError', reloadForMissingChunk);
});
afterEach(() => {
  window.removeEventListener('vite:preloadError', reloadForMissingChunk);
  window.location = realLocation;
  vi.useRealTimers();
});

/** An import() as a production build runs it: the event first, then the error, unless somebody cancelled it. */
const failingImport = async () => {
  await Promise.resolve();
  const event = new Event('vite:preloadError', { cancelable: true });
  window.dispatchEvent(event);
  if (!event.defaultPrevented) throw new TypeError('Failed to fetch dynamically imported module');
  return undefined;
};

test('the missing code of a page reloads the app, once in half a minute', async () => {
  vi.useFakeTimers({ now: new Date('2027-01-15T20:00:00Z') });
  await expect(failingImport()).resolves.toBeUndefined();
  expect(reload).toHaveBeenCalledTimes(1);
  // The file is missing on the new build too: say so rather than reload for ever.
  await expect(failingImport()).rejects.toThrow(/dynamically imported/);
  expect(reload).toHaveBeenCalledTimes(1);
  vi.setSystemTime(new Date('2027-01-15T20:01:00Z'));
  await failingImport();
  expect(reload).toHaveBeenCalledTimes(2);
});

test('code the page can do without never reloads it: it is answered with nothing', async () => {
  await expect(importOptional(failingImport)).resolves.toBeNull();
  expect(reload).not.toHaveBeenCalled();
  // And only while it is on its way: a page that fails after it is reloaded for.
  await failingImport();
  expect(reload).toHaveBeenCalledTimes(1);
});

test('optional code that is there is handed over as it is', async () => {
  const mod = { default: () => null };
  await expect(importOptional(() => Promise.resolve(mod))).resolves.toBe(mod);
});
