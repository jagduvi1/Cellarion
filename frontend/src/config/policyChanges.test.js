/**
 * What changed in the Privacy Policy: a new version cannot go out without a word
 * on it, and a member is told what is new since the version they accepted.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { changesSince, policyChanges } from './policyChanges';

const src = join(dirname(fileURLToPath(import.meta.url)), '..');
const t = (key, fallback) => fallback;
const all = policyChanges(t);

test('the newest version is the one the server asks for and the page shows, and it says what changed', () => {
  const legal = readFileSync(join(src, '../../backend/src/config/legal.js'), 'utf8');
  const page = readFileSync(join(src, 'pages/PrivacyPolicy.js'), 'utf8');
  const [, asked] = legal.match(/CURRENT_PRIVACY_POLICY_VERSION = '([^']+)'/);
  const [, shown] = page.match(/Version ([\d.-]+)</);
  expect([asked, shown]).toEqual([all[0].version, all[0].version]);
  expect(all[0].items.length).toBeGreaterThan(0);
});

test('newest first, each version once, and no change without words', () => {
  const versions = all.map(({ version }) => version);
  expect(versions).toEqual([...new Set(versions)].sort().reverse());
  for (const { version, items } of all) expect([version, items.every((item) => item.trim().length > 20)]).toEqual([version, true]);
});

test('a member reads what is new since the version they accepted, and that there is more when it is older than the list', () => {
  expect(changesSince(t, all[1].version)).toEqual({ items: all[0].items, hasOlder: false });
  expect(changesSince(t, all[2].version)).toEqual({ items: [...all[0].items, ...all[1].items], hasOlder: false });
  expect(changesSince(t, '2026-06-01')).toEqual({ items: all.flatMap(({ items }) => items), hasOlder: true });
  expect(changesSince(t, all[0].version)).toEqual({ items: [], hasOlder: false });
});
