/**
 * The row of buttons above the table on a phone. Read from the stylesheet:
 * there is no layout in a component test.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'AnalyticsTable.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selectors: selector.split(',').map((one) => one.trim()), body }));
const bodyOf = (selector) => rules.filter((rule) => rule.selectors.includes(selector)).map((rule) => rule.body).join(';');

test('the buttons wrap, so the last ones are on the screen', () => {
  expect(bodyOf('.at-actions')).toMatch(/flex-wrap:\s*wrap/);
});

test('the menus hang from the row and are never wider than it, wherever their button stands', () => {
  expect(bodyOf('.at-actions')).toMatch(/position:\s*relative/);
  for (const button of ['.at-views', '.at-pin']) expect(bodyOf(button)).not.toMatch(/position:/);
  for (const menu of ['.at-views-popover', '.at-pin-popover']) {
    expect(bodyOf(menu)).toMatch(/max-width:\s*100%/);
    expect(bodyOf(menu)).toMatch(/min-width:\s*min\(\d+px, 100%\)/);
  }
});
