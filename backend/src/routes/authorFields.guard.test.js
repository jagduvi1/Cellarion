/**
 * Who pays for Cellarion is nobody else's business: the author of a post, a
 * reply or a review is sent with a name and a Cellar Cred tier, never with the
 * plan. A supporter gets nothing in return, a mark by the name included.
 */
const fs = require('fs');
const path = require('path');

test.each(['routes', 'services'])('nothing in %s sends the plan of an author', (folder) => {
  const dir = path.join(__dirname, '..', folder);
  const offenders = [];
  let checked = 0;
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'))) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const [, fields] of source.matchAll(/'([^'\n]*contribution\.tier[^'\n]*)'/g)) {
      checked += 1;
      if (/\bplan\b/.test(fields)) offenders.push(`${file}: ${fields}`);
    }
  }
  expect(checked).toBeGreaterThan(0);
  expect(offenders).toEqual([]);
});
