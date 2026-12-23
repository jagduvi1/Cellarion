import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Promises only the stylesheet can break; a jsdom render applies no CSS, so
// they are read from the file.

// fileURLToPath, not URL.pathname: on Windows the latter yields "/C:/...".
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'Tastings.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));

describe('the picture of a result (.tasting-share-card)', () => {
  // The box around the card and the button beside it belong to the page.
  const onTheCard = rules.filter(({ selector }) => /\.tasting-share-(?!outside)/.test(selector));
  const card = rules.find(({ selector }) => selector === '.tasting-share-card').body;
  const declared = (name) => (card.match(new RegExp(`${name}\\s*:\\s*([^;]+);`)) || [])[1];

  test('keeps its text the same size whatever size of text the reader\'s browser is set to', () => {
    const roles = new Set(onTheCard.flatMap(({ body }) => body.match(/--text-[\w-]+/g) || []));
    expect(roles.size).toBeGreaterThan(3);
    for (const role of roles) {
      // Said again on the card: a role taken from the page holds the page's sizes, which grow.
      const size = (declared(role) || '').match(/var\((--font-size-\d+)\)/);
      expect([role, size && declared(size[1])]).toEqual([role, expect.stringMatching(/^\d+px$/)]);
    }
    for (const { selector, body } of onTheCard) expect([selector, body.match(/[\d.]r?em\b/)]).toEqual([selector, null]);
    // A line is never lower than the font of the box it stands in, which without this is the page's.
    expect(card).toMatch(/(^|;)\s*font: var\(--text-/);
  });
});

test('the search field stands clear of what is under it', () => {
  const { body } = rules.find(({ selector }) => selector === '.tastings-search');
  expect(body).toMatch(/margin(-bottom)?:/);
});
