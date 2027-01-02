import { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import PriceRangeFilter from './PriceRangeFilter';

// "Price paid" in the filter window: the slider over the cellar's own prices,
// the two fields beside it, and the switch for the bottles without a price.

vi.mock('react-i18next', async () => {
  const en = (await import('../locales/en/translation.json')).default;
  const t = (key, fallback, vars = {}) => key.split('.').reduce((o, k) => o[k], en).replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k]);
  return { useTranslation: () => ({ t }) };
});

// The dearest bottle cost 399.50 and the cheapest 12.40: the end stops lie outside them.
const PRICES = { stops: [12, 20, 30, 45, 80, 400], lowest: 12.4, highest: 399.5, unpriced: 3 };
const HINT = 'Bottles without a price are left out.';
const SWITCH = /^Include bottles without a price/;

let told;
function Window({ min = '', max = '', prices = PRICES, unpriced = false }) {
  const [range, setRange] = useState([min, max]);
  const [includeUnpriced, setIncludeUnpriced] = useState(unpriced);
  return (
    <PriceRangeFilter
      minPrice={range[0]} maxPrice={range[1]} currency="EUR" prices={prices} includeUnpriced={includeUnpriced}
      onChange={(...next) => { told.push(next); setRange(next); }}
      onIncludeUnpriced={(on) => { told.push(on); setIncludeUnpriced(on); }}
    />
  );
}
const open = (props) => render(<Window {...props} />);

beforeEach(() => { told = []; });

const LOW = 'Lowest price';
const HIGH = 'Highest price';
const handle = (name) => screen.getByRole('slider', { name });
const spoken = () => [LOW, HIGH].map((name) => handle(name).getAttribute('aria-valuetext'));
const shown = () => Array.from(document.querySelectorAll('.price-slider-amounts span')).map((s) => s.textContent);
const fields = () => ['min', 'max'].map((side) => document.querySelector(`#bfm-price-${side}`));
const fieldValues = () => fields().map((f) => f.value);

// jsdom has no PointerEvent, so the kind of pointer is put on by hand. Each
// handle has a pointer of its own.
const pointer = (name, type, pointerType = 'touch', clientX = 100, on = handle(name)) => {
  fireEvent(on, Object.assign(new MouseEvent(type, { bubbles: true, clientX }), { pointerType, pointerId: name === LOW ? 1 : 2 }));
};
const move = (name, place) => fireEvent.change(handle(name), { target: { value: String(place) } });
const press = (name, pointerType) => pointer(name, 'pointerdown', pointerType);
const draw = (name, pointerType) => pointer(name, 'pointermove', pointerType, 130);
const lift = (name, pointerType) => { pointer(name, 'pointerup', pointerType, 130); if (!pointerType) fireEvent.touchEnd(handle(name)); };
/** One whole drag over these stops. */
const drag = (name, ...places) => { press(name); draw(name); places.forEach((p) => move(name, p)); lift(name); };

describe('the slider', () => {
  test.each([
    ['not known, or the request failed', null], ['none', { stops: [], unpriced: 0 }], ['one', { stops: [12], unpriced: 0 }],
  ])('is not there with stops: %s. The two fields work as they do without it', (_why, prices) => {
    open({ prices });
    expect(screen.queryByRole('slider')).toBeNull();
    fireEvent.change(fields()[0], { target: { value: '23.5' } });
    fireEvent.keyDown(fields()[0], { key: 'Enter' });
    expect(told).toEqual([['23.5', '']]);
  });

  test('goes from the lowest to the highest price of the cellar, each handle with a name and an amount', () => {
    open();
    expect(shown()).toEqual(['12 EUR', '400 EUR']);
    expect(spoken()).toEqual(['12 EUR', '400 EUR']);
    expect(fieldValues()).toEqual(['', '']);
  });

  test.each(['touch', 'mouse', 'pen'])('moved with a %s, it shows the amount on the way and filters once, when it is let go', (kind) => {
    open();
    press(LOW, kind);
    draw(LOW, kind);
    move(LOW, 1);
    expect(shown()).toEqual(['20 EUR', '400 EUR']);
    move(LOW, 3);
    expect(shown()).toEqual(['45 EUR', '400 EUR']);
    expect(spoken()[0]).toBe('45 EUR');
    expect(told).toEqual([]);
    lift(LOW, kind);
    expect(told).toEqual([['45', '']]);
    expect(fieldValues()).toEqual(['45', '']);
  });

  test.each([
    ['a finger stands still', 'touch', 100], ['a finger slips a little, or scrolls too few pixels for the page to take it', 'touch', 106], ['a mouse clicks', 'mouse', 100],
  ])('a press beside the middle of a handle chooses nothing: %s', (_what, kind, clientX) => {
    open({ min: '20' });
    press(HIGH, kind);
    move(HIGH, 3); // the browser puts the handle under the pointer
    pointer(HIGH, 'pointermove', kind, clientX);
    pointer(HIGH, 'pointerup', kind, clientX);
    fireEvent.touchEnd(handle(HIGH));
    move(HIGH, 3); // and once more as it is lifted, or with the mouse press it makes of a tap
    expect(told).toEqual([]);
    expect(shown()).toEqual(['20 EUR', '400 EUR']);
    expect(handle(HIGH).value).toBe('5');
  });

  test('a finger that scrolls the page from a handle leaves the range as it was, and nobody is told', () => {
    open({ min: '20' });
    press(HIGH);
    draw(HIGH);
    move(HIGH, 3);
    pointer(HIGH, 'pointercancel');
    expect(shown()).toEqual(['20 EUR', '400 EUR']);
    // A slanted one goes on moving the handle while the page scrolls.
    move(HIGH, 2);
    fireEvent.touchEnd(handle(HIGH));
    expect(told).toEqual([]);
    expect(shown()).toEqual(['20 EUR', '400 EUR']);
    expect(handle(HIGH).value).toBe('5');
    // And the handle is free again.
    drag(HIGH, 4);
    expect(told).toEqual([['20', '80']]);
  });

  test('keys move a handle, and filter when the key is let go: once for a key held down', () => {
    open();
    fireEvent.keyDown(handle(HIGH), { key: 'ArrowLeft' });
    move(HIGH, 4);
    move(HIGH, 3);
    expect(shown()).toEqual(['12 EUR', '45 EUR']);
    expect(told).toEqual([]);
    fireEvent.keyUp(handle(HIGH), { key: 'ArrowLeft' });
    expect(told).toEqual([['', '45']]);
    // The key may be let go on the next field.
    fireEvent.keyDown(handle(LOW), { key: 'ArrowRight' });
    move(LOW, 1);
    fireEvent.blur(handle(LOW));
    expect(told[1]).toEqual(['20', '45']);
  });

  test('a screen reader that moves a handle without a key or a pointer filters at once', () => {
    open();
    move(LOW, 2);
    expect(told).toEqual([['30', '']]);
  });

  test('a handle at its end is no bound on that side, and both at the ends are no range', () => {
    open({ min: '20', max: '80' });
    drag(LOW, 0);
    expect(told).toEqual([['', '80']]);
    drag(HIGH, 5);
    expect(told[1]).toEqual(['', '']);
    expect(shown()).toEqual(['12 EUR', '400 EUR']);
  });

  test('a handle drawn all the way over stands for the exact price there, so the bottle that cost it is found', () => {
    const { unmount } = open();
    drag(LOW, 3, 5);
    expect(told).toEqual([['399.5', '']]);
    expect(spoken()).toEqual(['399.5 EUR', '400 EUR']);
    expect([handle(LOW).value, handle(HIGH).value]).toEqual(['5', '5']);
    unmount();
    told = [];
    open();
    drag(HIGH, 3, 0);
    expect(told).toEqual([['', '12.4']]);
    expect(spoken()).toEqual(['12 EUR', '12.4 EUR']);
    expect([handle(LOW).value, handle(HIGH).value]).toEqual(['0', '0']);
  });

  test('two fingers, one on each handle: the second moves nothing until the first is lifted', () => {
    open();
    press(LOW);
    draw(LOW);
    move(LOW, 2);
    press(HIGH);
    draw(HIGH);
    move(HIGH, 1);
    expect(shown()).toEqual(['30 EUR', '400 EUR']);
    expect(handle(HIGH).value).toBe('5');
    move(LOW, 3);
    lift(LOW);
    expect(told).toEqual([['45', '']]);
    move(HIGH, 1);
    expect(shown()).toEqual(['45 EUR', '45 EUR']);
    lift(HIGH);
    expect(told).toEqual([['45', ''], ['45', '45']]);
  });

  test('the handles do not pass each other', () => {
    open({ min: '20', max: '45' });
    drag(LOW, 2, 5);
    expect(told).toEqual([['45', '45']]);
    expect([handle(LOW).value, handle(HIGH).value]).toEqual(['3', '3']);
    fireEvent.keyDown(handle(HIGH), { key: 'Home' });
    move(HIGH, 0);
    fireEvent.keyUp(handle(HIGH), { key: 'Home' });
    expect(told).toHaveLength(1);
    expect([handle(LOW).value, handle(HIGH).value]).toEqual(['3', '3']);
  });

  test.each([
    ['the highest stop', '399.5', '', 2, ['30', '']],
    ['the lowest stop', '', '12.4', 2, ['', '30']],
    ['a stop between, drawn down', '45', '45', 1, ['20', '45']],
    ['a stop between, drawn up', '45', '45', 4, ['45', '80']],
  ])('two handles on %s come apart the way they are drawn, whichever the hand took', (_where, min, max, to, expected) => {
    for (const name of [LOW, HIGH]) {
      told = [];
      const { unmount } = open({ min, max });
      expect(handle(LOW).value).toBe(handle(HIGH).value);
      drag(name, to);
      expect(told).toEqual([expected]);
      unmount();
    }
  });

  test('so do two that lie over each other on a narrow screen', () => {
    // The stops are 24 px apart, and a handle is 40 px wide.
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(160);
    try {
      open({ min: '30', max: '45' });
      drag(HIGH, 2, 1);
      expect(told).toEqual([['20', '45']]);
    } finally {
      width.mockRestore();
    }
  });

  test('a browser that places the handle once more as the press ends moves nothing', () => {
    open({ min: '45', max: '45' });
    press(HIGH, 'mouse');
    draw(HIGH, 'mouse');
    move(HIGH, 1);
    lift(HIGH, 'mouse');
    move(HIGH, 1);
    expect(told).toEqual([['20', '45']]);
    expect([handle(LOW).value, handle(HIGH).value]).toEqual(['1', '3']);
  });

  test('a pen lifted beside the slider sets the range, and no pointer is captured: a captured one may no longer move the handle', () => {
    open();
    const capture = vi.fn();
    handle(LOW).setPointerCapture = capture;
    for (const kind of ['mouse', 'touch', 'pen']) { press(LOW, kind); lift(LOW, kind); }
    expect(capture).not.toHaveBeenCalled();
    press(LOW, 'pen');
    move(LOW, 2);
    pointer(LOW, 'pointermove', 'pen', 130, document.body);
    // Another pointer that comes up is not the one that has the handle.
    pointer(HIGH, 'pointerup', 'touch', 130, document.body);
    expect(told).toEqual([]);
    pointer(LOW, 'pointerup', 'pen', 130, document.body);
    expect(told).toEqual([['30', '']]);
  });

  test('an exact amount stands on the stop outside it, is shown as it is, and stays when the other handle moves', () => {
    open({ min: '23.5', max: '60' });
    expect([handle(LOW).value, handle(HIGH).value]).toEqual(['1', '4']);
    expect(shown()).toEqual(['23.5 EUR', '60 EUR']);
    drag(LOW, 2, 1); // back where it stood
    expect(told).toEqual([]);
    drag(HIGH, 3);
    expect(told).toEqual([['23.5', '45']]);
  });

  test('amounts outside the cellar\'s prices stand at the ends; a handle brought back there is no bound', () => {
    open({ min: '5', max: '1000' });
    expect([handle(LOW).value, handle(HIGH).value]).toEqual(['0', '5']);
    expect(shown()).toEqual(['5 EUR', '1,000 EUR']);
    drag(HIGH, 4, 5);
    expect(told).toEqual([['5', '']]);
  });

  test('follows the fields, and keeps what is typed in one while a handle moves', () => {
    open();
    fireEvent.change(fields()[0], { target: { value: '30' } });
    fireEvent.blur(fields()[0]);
    expect(handle(LOW).value).toBe('2');
    fireEvent.change(fields()[0], { target: { value: '25' } });
    drag(HIGH, 4);
    expect(told[1]).toEqual(['25', '80']);
    expect(fieldValues()).toEqual(['25', '80']);
  });
});

describe('the bottles without a price', () => {
  const offered = () => screen.queryByRole('button', { name: SWITCH });

  test('are not spoken of without a range: nothing is left out', () => {
    open();
    expect(offered()).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  test('a range says they are left out, and the switch with their number brings them back', () => {
    open({ min: '20' });
    expect(offered()).toHaveTextContent('Include bottles without a price3');
    expect(offered()).not.toHaveClass('filter-pill--selected');
    expect(offered()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText(HINT)).toBeInTheDocument();
    fireEvent.click(offered());
    expect(told).toEqual([true]);
    expect(offered()).toHaveClass('filter-pill--selected');
    expect(offered()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(HINT)).toBeNull();
    fireEvent.click(offered());
    expect(told).toEqual([true, false]);
  });

  test('a cellar that has none offers no switch and no hint', () => {
    open({ min: '20', prices: { ...PRICES, unpriced: 0 } });
    expect(offered()).toBeNull();
    expect(screen.queryByText(HINT)).toBeNull();
  });

  test('without an answer from the server the hint stays, and a switch that is on can be turned off', () => {
    const { unmount } = open({ min: '20', prices: null });
    expect(offered()).toBeNull();
    expect(screen.getByText(HINT)).toBeInTheDocument();
    unmount();
    open({ min: '20', prices: null, unpriced: true });
    act(() => offered().click());
    expect(told).toEqual([false]);
  });
});
