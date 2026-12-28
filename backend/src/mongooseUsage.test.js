/**
 * Three ways of calling Mongoose that fail when the code runs, not when it is
 * written: this reads the source of every module and names each one it finds.
 *
 * - A pre hook that takes `next`. Mongoose passes none, so `next()` throws and
 *   the save it guards never happens. A hook returns, or throws, instead.
 * - An update written as a pipeline (an array) without `updatePipeline: true`.
 *   Mongoose refuses the call. Most unit tests mock the model and pass anyway,
 *   and many callers only log the error, so nothing shows until a member's
 *   action does nothing.
 * - The option `new` (or `returnOriginal`). It still works and prints a warning
 *   on every call: `returnDocument: 'after'` or `'before'` says the same.
 *
 * An update that is built somewhere else (a variable, the answer of a function)
 * cannot be judged here. For those the suites on a real MongoDB are the check,
 * and config/db.js lets the server take a pipeline the call forgot to mark.
 */
const fs = require('fs');
const path = require('path');
const { parse } = require('@babel/parser');

const SRC = __dirname;
const UPDATES = new Set(['findOneAndUpdate', 'findByIdAndUpdate', 'updateOne', 'updateMany']);

// Calls on the driver's own collection, which takes a pipeline as it is, where
// the code does not show that it is one. Each with what the object is.
const DRIVER_COLLECTIONS = {
  'scripts/migrate-suspect-decisions.js': '`col` is mongoose.connection.collection(…)',
};

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) out.push(full);
  }
  return out;
}

const rel = (file) => path.relative(SRC, file).split(path.sep).join('/');

function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
    else if (value && typeof value.type === 'string') walk(value, visit);
  }
}

const keyName = (property) => property.key && (property.key.name ?? property.key.value);
const hasKey = (object, name) => object.properties.some((property) => keyName(property) === name);
const isFunction = (node) => node && /Function(Expression|Declaration)?$/.test(node.type);

/** `x.collection.updateOne(…)` and `db.collection('x').updateOne(…)`: the driver, not Mongoose. */
function onDriverCollection(callee) {
  const on = callee.object;
  if (on.type === 'MemberExpression' && on.property.name === 'collection') return true;
  return on.type === 'CallExpression' && on.callee.type === 'MemberExpression' && on.callee.property.name === 'collection';
}

/** What one file does of the three, as { hooks, pipelines, options }: lists of line numbers. */
function findingsIn(file) {
  const found = { hooks: [], pipelines: [], options: [] };
  const ast = parse(fs.readFileSync(file, 'utf8'), {
    sourceType: 'unambiguous', errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true,
  });
  walk(ast.program, (node) => {
    if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') return;
    const { callee } = node;
    if (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') return;
    const line = node.loc.start.line;
    const args = node.arguments;

    if (callee.property.name === 'pre' && args[0] && (args[0].type === 'StringLiteral' || args[0].type === 'ArrayExpression' || args[0].type === 'RegExpLiteral')) {
      const hook = args[args.length - 1];
      const takesNext = isFunction(hook) && hook.params.some((param) => param.name === 'next');
      if (takesNext || args.some((arg) => arg.type === 'BooleanLiteral')) found.hooks.push(line);
    }

    if (!UPDATES.has(callee.property.name)) return;
    const [, update, options] = args;
    for (const arg of args.slice(1)) {
      if (arg.type === 'ObjectExpression' && (hasKey(arg, 'new') || hasKey(arg, 'returnOriginal'))) found.options.push(line);
    }
    if (!update || update.type !== 'ArrayExpression' || onDriverCollection(callee)) return;
    const marked = options && options.type === 'ObjectExpression'
      && options.properties.some((property) => keyName(property) === 'updatePipeline' && property.value.type === 'BooleanLiteral' && property.value.value === true);
    if (!marked) found.pipelines.push(line);
  });
  return found;
}

describe('how the code calls Mongoose', () => {
  let all;
  beforeAll(() => {
    all = sourceFiles(SRC).map((file) => ({ file: rel(file), ...findingsIn(file) }));
  });
  const named = (kind, skip = {}) => all
    .filter((entry) => !(entry.file in skip))
    .flatMap((entry) => entry[kind].map((line) => `${entry.file}:${line}`));

  test('no pre hook takes next', () => {
    expect(named('hooks')).toEqual([]);
  });

  test('every update pipeline says updatePipeline: true', () => {
    expect(named('pipelines', DRIVER_COLLECTIONS)).toEqual([]);
  });

  test('every listed driver collection still needs its entry', () => {
    const stale = Object.keys(DRIVER_COLLECTIONS).filter((file) => !all.some((entry) => entry.file === file && entry.pipelines.length));
    expect(stale).toEqual([]);
  });

  test('no update asks for the new document with `new` or `returnOriginal`', () => {
    expect(named('options')).toEqual([]);
  });

  test('it finds each of them in code written the old way', () => {
    const sample = path.join(require('os').tmpdir(), `mongoose-usage-${process.pid}.js`);
    fs.writeFileSync(sample, [
      "schema.pre('save', function (next) { next(); });",
      "schema.pre('save', true, function (next, done) { next(); done(); });",
      "schema.pre('save', async function () { this.x = 1; });",
      'Model.updateOne({}, [{ $set: { a: 1 } }]);',
      'Model.updateOne({}, [{ $set: { a: 1 } }], { updatePipeline: true });',
      "Model.collection.updateMany({}, [{ $set: { a: 1 } }]);",
      "db.collection('rows').updateMany({}, [{ $set: { a: 1 } }]);",
      'Model.findOneAndUpdate({}, { $set: { a: 1 } }, { new: true });',
      "Model.findOneAndUpdate({}, { $set: { a: 1 } }, { returnDocument: 'after' });",
    ].join('\n'));
    try {
      expect(findingsIn(sample)).toEqual({ hooks: [1, 2], pipelines: [4], options: [8] });
    } finally {
      fs.unlinkSync(sample);
    }
  });
});
