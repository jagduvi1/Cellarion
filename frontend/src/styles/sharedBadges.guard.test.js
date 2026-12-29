import fs from 'fs';
import path from 'path';

// A wine type and a drink-window phase have one colour in the app. Page
// stylesheets load one by one as pages open and all stay loaded, so a second
// set of rules for the same class makes the colour depend on which page was
// opened first, and a set in one page's stylesheet is missing on the others.
// The rules live in Layout.css, which every page has.

const SRC = path.resolve(__dirname, '..');
const cssFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return cssFiles(p);
  return e.name.endsWith('.css') ? [p] : [];
});
const filesWith = (re) => cssFiles(SRC)
  .filter((f) => re.test(fs.readFileSync(f, 'utf8')))
  .map((f) => path.relative(SRC, f).split(path.sep).join('/'));

test('the wine type pills are coloured in one place', () => {
  expect(filesWith(/^\.wine-type-pill\.\S+\s*[{,]/m)).toEqual(['components/Layout.css']);
});

test('the drink-window phases are coloured in one place', () => {
  expect(filesWith(/^\.maturity-badge--(not-ready|early|peak|late|declining|none|pending)\b\s*[{,]/m)).toEqual(['components/Layout.css']);
});

test('an open and a reserved bottle are coloured in one place', () => {
  expect(filesWith(/^\.(open-bottle-badge--(ok|soon|past)|reserved-badge)\s*[{,]/m)).toEqual(['components/Layout.css']);
});
