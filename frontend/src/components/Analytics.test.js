import { render, waitFor } from '@testing-library/react';
import { Helmet, HelmetProvider } from 'react-helmet-async';
import Analytics, { beforeReport } from './Analytics';

// The tracker is loaded on public pages only. A page whose address carries a
// secret, or that belongs to a person's own data, never loads it.

// Each test has an analytics address of its own: a script the page loaded once
// is not put in the head a second time, so a shared address would hide a
// tracker that a later test should have seen.
let port = 3100;
const tracker = () => document.head.querySelector(`script[src$=":${port}/script.js"]`);
const probe = () => document.head.querySelector('meta[name="probe"]');
// A tag of the test's own goes into the head the same way the tracker's does:
// once it is there, whatever the page puts in the head is in.
const renderAt = async (path) => {
  window.history.pushState({}, '', path);
  const rendered = render(
    <HelmetProvider>
      <Helmet><meta name="probe" content={path} /></Helmet>
      <Analytics />
    </HelmetProvider>,
  );
  await waitFor(() => expect(probe() && probe().getAttribute('content')).toBe(path));
  return rendered;
};

beforeEach(() => {
  port += 1;
  // The site and its analytics share a base domain, as on the hosted version.
  vi.stubEnv('VITE_UMAMI_URL', `${window.location.protocol}//${window.location.hostname}:${port}`);
  vi.stubEnv('VITE_UMAMI_WEBSITE_ID', '00000000-0000-4000-8000-000000000000');
});
afterEach(() => {
  vi.unstubAllEnvs();
  window.history.pushState({}, '', '/');
});

test('a public page loads the tracker, without query strings or fragments', async () => {
  await renderAt('/blog');
  expect(tracker()).not.toBeNull();
  expect(tracker().getAttribute('data-exclude-search')).toBe('true');
  expect(tracker().getAttribute('data-exclude-hash')).toBe('true');
});

test.each([
  ['the join link, whose code lets anyone in', '/tastings/join/JOINCODEJOINCODEJOINCO'],
  ['a guest\'s tasting', '/tastings/guest/65f000000000000000000001'],
  ['a member\'s tasting', '/tastings/65f000000000000000000001'],
  ['the list of tastings', '/tastings'],
  // The router opens the page whatever the case of the address, and reads what is escaped in it.
  ['the join link in capitals', '/Tastings/JOIN/JOINCODEJOINCODEJOINCO'],
  ['the join link with a letter escaped', '/%74astings/join/JOINCODEJOINCODEJOINCO'],
  ['a password reset in capitals', '/Reset-Password'],
  ['the approve screen of an add-on, whose address holds the request', '/add-ons/connect?client_id=addon_1&state=s'],
  ['an address nobody can read', '/%E0%A4%A'],
])('%s is not tracked', async (what, path) => {
  await renderAt(path);
  expect(tracker()).toBeNull();
});

test('what is reported after the page a visit starts on is asked about too: nothing of a tasting or an add-on\'s approve screen, and not that somebody came from one', async () => {
  await renderAt('/blog');
  // The tracker looks the function up on the window by the name in its tag.
  const asks = window[tracker().getAttribute('data-before-send')];
  expect(asks).toBe(beforeReport);

  const at = (path, referrer = '') => ({ website: 'w', title: 'Cellarion', url: `${window.location.origin}${path}`, referrer });
  for (const path of ['/tastings/join/JOINCODEJOINCODEJOINCO', '/tastings/guest/65f000000000000000000001', '/tastings/65f000000000000000000001', '/tastings', '/Tastings/join/JOINCODE', '/TASTINGS', '/t%41stings/join/JOINCODE', '/add-ons/connect', '/add-ons/connect?client_id=addon_1', '/Add-Ons/Connect/']) {
    expect(asks('event', at(path))).toBeNull();
    // The page after it: counted, without where the visitor came from.
    expect(asks('event', at('/blog', path))).toEqual(at('/blog'));
  }
  expect(asks('event', { ...at('/tastings/join/X'), name: 'signup' })).toBeNull();
  // Everything else goes as it is, a page whose name only begins the same with it.
  for (const other of [at('/tastings-at-home', 'https://example.org/tastings-in-town'), at('/add-ons', '/add-ons/connected')]) {
    expect(asks('event', other)).toBe(other);
  }
  // One that does not say its page is judged by the page there is.
  expect(asks('identify', { website: 'w' })).toEqual({ website: 'w' });
  window.history.pushState({}, '', '/tastings/join/X');
  expect(asks('identify', { website: 'w' })).toBeNull();
});

test('without the build-time settings nothing is loaded anywhere', async () => {
  vi.stubEnv('VITE_UMAMI_WEBSITE_ID', '');
  await renderAt('/blog');
  expect(tracker()).toBeNull();
});

test('an admin page is not tracked either', async () => {
  await renderAt('/admin/wines');
  expect(tracker()).toBeNull();
});
