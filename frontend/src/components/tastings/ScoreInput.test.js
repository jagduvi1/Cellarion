import { render, screen, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import { englishT } from './__fixtures__/tasting';

// The score input: nothing is a score until the taster touches it, a nudge
// moves in the scale's steps, and what is typed is kept as typed or not at all.

vi.mock('react-i18next', async () => {
  const { englishT: t } = await import('./__fixtures__/tasting');
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: ScoreInput } = await import('./ScoreInput');

function Harness({ scale = '100', start = null, onChange }) {
  const [value, setValue] = useState(start);
  return <ScoreInput value={value} scale={scale} onChange={(next) => { setValue(next); onChange?.(next); }} />;
}

const readout = () => screen.getByRole('button', { name: 'Type a score' });
const type = (text) => {
  fireEvent.click(readout());
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
};

test('an untouched input shows no score, and its slider says so', () => {
  render(<Harness />);
  expect(readout().textContent).toBe('–pts');
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe(englishT('', 'No score yet'));
});

test('the score is large text, and a field only while it is typed', () => {
  render(<Harness start={90} />);
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(readout());
  expect(screen.getByRole('textbox').value).toBe('90');
  fireEvent.blur(screen.getByRole('textbox'));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(readout().textContent).toBe('90pts');
});

test('the first nudge starts in the upper middle of the scale, the next ones move one step', () => {
  const onChange = vi.fn();
  render(<Harness onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
  expect(onChange).toHaveBeenLastCalledWith(85);
  fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
  expect(onChange).toHaveBeenLastCalledWith(86);
  fireEvent.click(screen.getByRole('button', { name: 'Lower' }));
  fireEvent.click(screen.getByRole('button', { name: 'Lower' }));
  expect(onChange).toHaveBeenLastCalledWith(84);
});

test('the ends of the scale stop the nudges', () => {
  render(<Harness start={100} />);
  expect(screen.getByRole('button', { name: 'Higher' }).disabled).toBe(true);
  expect(screen.getByRole('button', { name: 'Lower' }).disabled).toBe(false);
});

test('a typed score is kept as typed, with a comma or a point', () => {
  const onChange = vi.fn();
  render(<Harness scale="20" onChange={onChange} />);
  type('16,3');
  expect(onChange).toHaveBeenLastCalledWith(16.3);
  type('17.5');
  expect(onChange).toHaveBeenLastCalledWith(17.5);
});

test('a number off the scale is not a score: the field goes back to what it was', () => {
  const onChange = vi.fn();
  render(<Harness start={90} onChange={onChange} />);
  type('120');
  expect(onChange).not.toHaveBeenCalled();
  expect(readout().textContent).toBe('90pts');
  type('nonsense');
  expect(onChange).not.toHaveBeenCalled();
});

test('emptying the field clears the score', () => {
  const onChange = vi.fn();
  render(<Harness start={90} onChange={onChange} />);
  type('');
  expect(onChange).toHaveBeenLastCalledWith(null);
});

test('the slider moves in quarter stars on the five-star scale', () => {
  const onChange = vi.fn();
  render(<Harness scale="5" onChange={onChange} />);
  fireEvent.change(screen.getByRole('slider'), { target: { value: '4.25' } });
  expect(onChange).toHaveBeenLastCalledWith(4.25);
});
