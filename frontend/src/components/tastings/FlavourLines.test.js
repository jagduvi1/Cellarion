import { render } from '@testing-library/react';
import en from '../../locales/en/translation.json';

// The flavours of a revealed wine. The texts come from the English locale, not
// from the code: most of them belong to other pages, where one that is taken
// away would take this one's along.

const text = (key, second) => {
  const said = key.split('.').reduce((node, part) => node?.[part], en);
  if (typeof said !== 'string') throw new Error(`${key} is not in the English locale`);
  return said.replace(/\{\{(\w+)\}\}/g, (_, name) => second[name]);
};
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: text, i18n: { language: 'en' } }) }));

const { default: FlavourLines, FlavourGlance } = await import('./FlavourLines');

const flavours = (over = {}) => ({
  tasters: 7,
  group: [{ name: 'cherry', count: 5, mine: true }, { name: 'leather', count: 3, mine: false }, { name: 'vanilla', count: 2, mine: false }, { name: 'smoke', count: 2, mine: false }],
  mine: [{ name: 'Cherries', count: 5 }, { name: 'våt ull', count: 1 }],
  profile: { source: 'ai', lang: 'en', words: [{ name: 'dark cherry', count: 5, mine: true }, { name: 'rose', count: 0, mine: false }] },
  ...over,
});
/** Each row as it is seen: its name, and its words with the count beside them and a check on the reader's own. */
const rows = () => [...document.querySelectorAll('dl > div')].map((row) => [
  row.querySelector('dt').textContent.trim(),
  [...row.querySelectorAll('.tasting-flavour')].map((chip) => `${chip.querySelector('svg') ? '✓ ' : ''}${chip.querySelector('span').textContent}${chip.querySelector('[aria-hidden="true"]:not(svg)')?.textContent ? ` ${chip.querySelector('[aria-hidden="true"]:not(svg)').textContent}` : ''}`),
]);
/** What a screen reader says of a chip: the count as one of how many, and whose it is in a word. */
const spoken = (chip) => [...chip.childNodes].filter((node) => !(node.nodeType === 1 && node.getAttribute('aria-hidden') === 'true')).map((node) => node.textContent).join('').trim();

test('counts, the mark with its hidden text, and the profile row with its badge', () => {
  render(<FlavourLines flavours={flavours()} />);
  expect(rows()).toEqual([
    ['Group', ['✓ cherry 5', 'leather 3', 'vanilla 2', 'smoke 2']],
    // My own word that nobody else chose needs no number.
    ['You', ['Cherries 5', 'våt ull']],
    ['Tasting profile AI-generated', ['✓ dark cherry 5', 'rose']],
  ]);
  const chips = [...document.querySelectorAll('.tasting-flavour')];
  expect([spoken(chips[0]), spoken(chips[1]), spoken(chips.at(-1))]).toEqual(['cherry 5 of 7, You', 'leather 3 of 7', 'rose']);
  // Told apart by a mark and a word, and filled too.
  expect(chips.filter((chip) => chip.className.includes('--mine')).map(spoken)).toEqual(['cherry 5 of 7, You', 'dark cherry 5 of 7, You']);
  expect(document.querySelector('.help-text').textContent).toBe('Group: the words at least two tasters chose, and how many chose each.');
  expect(document.body.textContent).not.toMatch(/correct|right answer|sommelier/i);
});

test('a profile that is shown in another language says which', () => {
  render(<FlavourLines flavours={flavours({ profile: { source: 'curator', lang: 'sv', words: [{ name: 'körsbär', en: 'cherry', count: 5, mine: true }] } })} />);
  expect(rows().at(-1)).toEqual(['Tasting profile Curator-verified', ['✓ körsbär 5']]);
  expect(document.querySelector('[lang="sv"]').textContent).toBe('körsbär');
});

test('no profile row for a guest', () => {
  render(<FlavourLines flavours={flavours({ profile: null })} />);
  expect(rows().map(([name]) => name)).toEqual(['Group', 'You']);
  expect(document.body.textContent).not.toMatch(/Tasting profile|AI-generated/);
});

test('no block when nobody named a flavour, no group of one, and a dash where no two chose the same', () => {
  const none = render(<><FlavourLines flavours={null} /><FlavourGlance flavours={null} /><FlavourGlance flavours={undefined} /></>);
  expect(none.container.innerHTML).toBe('');
  none.unmount();
  const alone = render(<FlavourLines flavours={flavours({ tasters: 1, group: [], mine: [{ name: 'tar', count: 1 }], profile: null })} />);
  expect([rows(), document.querySelector('.help-text')]).toEqual([[['You', ['tar']]], null]);
  alone.unmount();
  render(<FlavourLines flavours={flavours({ tasters: 3, group: [], mine: [], profile: null })} />);
  expect([rows(), document.querySelector('dd').textContent, Boolean(document.querySelector('.help-text'))]).toEqual([[['Group', []]], '–', true]);
});

test('the glance is the group\'s three most common words, and nothing where no two chose the same', () => {
  const { rerender, container } = render(<FlavourGlance flavours={flavours()} />);
  expect(container.textContent).toBe('Flavours: cherry · leather · vanilla');
  expect(container.querySelector('.tasting-sr').textContent).toBe('Flavours: ');
  rerender(<FlavourGlance flavours={flavours({ group: [] })} />);
  expect(container.innerHTML).toBe('');
});
