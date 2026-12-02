import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect } from 'vitest';
import PENDING from './appLocale.pending.json';

// Dates and numbers follow the app's language through utils/appLocale.js. A
// call that leaves the locale out, or passes undefined or [], follows the
// browser's language instead: toLocaleDateString(), toLocaleString(),
// toLocaleTimeString(), Intl.DateTimeFormat(undefined, …) and the like.
//
// appLocale.pending.json lists the files that still have such calls, with how
// many. The list only shrinks: a file not on it may have none, a file on it no
// more than listed. Lower or remove its entry when you convert a page.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const BROWSER_LOCALE_CALLS = [
  /\.toLocale(?:Date|Time)?String\(\s*(?:(?:undefined|\[\])\s*)?[,)]/g,
  // Intl.DateTimeFormat().resolvedOptions().timeZone reads the browser's time
  // zone, which stays the browser's on purpose.
  /\bIntl\.(?:DateTimeFormat|NumberFormat|RelativeTimeFormat|ListFormat|PluralRules)\(\s*(?:(?:undefined|\[\])\s*)?[,)](?!\.resolvedOptions\(\)\.timeZone)/g,
];

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name.startsWith('__') ? [] : sourceFiles(full);
    return /\.jsx?$/.test(entry.name) && !/\.test\.jsx?$/.test(entry.name) ? [full] : [];
  });
}

function browserLocaleCalls() {
  const counts = {};
  for (const file of sourceFiles(SRC)) {
    const source = fs.readFileSync(file, 'utf8');
    const count = BROWSER_LOCALE_CALLS.reduce((sum, pattern) => sum + (source.match(pattern) || []).length, 0);
    if (count) counts[path.relative(SRC, file).split(path.sep).join('/')] = count;
  }
  return counts;
}

test('dates and numbers are formatted in the app language, not the browser language', () => {
  const found = browserLocaleCalls();
  const problems = [];
  for (const [file, count] of Object.entries(found)) {
    const allowed = PENDING[file] || 0;
    if (count > allowed) {
      problems.push(`${file}: ${count} call(s) without the app locale, ${allowed} allowed. Use formatDate, formatTime, formatDateTime or formatNumber from utils/appLocale.js.`);
    }
  }
  for (const [file, allowed] of Object.entries(PENDING)) {
    const count = found[file] || 0;
    if (count < allowed) {
      problems.push(`${file}: ${count} call(s) left, ${allowed} listed. Lower its entry in utils/appLocale.pending.json${count ? '' : ', or remove it'}.`);
    }
  }
  expect(problems).toEqual([]);
// It reads every source file: a full run on a busy machine can be slow.
}, 30000);
