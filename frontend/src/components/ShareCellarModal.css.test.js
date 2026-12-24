import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'ShareCellarModal.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const declared = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, selectors]) => selectors.split(',').map((s) => s.trim()).includes(selector))
  .map(([, , body]) => body.replace(/\s+/g, ' ')).join(' ');

describe('the question before a cellar is given away', () => {
  // jsdom lays nothing out, so the rules themselves are what a test can hold.
  it('gets a line of its own inside the dialog: both rows around it wrap, and the controls may shrink', () => {
    expect(declared('.share-transfer-confirm')).toContain('flex-basis: 100%');
    expect(declared('.share-member-item:has(.share-transfer-confirm)')).toContain('flex-wrap: wrap');
    expect(declared('.share-member-controls:has(.share-transfer-confirm)')).toContain('flex-wrap: wrap');
    expect(declared('.share-member-controls:has(.share-transfer-confirm)')).toContain('flex-shrink: 1');
  });
});
