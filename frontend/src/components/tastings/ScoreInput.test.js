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

const readout = () => screen.getByRole('button', { name: /Type a score$/ });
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

test('stars move in tenths, as everywhere else in the app, so what is shown is what is stored', () => {
  const onChange = vi.fn();
  render(<Harness scale="5" onChange={onChange} />);
  expect(screen.getByRole('slider').getAttribute('step')).toBe('0.1');
  fireEvent.change(screen.getByRole('slider'), { target: { value: '4.3' } });
  expect(onChange).toHaveBeenLastCalledWith(4.3);
  expect(readout().textContent).toBe('4.3★');
  fireEvent.click(screen.getByRole('button', { name: 'Higher' }));
  expect(onChange).toHaveBeenLastCalledWith(4.4);
  expect(readout().textContent).toBe('4.4★');
  // A drag cannot land between two tenths.
  fireEvent.change(screen.getByRole('slider'), { target: { value: '4.25' } });
  expect(String(onChange.mock.lastCall[0])).toMatch(/^4\.[23]$/);
});

describe('a finger on the slider', () => {
  const slider = () => screen.getByRole('slider');
  // jsdom has no PointerEvent, so the kind of pointer is put on by hand.
  const pointer = (type, pointerType = 'touch', pointerId = 1) => {
    fireEvent(slider(), Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType, pointerId }));
  };
  const lands = (at) => {
    pointer('pointerdown');
    fireEvent.change(slider(), { target: { value: at } });
  };
  const lifted = () => { pointer('pointerup'); fireEvent.touchEnd(slider()); };

  test.each([[90, '90pts'], [null, '–pts']])('that scrolls the page leaves a score of %s as it was, and nobody is told of it', (start, shown) => {
    const onChange = vi.fn();
    render(<Harness start={start} onChange={onChange} />);
    lands('64');
    pointer('pointercancel');
    // A slanted one goes on moving the slider while the page scrolls.
    fireEvent.change(slider(), { target: { value: '70' } });
    fireEvent.touchEnd(slider());
    expect(onChange).not.toHaveBeenCalled();
    expect(readout().textContent).toBe(shown);
    // And the slider is free again for whoever works it without a finger.
    fireEvent.change(slider(), { target: { value: '88' } });
    expect(onChange).toHaveBeenLastCalledWith(88);
  });

  test('that drags it sideways shows the score on the way, and sets it once, when it is lifted', () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    lands('64');
    fireEvent.change(slider(), { target: { value: '81' } });
    expect(readout().textContent).toBe('81pts');
    expect(onChange).not.toHaveBeenCalled();
    lifted();
    expect(onChange.mock.calls).toEqual([[81]]);
    expect(readout().textContent).toBe('81pts');
  });

  test('that only taps sets the score, also where the browser sends no pointer up', () => {
    const onChange = vi.fn();
    render(<Harness start={90} onChange={onChange} />);
    lands('75');
    fireEvent.touchEnd(slider());
    expect(onChange.mock.calls).toEqual([[75]]);
  });

  test('a pen is kept on the slider until it is lifted, so lifting it beside the slider sets the score; a mouse is not', () => {
    const onChange = vi.fn();
    render(<Harness start={87} onChange={onChange} />);
    slider().setPointerCapture = vi.fn();
    pointer('pointerdown', 'mouse', 1);
    expect(slider().setPointerCapture).not.toHaveBeenCalled();
    pointer('pointerdown', 'pen', 7);
    expect(slider().setPointerCapture.mock.calls).toEqual([[7]]);
    fireEvent.change(slider(), { target: { value: '75' } });
    expect(onChange).not.toHaveBeenCalled();
    // A pen sends no touch events: this is all the slider hears of the lift.
    pointer('pointerup', 'pen', 7);
    expect(onChange.mock.calls).toEqual([[75]]);
  });

  test('a mouse sets the score as it goes: pressing never scrolls a page', () => {
    const onChange = vi.fn();
    render(<Harness start={90} onChange={onChange} />);
    pointer('pointerdown', 'mouse');
    fireEvent.change(slider(), { target: { value: '64' } });
    fireEvent.change(slider(), { target: { value: '70' } });
    expect(onChange.mock.calls).toEqual([[64], [70]]);
    pointer('pointerup', 'mouse');
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

test('tapping the number and tapping away changes nothing, also for a score finer than the field shows', () => {
  const onChange = vi.fn();
  render(<Harness scale="5" start={4.25} onChange={onChange} />);
  fireEvent.click(readout());
  fireEvent.blur(screen.getByRole('textbox'));
  expect(onChange).not.toHaveBeenCalled();
});

test('the number that is tapped to type says the score it shows', () => {
  render(<Harness start={90} />);
  expect(screen.getByRole('button', { name: '90 pts. Type a score' })).toBeTruthy();
});

test('with no score yet, the number is named by what tapping it does', () => {
  render(<Harness />);
  expect(screen.getByRole('button', { name: 'Type a score' })).toBeTruthy();
});
