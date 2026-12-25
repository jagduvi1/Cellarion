import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'LandingPage.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// jsdom lays nothing out, so the rule itself is what a test can hold.
it('the links at the foot of the front page wrap, or a phone gets a page twice its width', () => {
  const [, body] = css.match(/\.landing-footer-links\s*\{([^}]*)\}/);
  expect(body).toMatch(/flex-wrap:\s*wrap/);
});
