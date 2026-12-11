// Tests for the guard scripts that are ES modules. Node's own runner, so
// the CI job that runs them needs no npm ci:
//
//   node --test scripts/guards.test.mjs
//
// The scanner (repoHygiene.cjs) is tested from backend/src/repoHygiene.test.js.
// The JSX cases of the comment-only proof need esbuild and run with the
// frontend's tests (frontend/src/commentOnlyProof.test.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blankTestTitles, pragmas, cssCode, hashCommentCode, difference } from './check-comment-only.mjs';
import { check, lowered, countLines, CAP } from './check-file-sizes.mjs';
import { parseRef, isFloating, imageRefs, namesImages, judge, exitCode, reportText, EXIT, STALE_DAYS, FROZEN_DAYS } from './check-base-images.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let hasEsbuild = true;
try { createRequire(join(ROOT, 'frontend', 'package.json')).resolve('esbuild'); } catch { hasEsbuild = false; }

test('test titles: only a bare describe/it/test call is blanked', () => {
  assert.equal(blankTestTitles(`test('old name', () => {});`), `test('', () => {});`);
  assert.equal(blankTestTitles(`describe.only("suite", () => {});`), `describe.only("", () => {});`);
  // The input of a regular expression is code, and so is an interpolated title.
  assert.equal(blankTestTitles(`if (RE.test('abc')) run();`), `if (RE.test('abc')) run();`);
  assert.equal(blankTestTitles('test(`case ${n}`, fn);'), 'test(`case ${n}`, fn);');
  assert.equal(blankTestTitles('test(`plain`, fn);'), 'test(``, fn);');
});

test('pragmas: the comments a tool acts on are listed, others are not', () => {
  const text = [
    '/** @jest-environment jsdom */',
    '// an ordinary note',
    'const a = load(/* @vite-ignore */ url);',
    'foo(); // eslint-disable-line no-undef',
    '/* istanbul ignore next */',
  ].join('\n');
  assert.deepEqual(pragmas(text), ['/** @jest-environment jsdom */', '/* @vite-ignore */', '// eslint-disable-line no-undef', '/* istanbul ignore next */']);
  assert.deepEqual(pragmas('// just words\nconst x = 1;\n'), []);
});

test('stylesheets and hash-comment files compare without their comments', () => {
  assert.equal(cssCode('/* old */\n.a { color: red; }\n'), cssCode('/* reworded,\n   on two lines */\n.a {\n  color: red;\n}\n'));
  assert.notEqual(cssCode('.a { color: red; }'), cssCode('.a { color: blue; }'));
  assert.equal(hashCommentCode('# old\nlisten 80;\n\n  # note\nroot /srv;\n'), hashCommentCode('# reworded\n# twice\nlisten 80;\nroot /srv;\n'));
  // A comment that trails code is not stripped, so a change to it shows.
  assert.notEqual(hashCommentCode('listen 80; # old\n'), hashCommentCode('listen 80; # new\n'));
});

test('difference: every kind of file is proven or refused, never skipped', () => {
  assert.equal(difference('frontend/src/a.css', '/* a */.x{top:0}', '/* b */ .x { top: 0 }'), null);
  assert.match(difference('frontend/src/a.css', '.x{top:0}', '.x{top:1}'), /rules changed/);
  assert.equal(difference('frontend/nginx.conf', '# a\ngzip on;\n', '# b\ngzip on;\n'), null);
  assert.match(difference('frontend/nginx.conf', 'gzip on;\n', 'gzip off;\n'), /content changed/);
  assert.equal(difference('scripts/repo-hygiene-baseline.json', '{"a":1}', '{}'), null);
  for (const file of ['package.json', 'frontend/src/locales/en/translation.json', 'README.md', 'docker-compose.yml.bak', 'logo.png']) {
    assert.match(difference(file, 'a', 'b'), /cannot be proven/);
  }
});

test('difference: JavaScript is compared minified, and a pragma is part of the code', { skip: !hasEsbuild && 'esbuild is not installed (cd frontend && npm ci --legacy-peer-deps)' }, () => {
  assert.equal(difference('backend/src/a.js', '// old\nconst a = 1;\nmodule.exports = a;\n', '/* new */\nconst a = 1;\n\nmodule.exports = a;\n'), null);
  assert.match(difference('backend/src/a.js', 'module.exports = 1;\n', 'module.exports = 2;\n'), /code changed/);
  assert.match(difference('backend/src/a.js', 'run(); // eslint-disable-line no-undef\n', 'run();\n'), /pragma/);
  assert.equal(difference('backend/src/a.test.js', `test('old', () => {});\n`, `test('new', () => {});\n`, { testTitles: true }), null);
  assert.match(difference('backend/src/a.test.js', `test('old', () => {});\n`, `test('new', () => {});\n`), /code changed/);
  assert.match(difference('backend/src/a.test.js', `ok(RE.test('abc'));\n`, `ok(RE.test('abd'));\n`, { testTitles: true }), /code changed/);
});

test('file sizes: growth and a shrunk file fail, a broken baseline value fails instead of switching the check off', () => {
  const sizes = { 'big.js': CAP + 100, 'small.js': 10 };
  assert.deepEqual(check(sizes, { 'big.js': CAP + 100 }).errors, []);
  assert.match(check(sizes, { 'big.js': CAP + 50 }).errors[0].message, /grew/);
  assert.match(check(sizes, { 'big.js': CAP + 200 }).errors[0].message, /shrank/);
  assert.match(check(sizes, {}).errors[0].message, /over the/);
  for (const broken of ['x', {}, 0, -5, 1600.5, null]) {
    assert.match(check(sizes, { 'big.js': broken }).errors[0].message, /not a whole number/);
  }
});

test('file sizes: --update lowers, drops what is gone or back under the cap, and never raises', () => {
  const sizes = { 'shrunk.js': CAP + 10, 'under.js': CAP - 1, 'grown.js': CAP + 300 };
  const { next, needRaise } = lowered(sizes, { 'shrunk.js': CAP + 90, 'under.js': CAP + 5, 'gone.js': CAP + 5, 'grown.js': CAP + 200 });
  assert.deepEqual(next, { 'shrunk.js': CAP + 10, 'grown.js': CAP + 200 });
  assert.deepEqual(needRaise, [{ file: 'grown.js', limit: CAP + 200, lines: CAP + 300 }]);
  assert.equal(countLines('a\nb\n'), 2);
  assert.equal(countLines('a\r\nb'), 2);
});

test('base images: a reference splits into registry, repository, tag and digest', () => {
  const sha = `sha256:${'a'.repeat(64)}`;
  assert.deepEqual(parseRef('mongo:7'), { ref: 'mongo:7', host: 'registry-1.docker.io', repo: 'library/mongo', tag: '7', digest: null });
  assert.deepEqual(parseRef(`nginx/nginx-unprivileged:alpine@${sha}`),
    { ref: `nginx/nginx-unprivileged:alpine@${sha}`, host: 'registry-1.docker.io', repo: 'nginx/nginx-unprivileged', tag: 'alpine', digest: sha });
  assert.deepEqual(parseRef('ghcr.io/owner/app:1.2.3'), { ref: 'ghcr.io/owner/app:1.2.3', host: 'ghcr.io', repo: 'owner/app', tag: '1.2.3', digest: null });
  // A port in the host is not a tag, no tag means `latest`, and a bare digest names no tag.
  assert.equal(parseRef('localhost:5000/app').host, 'localhost:5000');
  assert.equal(parseRef('localhost:5000/app').tag, 'latest');
  assert.equal(parseRef(`alpine@${sha}`).tag, null);
});

test('base images: a tag that names one release stays put, any other floats', () => {
  for (const tag of ['v1.59.0', '3.5.1', '1.31.11-alpine']) assert.equal(isFloating(tag), false, tag);
  for (const tag of ['alpine', '7', '24-alpine', '3.14-slim', 'latest', 'postgresql-latest']) assert.equal(isFloating(tag), true, tag);
});

test('base images: a Dockerfile gives its FROM images, a compose file or workflow its image values', () => {
  const dockerfile = [
    'FROM node:24-alpine@sha256:abc AS builder',
    'ARG BASE=alpine',
    'FROM --platform=$BUILDPLATFORM golang:1.25 AS tools',
    'FROM ${BASE}',
    'from builder as again',
    'FROM scratch',
    'FROM nginx/nginx-unprivileged:alpine',
  ].join('\n');
  assert.deepEqual(imageRefs('frontend/Dockerfile', dockerfile), ['node:24-alpine@sha256:abc', 'golang:1.25', 'nginx/nginx-unprivileged:alpine']);
  const compose = [
    'services:',
    '  mongo:',
    '    image: mongo:7@sha256:abc   # pinned',
    '  app:',
    '    image: "ghcr.io/owner/app:${TAG:-latest}"',
    '  search:',
    "    image: 'getmeili/meilisearch:v1.59.0'",
    '      - image: mongo:7@sha256:abc',
  ].join('\n');
  assert.deepEqual(imageRefs('docker-compose.yml', compose), ['mongo:7@sha256:abc', 'getmeili/meilisearch:v1.59.0']);
  for (const path of ['backend/Dockerfile', 'rembg/Dockerfile.gpu', 'docker-compose.yml', 'docker-compose.override.yaml', '.github/workflows/ci.yml']) {
    assert.equal(namesImages(path), true, path);
  }
  for (const path of ['README.md', 'backend/src/Dockerfile.test.js.snap', '.github/dependabot.yml', 'docs/workflows/ci.yml']) {
    assert.equal(namesImages(path), false, path);
  }
});

test('base images: a pin left behind, a tag that stands still and a tag that is gone are findings', () => {
  const now = new Date('2026-06-30T12:00:00Z');
  const daysAgo = (n) => new Date(now - n * 24 * 60 * 60 * 1000).toISOString();
  const pin = { digest: 'sha256:old', tag: 'alpine' };
  const fresh = { digest: 'sha256:new', created: daysAgo(STALE_DAYS - 1) };
  // A newer image a day or two old is Dependabot's to offer; after that it is a finding.
  assert.deepEqual(judge(pin, fresh, fresh, now), []);
  const waiting = { digest: 'sha256:new', created: daysAgo(STALE_DAYS) };
  assert.deepEqual(judge(pin, waiting, waiting, now), [{ kind: 'stale', days: STALE_DAYS }]);
  // The pin IS what the tag points at, and nothing newer ever came.
  const still = { digest: 'sha256:old', created: daysAgo(FROZEN_DAYS) };
  assert.deepEqual(judge(pin, still, still, now), [{ kind: 'frozen', days: FROZEN_DAYS }]);
  assert.deepEqual(judge(pin, { ...still, created: daysAgo(FROZEN_DAYS - 1) }, { created: daysAgo(FROZEN_DAYS - 1) }, now), []);
  // An exact version is old by nature: its repository's `latest` decides, and none means no verdict.
  const exact = { digest: 'sha256:old', tag: 'v1.59.0' };
  assert.deepEqual(judge(exact, still, { created: daysAgo(2) }, now), []);
  assert.deepEqual(judge(exact, still, null, now), []);
  assert.deepEqual(judge(exact, still, { created: daysAgo(FROZEN_DAYS + 5) }, now), [{ kind: 'frozen', days: FROZEN_DAYS + 5 }]);
  // No digest to compare (a workflow's `mongo:7`): only the standing-still rule applies.
  assert.deepEqual(judge({ digest: null, tag: '7' }, waiting, waiting, now), []);
  assert.deepEqual(judge(pin, null, null, now), [{ kind: 'gone' }]);
});

test('base images: an image not read never passes for a clean run, with or without a finding', () => {
  assert.equal(exitCode(0, 0), EXIT.OK);
  assert.equal(exitCode(2, 0), EXIT.FINDING);
  assert.equal(exitCode(0, 1), EXIT.UNREAD);
  assert.equal(exitCode(2, 1), EXIT.FINDING_AND_UNREAD);
  // A crash in Node exits 1: no exit the check chooses on purpose may share it, apart from a finding.
  assert.notEqual(EXIT.BROKEN, EXIT.FINDING);
  assert.notEqual(EXIT.FINDING_AND_UNREAD, EXIT.FINDING);
});

test('base images: the report names the images not read after the findings, and is empty with no finding', () => {
  const finding = '- `node:24` (Dockerfile): the tag or the repository no longer exists.';
  const unread = '- `mongo:7` (docker-compose.yml): registry answered 429.';
  assert.equal(reportText([], []), '');
  assert.equal(reportText([], [unread]), '');
  assert.equal(reportText([finding], []), `${finding}\n`);
  const both = reportText([finding], [unread]);
  assert.ok(both.startsWith(`${finding}\n\nNot read this run`));
  assert.ok(both.endsWith(`${unread}\n`));
});
