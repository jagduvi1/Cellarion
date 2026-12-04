import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { test, expect } from 'vitest';
import PENDING from './typography.pending.json';

// Text sizes, weights and families come from the type scale in index.css:
// a stylesheet sets `font: var(--text-meta);` (or another role), not its own
// font-size. This counts, per stylesheet, the declarations that still set a
// raw value:
//   - font-size, font-family or the font shorthand with anything but a var()
//   - font-weight other than 400, 500, 600 or normal
// inherit, initial, unset and revert are fine everywhere.
//
// typography.pending.json lists the files that still have such declarations,
// with how many. The list only shrinks: a file not on it may have none, a file
// on it no more than listed. Lower or remove its entry when you move a page
// to the roles.
//
// A size that has to stay outside the scale, such as a rack slot number that
// does not fit at 12px, carries the comment `type-scale: exception` with the
// reason on the same line, and is not counted.

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCALE_FILE = 'index.css';
const EXCEPTION = 'type-scale: exception';

const DECLARATION = /(?<![-\w])(font-size|font-weight|font-family|font)\s*:\s*([^;{}]+)/g;
const KEYWORD = /^(?:inherit|initial|unset|revert)$/;
const VARIABLE = /^var\(\s*--[\w-]+\s*\)$/;
const SCALE_WEIGHT = /^(?:400|500|600|normal)$/;

function rawFontDeclarations(css) {
  const exceptionLines = new Set();
  css.split('\n').forEach((line, i) => {
    if (line.includes(EXCEPTION)) exceptionLines.add(i + 1);
  });
  // Blank the comments but keep their line breaks, so line numbers still match.
  const code = css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
  const found = [];
  for (const match of code.matchAll(DECLARATION)) {
    const property = match[1];
    const value = match[2].replace(/!important/, '').trim();
    const line = code.slice(0, match.index).split('\n').length;
    if (exceptionLines.has(line)) continue;
    if (KEYWORD.test(value) || VARIABLE.test(value)) continue;
    if (property === 'font-weight' && SCALE_WEIGHT.test(value)) continue;
    found.push({ line, property, value });
  }
  return found;
}

function stylesheets(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name.startsWith('__') ? [] : stylesheets(full);
    return entry.name.endsWith('.css') ? [full] : [];
  });
}

function countsPerFile() {
  const counts = {};
  for (const file of stylesheets(SRC)) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel === SCALE_FILE) continue;
    const count = rawFontDeclarations(fs.readFileSync(file, 'utf8')).length;
    if (count) counts[rel] = count;
  }
  return counts;
}

test('a raw value is counted, a role, a keyword or a scale weight is not', () => {
  const css = [
    '.a { font-size: 0.85rem; }',
    '.b { font: var(--text-meta); }',
    '.c { font-weight: 700; font-weight: 600; }',
    '.d { font-family: var(--font-heading); font-family: monospace; }',
    '.e { font-size: inherit; --font-size-100: 0.75rem; }',
    '.f { font: 500 14px/1.4 Inter; }',
    '/* font-size: 2rem; */',
    '.g { font-size: 11px; } /* type-scale: exception: rack slot numbers */',
    '.h { font-size: 13px !important; }',
  ].join('\n');
  expect(rawFontDeclarations(css).map((d) => `${d.line} ${d.property}`)).toEqual([
    '1 font-size',
    '3 font-weight',
    '4 font-family',
    '6 font',
    '9 font-size',
  ]);
});

test('stylesheets take text styles from the type scale, and the pending list only shrinks', () => {
  const found = countsPerFile();
  const problems = [];
  for (const [file, count] of Object.entries(found)) {
    const allowed = PENDING[file] || 0;
    if (count > allowed) {
      problems.push(`${file}: ${count} raw font value(s), ${allowed} allowed. Use a text role from index.css, such as font: var(--text-meta).`);
    }
  }
  for (const [file, allowed] of Object.entries(PENDING)) {
    const count = found[file] || 0;
    if (count < allowed) {
      problems.push(`${file}: ${count} raw font value(s) left, ${allowed} listed. Lower its entry in styles/typography.pending.json${count ? '' : ', or remove it'}.`);
    }
  }
  expect(problems).toEqual([]);
});
