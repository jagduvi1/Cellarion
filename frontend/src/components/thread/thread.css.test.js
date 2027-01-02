/** What the stylesheets of a thread have to hold to. Read from the files: there is no layout in a component test. */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rulesOf = (file) => [...readFileSync(join(here, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selectors, body]) => ({ selectors: selectors.split(',').map((one) => one.trim()), body }));
const bodyOf = (rules, selector) => rules.filter((rule) => rule.selectors.includes(selector)).map((rule) => rule.body).join(';');

test('the text of a new reply stays in line with the others on a phone: no later rule takes its side padding away', () => {
  const rules = rulesOf('../ReplyCard.css');
  const isNew = rules.findIndex((rule) => rule.selectors.includes('.reply-card--new'));
  expect(rules[isNew].body).toMatch(/margin-inline: -0\.75rem;\s*padding-inline: 0\.75rem/);
  expect(rules.slice(isNew + 1).filter((rule) => rule.selectors.includes('.reply-card') && /padding(-inline)?:/.test(rule.body))).toEqual([]);
});

test('the slider stays on a wide screen to the end of the page: its column is as long as the page, not as the replies', () => {
  const rules = rulesOf('ThreadReplies.css');
  expect(bodyOf(rules, '.thread')).not.toMatch(/position:/);
  expect(bodyOf(rules, '.discussion-detail:has(.thread-side)')).toMatch(/position: relative/);
  expect(bodyOf(rules, '.thread-side')).toMatch(/position: absolute;\s*top: 0;\s*bottom: 0/);
});

test('no touch on the slider begins on words that can go away while it moves', () => {
  const rules = rulesOf('ThreadSlider.css');
  for (const words of ['.thread-slider__here', '.thread-slider__text']) expect(bodyOf(rules, words)).toMatch(/pointer-events: none/);
});
