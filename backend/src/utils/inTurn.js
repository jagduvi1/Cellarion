/**
 * Work with the same key runs one after the other, in the order it was asked for: for a
 * limit that is read first and used up later, which requests at the same moment would all
 * read as free. In memory, so it holds within one process, and the app is one.
 */
const last = new Map(); // key → a promise that never fails, settled when the work before is done

async function inTurn(key, work) {
  const before = last.get(key) || Promise.resolve();
  const mine = before.then(work);
  const done = mine.then(() => {}, () => {});
  last.set(key, done);
  try {
    return await mine;
  } finally {
    if (last.get(key) === done) last.delete(key);
  }
}

module.exports = inTurn;
