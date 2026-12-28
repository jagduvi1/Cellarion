import { render } from '@testing-library/react';

// One grid to read, in the results and on the journal page.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: GridSummary } = await import('./GridSummary');

test('what is filled in is said in the fixed order, a step by its word; what is not is left out', () => {
  const { container } = render(<GridSummary grid={{ finish: 5, acidity: 1, tannin: null, nose: 'roses', appearance: '' }} />);
  expect([...container.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextSibling.textContent])).toEqual([['Aroma / Nose', 'roses'], ['Acidity', 'low'], ['Finish', 'Long']]);
});

test('a wine without a grid, as every one saved before had it, shows nothing', () => {
  for (const grid of [undefined, null, {}, { nose: '', acidity: null }]) expect(render(<GridSummary grid={grid} />).container.innerHTML).toBe('');
});
