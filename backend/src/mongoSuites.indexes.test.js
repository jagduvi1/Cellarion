/**
 * The real-MongoDB suites that drop their database must build the unique
 * indexes they rely on with syncIndexes(), not init().
 *
 * Mongoose starts building a model's indexes when the model loads. A suite
 * that then drops its database can undo that build: init() only returns the
 * promise of the build that already ran, so it neither waits for a rebuild nor
 * makes one, and a test that expects a duplicate refused gets it accepted.
 * syncIndexes() builds them after the drop.
 *
 * This reads the source of every test that calls dropDatabase and fails on
 * init() of a model that has a unique index.
 */
const fs = require('fs');
const path = require('path');

const SRC = __dirname;
const MODELS = path.join(SRC, 'models');

function testFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) testFiles(full, out);
    else if (entry.name.endsWith('.test.js')) out.push(full);
  }
  return out;
}

/** The model files (names without .js) that declare a unique index. */
function uniqueIndexModels() {
  const names = new Set();
  for (const file of fs.readdirSync(MODELS)) {
    if (!file.endsWith('.js') || file.endsWith('.test.js')) continue;
    const exported = require(path.join(MODELS, file));
    const indexes = exported && exported.schema && typeof exported.schema.indexes === 'function' ? exported.schema.indexes() : [];
    if (indexes.some(([, options]) => options && options.unique)) names.add(file.slice(0, -'.js'.length));
  }
  return names;
}

/** The model files a test calls init() on, by the variable or the inline require it uses. */
function initCalls(text) {
  const variables = new Map();
  for (const m of text.matchAll(/(\w+)\s*=\s*require\(\s*['"][^'"]*\/models\/(\w+)['"]\s*\)/g)) variables.set(m[1], m[2]);
  const calls = [];
  for (const m of text.matchAll(/\b(\w+)\.init\(\)/g)) if (variables.has(m[1])) calls.push({ model: variables.get(m[1]), call: `${m[1]}.init()` });
  for (const m of text.matchAll(/require\(\s*['"][^'"]*\/models\/(\w+)['"]\s*\)\.init\(\)/g)) calls.push({ model: m[1], call: `require('.../models/${m[1]}').init()` });
  return calls;
}

const dropSuites = testFiles(SRC).filter((file) => /dropDatabase/.test(fs.readFileSync(file, 'utf8')));

test('the scan finds the suites that drop their database', () => {
  expect(dropSuites.length).toBeGreaterThan(0);
});

test('no suite that drops its database calls init() on a model with a unique index; it uses syncIndexes()', () => {
  const unique = uniqueIndexModels();
  const offenders = [];
  for (const file of dropSuites) {
    for (const { model, call } of initCalls(fs.readFileSync(file, 'utf8'))) {
      if (unique.has(model)) offenders.push(`${path.relative(SRC, file).split(path.sep).join('/')}: ${call} (${model} has a unique index)`);
    }
  }
  expect(offenders).toEqual([]);
});
