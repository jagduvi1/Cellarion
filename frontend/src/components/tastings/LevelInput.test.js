import { render, screen, fireEvent } from '@testing-library/react';

// One level of the tasting grid: one tap, five steps, and nothing chosen until
// somebody taps.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: LevelInput } = await import('./LevelInput');

const steps = () => screen.getAllByRole('radio');
const step = (n) => steps()[n - 1];

test('one tap sets a level and a second tap on it clears it', () => {
  const onChange = vi.fn();
  const { rerender } = render(<LevelInput field="acidity" value={null} onChange={onChange} />);
  expect(steps().map((one) => one.getAttribute('aria-checked'))).toEqual(Array(5).fill('false'));
  expect(screen.getByText('–')).toBeTruthy();
  fireEvent.click(step(4));
  expect(onChange).toHaveBeenLastCalledWith(4);
  rerender(<LevelInput field="acidity" value={4} onChange={onChange} />);
  expect(step(4).getAttribute('aria-checked')).toBe('true');
  // The word of the step stands beside the name of the field.
  expect(screen.getByText('medium+')).toBeTruthy();
  fireEvent.click(step(4));
  expect(onChange).toHaveBeenLastCalledWith(null);
  fireEvent.click(step(2));
  expect(onChange).toHaveBeenLastCalledWith(2);
});

test('each step is announced with its number and word', () => {
  render(<LevelInput field="body" value={5} onChange={() => {}} />);
  expect(screen.getByRole('radiogroup', { name: 'Body' })).toBeTruthy();
  expect(steps().map((one) => one.getAttribute('aria-label'))).toEqual(['1 light', '2 medium-', '3 medium', '4 medium+', '5 full']);
  // The words of the two ends are there to read as well.
  expect([step(1).textContent, step(3).textContent, step(5).textContent]).toEqual(['1light', '3', '5full']);
});

test('arrow keys move between the steps, round the ends, and choose nothing on the way', () => {
  const onChange = vi.fn();
  render(<LevelInput field="finish" value={2} onChange={onChange} />);
  // Tab leads to the chosen one, and past the other four.
  expect(steps().map((one) => one.tabIndex)).toEqual([-1, 0, -1, -1, -1]);
  step(2).focus();
  const press = (key) => fireEvent.keyDown(document.activeElement, { key });
  press('ArrowRight');
  expect(document.activeElement).toBe(step(3));
  press('ArrowLeft'); press('ArrowUp');
  expect(document.activeElement).toBe(step(1));
  press('ArrowLeft');
  expect(document.activeElement).toBe(step(5));
  press('ArrowDown');
  expect(document.activeElement).toBe(step(1));
  expect(onChange).not.toHaveBeenCalled();
});

test('a range of steps to compare with is marked and is not chosen', () => {
  const { container } = render(<LevelInput field="tannin" value={null} onChange={() => {}} band={{ from: 4, to: 5 }} />);
  const marked = [...container.querySelectorAll('.tasting-grid-step--known')];
  expect(marked.map((one) => one.getAttribute('aria-label'))).toEqual(['4 medium+', '5 high']);
  expect(steps().every((one) => one.getAttribute('aria-checked') === 'false')).toBe(true);
});
