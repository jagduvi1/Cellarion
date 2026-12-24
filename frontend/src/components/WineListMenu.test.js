import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, screen } from '@testing-library/react';
import WineListMenu from './WineListMenu';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'WineListMenu.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** What the stylesheet declares for a class on its own, in one string. */
const declared = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, selectors]) => selectors.split(',').some((s) => s.trim() === selector)).map(([, , body]) => body).join('');

const wine = (over = {}) => ({
  key: 'k1', name: 'Barolo Riserva', producer: 'Conterno', vintage: '2018', bottleSize: '750ml',
  region: 'Piedmont', grapes: ['Nebbiolo'], price: 95, glassPrice: null, byGlass: false, lastBottle: false,
  ...over,
});

describe('WineListMenu', () => {
  test('nested headings render as h2 › h3 › h4; wines sit under the deepest one', () => {
    render(<WineListMenu sections={[
      { title: 'Red Wines', level: 0, wines: [] },
      { title: 'Italy', level: 1, wines: [] },
      { title: 'Piedmont', level: 2, wines: [wine()] },
    ]} />);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Red Wines');
    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Italy');
    expect(screen.getByRole('heading', { level: 4 })).toHaveTextContent('Piedmont');
    expect(screen.getByText('$95')).toBeInTheDocument();
    // Headings without wines of their own render no list
    expect(screen.getAllByRole('list')).toHaveLength(1);
  });

  test('hidePrices drops every figure but keeps the by-the-glass word, in the list language', () => {
    render(<WineListMenu
      layout={{ hidePrices: true, currencySymbol: '€' }}
      language="fr"
      sections={[{ title: 'Blancs', level: 0, wines: [
        wine({ key: 'a', price: 40, byGlass: true, glassPrice: 9 }),
        wine({ key: 'b', name: 'Meursault', price: 80 }),
      ] }]}
    />);
    expect(screen.queryByText(/€/)).not.toBeInTheDocument();
    expect(screen.getByText('verre')).toBeInTheDocument();
  });

  test('the last-bottle badge follows the list language and only marked wines carry it', () => {
    render(<WineListMenu language="sv" sections={[{ title: 'Röda', level: 0, wines: [
      wine({ key: 'a', lastBottle: true }),
      wine({ key: 'b', name: 'Rioja' }),
    ] }]} />);
    expect(screen.getAllByText('Sista flaskan')).toHaveLength(1);
  });

  test('a wine with a count shows it on its details line, in the list language; without one, nothing', () => {
    render(<WineListMenu language="sv" sections={[{ title: 'Röda', level: 0, wines: [
      wine({ key: 'a', bottleCount: 3 }),
      wine({ key: 'b', name: 'Rioja', producer: 'Muga', region: 'Rioja', grapes: [] }),
    ] }]} />);
    expect(screen.getByText('Conterno — Piedmont · Nebbiolo · 3 flaskor')).toBeInTheDocument();
    expect(screen.getByText('Muga — Rioja')).toBeInTheDocument();
    expect(screen.queryByText(/flaskor|flaska/)).toHaveTextContent('3 flaskor');
  });
});

describe('the owner’s own fields on a wine', () => {
  const nameOf = (container, i) => container.querySelectorAll('.wlm-wine-name')[i].textContent;

  test('stand in front of its name, and each on a line of its own under the producer line', () => {
    const { container } = render(<WineListMenu sections={[{ title: 'Red', level: 0, wines: [
      wine({ key: 'a', fieldsBefore: ['1203', 'Shelf 2'], fieldsBelow: ['ABV: 13.5 %', 'Slow-cooked lamb'] }),
      wine({ key: 'b', name: 'Rioja' }),
    ] }]} />);
    expect(nameOf(container, 0)).toBe('1203\u00a0· Shelf 2 Barolo Riserva, 2018');
    expect(container.querySelector('.wlm-wine-before')).toHaveTextContent('1203 · Shelf 2');
    expect([...container.querySelectorAll('.wlm-wine')[0].querySelectorAll('.wlm-wine-details')].map((d) => d.textContent))
      .toEqual(['Conterno — Piedmont\u00a0· Nebbiolo', 'ABV: 13.5 %', 'Slow-cooked lamb']);
    expect(screen.getAllByText('$95')).toHaveLength(2);
    // The wine without any looks as it always did.
    expect(nameOf(container, 1)).toBe('Rioja, 2018');
    expect(container.querySelectorAll('.wlm-wine-before')).toHaveLength(1);
    expect(container.querySelectorAll('.wlm-wine')[1].querySelectorAll('.wlm-wine-details')).toHaveLength(1);
  });

  test('a word wider than a phone breaks, in a heading too, instead of making the page scroll sideways', () => {
    const { container } = render(<WineListMenu sections={[
      { title: 'Weißburgunderspezialitäten', level: 0, wines: [] },
      { title: 'Schaumweinspezialitäten', level: 1, wines: [wine({ fieldsBefore: ['1203'], fieldsBelow: ['Bold'] })] },
    ]} />);
    for (const selector of ['.wlm-section-title', '.wlm-sub-title', '.wlm-wine-before', '.wlm-wine-details']) {
      expect(container.querySelector(selector)).not.toBeNull();
      expect([selector, declared(selector)]).toEqual([selector, expect.stringMatching(/overflow-wrap:\s*anywhere/)]);
    }
  });

  test('on a phone a name with a field in front wraps beside its price; other rows are as they were', () => {
    const { container } = render(<WineListMenu sections={[{ title: 'Red', level: 0, wines: [
      wine({ key: 'a', fieldsBefore: ['1203'] }), wine({ key: 'b', fieldsBelow: ['Bold'] }),
    ] }]} />);
    const rows = [...container.querySelectorAll('.wlm-wine-row')];
    expect(rows.map((row) => row.className)).toEqual(['wlm-wine-row wlm-wine-row-fields', 'wlm-wine-row']);
    expect(declared('.wlm-wine-row-fields .wlm-wine-name')).toMatch(/flex:\s*1;/);
  });

  test('a wine with nothing else to say under its name still shows them', () => {
    render(<WineListMenu sections={[{ title: 'Red', level: 0, wines: [wine({ producer: '', region: '', grapes: [], fieldsBelow: ['Bold'] })] }]} />);
    expect(screen.getByText('Bold')).toBeInTheDocument();
  });
});

describe('WineListMenu price symbol spacing', () => {
  test('a lettered currency gets a space, a sign does not', () => {
    const { unmount } = render(<WineListMenu layout={{ currencySymbol: 'CHF' }} sections={[{ title: 'R', level: 0, wines: [wine({ price: 16, byGlass: true, glassPrice: 9 })] }]} />);
    expect(screen.getByText('CHF 16 / CHF 9 glass')).toBeInTheDocument();
    unmount();
    render(<WineListMenu layout={{ currencySymbol: '€' }} sections={[{ title: 'R', level: 0, wines: [wine({ price: 16 })] }]} />);
    expect(screen.getByText('€16')).toBeInTheDocument();
  });
});
