/**
 * What Tastings.css promises where no component test can see it: what lies on
 * the paper beside a scoring sheet, that a field being typed in is in view, and
 * that the picture of a result is the same size on every phone. Read from the stylesheet, as styles/preWrapWordBreak.test.js does.
 */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GUESS_FIELDS } from '../../config/tastings';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'Tastings.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const print = css.slice(css.indexOf('@media print'));

/** The declarations of the first rule with this selector: { property: value }. */
function rule(selector, source = css) {
  const at = source.search(new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`));
  if (at === -1) return null;
  const body = source.slice(source.indexOf('{', at) + 1, source.indexOf('}', at));
  return Object.fromEntries(body.split(';').filter((line) => line.trim()).map((line) => {
    const colon = line.indexOf(':');
    return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
  }));
}
// Every rule of it: { selector, body }.
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
const rem = (length) => { expect(length).toMatch(/^[\d.]+rem$/); return parseFloat(length); };

describe('on paper', () => {
  // The host prints from the tab that shows the key. A browser drops a rule
  // whose selector it does not know, so the one rule that keeps the key off
  // the paper asks for nothing newer than a class.
  test('the page beside the sheet is hidden by a class, never by :has()', () => {
    expect(rule('.tasting-printing .tasting-page > :not(.tasting-print)', print)).toEqual({ display: 'none !important' });
    expect(print).not.toContain(':has(');
  });

  test('a column heading is never broken inside a word, and with everything guessed each column still has its share of the page', () => {
    expect(rule('.tasting-print-sheet thead th', print)['overflow-wrap']).toBe('normal');
    const share = (column) => parseFloat(rule(`.tasting-print-sheet--guessing .tasting-print-${column}`, print).width);
    // Past 100 a browser takes the room from the last column, the notes.
    expect(share('letter') + share('score') + GUESS_FIELDS.length * share('guess') + share('notes')).toBeLessThanOrEqual(100);
    // A name is written in it, where the score is a number.
    expect(share('guess')).toBeGreaterThan(share('score'));
  });

  test('"Average rank 1" stands on one line: the wine\'s name is what gives way to it', () => {
    expect(rule('.tasting-print-ranking td', print)['white-space']).toBe('nowrap');
    expect(rule('.tasting-print th,\n  .tasting-print td', print)['overflow-wrap']).toBe('anywhere');
  });
});

test('a name somebody typed without a space breaks at the edge, in a dialog and in the list of people', () => {
  // `anywhere`, not `break-word`: only that lets a dialog's title, which stands in a row, be narrower than the word.
  for (const selector of ['.tasting-breaks', '.tasting-confirm-line', '.tasting-group .confirm-modal__label']) expect(rule(selector)['overflow-wrap']).toBe('anywhere');
});

test('who has paid is ticked by the whole name: two people whose names begin alike are told apart on a phone', () => {
  const name = rule('.tasting-cost-person .tasting-switch span');
  expect(name['overflow-wrap']).toBe('anywhere');
  for (const cut of ['white-space', 'text-overflow', 'overflow']) expect([cut, name[cut]]).toEqual([cut, undefined]);
});

test('a word of forty letters breaks in the list under the field too, where it is offered as it was typed', () => {
  expect(rule('.tasting-pick-found li')['overflow-wrap']).toBe('anywhere');
});

test('a flavour the field could not take is marked for the eye, not for a screen reader alone', () => {
  const marked = rule('.tasting-pick .input[aria-invalid="true"]');
  expect(marked).toEqual({ 'border-color': 'var(--color-danger)', background: 'var(--color-danger-bg)' });
  expect(marked).toEqual(rule('.tasting-paper-score[aria-invalid="true"]'));
});

test('the room a list in a question keeps has the space above its first line in it', () => {
  expect(rule('.tasting-confirm-list')).toEqual({ display: 'flow-root' });
});

test('a score moved to backwards is not left behind the names, which stay in view over the scrolling grid', () => {
  const name = rule('.tasting-paper tbody th');
  const cell = rule('.tasting-paper td');
  const names = rem(name['max-width']) + rem(cell.padding) + rem(name['padding-right']);
  expect(rem(rule('.tasting-paper-scroll')['scroll-padding-left'] || '0rem')).toBeGreaterThanOrEqual(names - 0.25);
});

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

test('a wine brought into view has its name below the clock and the notch, not behind them', () => {
  expect(rule('.tasting-table')['scroll-margin-top']).toBe('env(safe-area-inset-top, 0px)');
});

test('what is tapped is a thumb high, and the space beside a tick is a part of it', () => {
  const picker = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../components/WinePicker.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const heights = {
    tick: rule('.tasting-switch')['min-height'],
    arrow: rule('.tasting-icon-btn').height,
    letter: rule('.tasting-dot').height,
    cross: rule('.tasting-chosen button').height,
    found: rule('.wine-picker__option', picker)['min-height'],
  };
  for (const [what, height] of Object.entries(heights)) expect([what, rem(height) >= 2.5]).toEqual([what, true]);
  // A margin between two rows belongs to neither.
  expect(rule('.tasting-switch').margin).toBeUndefined();
  expect(rule('.tasting-guess-setup li .tasting-switch')).toEqual({ flex: '1', 'align-self': 'stretch' });
  // A line of 20 px that opens something, and the space above and below it.
  const [above] = rule('.tasting-ranked-all summary,\n.tasting-answer summary').padding.split(' ');
  expect(20 + 2 * 16 * rem(above)).toBeGreaterThanOrEqual(40);
});

test('nothing under the score moves as the field it is typed in turns back into the number', () => {
  const number = rule('.tasting-score-number');
  const [above] = rule('.tasting-score-value').padding.split(' ');
  const size = rem(number['font-size']) * Number(number['line-height']) + 2 * rem(above);
  expect(size).toBeGreaterThan(rem(rule('.tasting-score-field')['min-height']));
  expect(rem(rule('.tasting-score-row')['min-height'])).toBeCloseTo(size, 3);
});

test('the search field stands clear of what is under it', () => {
  const { body } = rules.find(({ selector }) => selector === '.tastings-search');
  expect(body).toMatch(/margin(-bottom)?:/);
});
