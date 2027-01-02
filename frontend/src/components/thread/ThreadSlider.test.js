/**
 * The slider beside a long thread: dragging only changes what it says, letting
 * go is what goes there, and a touch the browser takes away goes nowhere.
 */
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const en = (await import('../../locales/en/translation.json')).default;
  const t = (key, vars = {}) => String(key.split('.').reduce((o, k) => o?.[k], en) ?? key).replace(/{{(\w+)}}/g, (m, name) => vars[name] ?? m);
  return { useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

const { default: ThreadSlider } = await import('./ThreadSlider');

const TOTAL = 34;
// The line is 330 px high from 100 down, so there are 10 px from one reply to the next.
const yOf = (number) => 100 + (number - 1) * 10;
const WRITERS = ['Writer one', 'Writer two'];
const describeReply = (n) => ({ date: new Date(Date.UTC(2020, 0, n, 12)).toISOString(), name: WRITERS[n % 2] });

// jsdom has no PointerEvent: a MouseEvent carries clientY and button.
const hadPointerEvent = 'PointerEvent' in window;
beforeAll(() => { if (!hadPointerEvent) window.PointerEvent = class extends MouseEvent {}; });
afterAll(() => { if (!hadPointerEvent) delete window.PointerEvent; });

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    if (this.classList.contains('thread-slider__track')) return { top: 100, height: 330, bottom: 430 };
    const middle = 100 + 330 * parseFloat(this.style.top || '0') / 100;
    return { top: middle - 30, height: 60, bottom: middle + 30 };
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function mount(props = {}) {
  const onGo = vi.fn();
  const view = render(<ThreadSlider total={TOTAL} at={31} describe={describeReply} onGo={onGo} {...props} />);
  const slider = screen.getByRole('slider');
  return { ...view, onGo, slider, track: slider.parentElement };
}
const says = (slider) => slider.textContent;

test('has a name, its ends, and says in words where it stands', () => {
  const { slider } = mount();
  expect(slider).toHaveAccessibleName('Go to a reply');
  expect(slider).toHaveAttribute('aria-orientation', 'vertical');
  expect([slider.getAttribute('aria-valuemin'), slider.getAttribute('aria-valuenow'), slider.getAttribute('aria-valuemax')]).toEqual(['1', '31', '34']);
  expect(slider.getAttribute('aria-valuetext')).toMatch(/^Reply 31 of 34, .*31.*, Writer two$/);
  expect(says(slider)).toMatch(/^31 \/ 34.*Writer two$/);
});

test('a drag changes what it says on the way, and jumps once, when it is let go', () => {
  const { slider, track, onGo } = mount();
  // Taken 12 px below its middle, it stays under the finger there.
  fireEvent.pointerDown(slider, { clientY: yOf(31) + 12, pointerId: 1, pointerType: 'touch' });
  expect(says(slider)).toMatch(/^31 \/ 34/);
  for (const number of [25, 14, 8]) {
    fireEvent.pointerMove(track, { clientY: yOf(number) + 12, pointerId: 1 });
    expect(says(slider)).toMatch(new RegExp(`^${number} / 34`));
  }
  expect(onGo).not.toHaveBeenCalled();
  fireEvent.pointerUp(track, { clientY: yOf(8) + 12, pointerId: 1 });
  expect(onGo.mock.calls.map((c) => c[0])).toEqual([8]);
  fireEvent.pointerMove(track, { clientY: yOf(20), pointerId: 1 });
  expect(onGo).toHaveBeenCalledTimes(1);
});

test('a touch that the browser takes away goes nowhere, and the slider stands where it stood', () => {
  const { slider, track, onGo } = mount();
  fireEvent.pointerDown(slider, { clientY: yOf(31), pointerId: 1, pointerType: 'touch' });
  fireEvent.pointerMove(track, { clientY: yOf(8), pointerId: 1 });
  fireEvent.pointerCancel(track, { pointerId: 1 });
  expect(says(slider)).toMatch(/^31 \/ 34/);
  fireEvent.pointerUp(track, { clientY: yOf(8), pointerId: 1 });
  expect(onGo).not.toHaveBeenCalled();
});

test('a tap presses nothing else: no click comes after it to what lies under a slider that has closed', () => {
  const { slider, track } = mount();
  fireEvent.pointerDown(track, { clientY: yOf(5), pointerId: 1, pointerType: 'touch' });
  fireEvent.pointerUp(track, { clientY: yOf(5), pointerId: 1, pointerType: 'touch' });
  expect(fireEvent.touchEnd(track)).toBe(false);
  expect(fireEvent.touchEnd(slider)).toBe(false);
});

test('a tap on the line goes to that reply; a tap on the handle, or past the ends, goes nowhere new', () => {
  const { slider, track, onGo } = mount();
  const tap = (el, y) => { fireEvent.pointerDown(el, { clientY: y, pointerId: 1 }); fireEvent.pointerUp(track, { clientY: y, pointerId: 1 }); };
  tap(track, yOf(5));
  tap(slider, yOf(31) + 20);
  tap(track, 5);
  tap(track, 2000);
  expect(onGo.mock.calls.map((c) => c[0])).toEqual([5, 1, 34]);
  fireEvent.pointerDown(track, { clientY: yOf(5), pointerId: 1, button: 2 });
  expect(says(slider)).toMatch(/^31 \/ 34/);
});

test.each([
  ['ArrowDown', 32], ['ArrowRight', 32], ['ArrowUp', 30], ['ArrowLeft', 30], ['PageUp', 26], ['PageDown', 34], ['Home', 1], ['End', 34],
])('%s goes to reply %i when the key is let go', (key, number) => {
  const { slider, onGo } = mount();
  expect(fireEvent.keyDown(slider, { key })).toBe(false); // the page does not scroll
  expect(says(slider)).toMatch(new RegExp(`^${number} / 34`));
  expect(onGo).not.toHaveBeenCalled();
  fireEvent.keyUp(slider, { key });
  expect(onGo).toHaveBeenCalledExactlyOnceWith(number, { byKey: true });
});

test('a key that is held down runs on and jumps once; without a key up the jump comes by itself', () => {
  vi.useFakeTimers();
  const { slider, onGo } = mount();
  for (let i = 0; i < 6; i += 1) { fireEvent.keyDown(slider, { key: 'ArrowUp' }); act(() => { vi.advanceTimersByTime(30); }); }
  expect(says(slider)).toMatch(/^25 \/ 34/);
  expect(onGo).not.toHaveBeenCalled();
  act(() => { vi.advanceTimersByTime(500); });
  expect(onGo.mock.calls.map((c) => c[0])).toEqual([25]);
  fireEvent.keyUp(slider, { key: 'ArrowUp' });
  expect(onGo).toHaveBeenCalledTimes(1);
});

test('the first and the last day are buttons that go there', () => {
  const { onGo } = mount();
  const first = screen.getByRole('button', { name: /^First reply, .*2020/ });
  const latest = screen.getByRole('button', { name: /^Latest reply, .*2020/ });
  expect(first.textContent).toMatch(/2020/);
  fireEvent.click(first);
  fireEvent.click(latest);
  expect(onGo.mock.calls.map((c) => c[0])).toEqual([1, 34]);
});

test('without dates it still goes everywhere', () => {
  const { slider, onGo } = mount({ describe: () => ({}) });
  expect(slider).toHaveAttribute('aria-valuetext', 'Reply 31 of 34');
  fireEvent.click(screen.getByRole('button', { name: 'Latest reply' }));
  expect(onGo.mock.calls[0][0]).toBe(34);
});

test('marks where the reader was and what is new since, and nothing where there is nothing new', () => {
  const { container, rerender } = mount({ at: 10, read: 31 });
  expect(screen.getByText('You were here')).toBeInTheDocument();
  expect(container.querySelector('.thread-slider__unread').style.top).toBe(`${30 / 33 * 100}%`);
  // Its words would lie under those of the handle.
  rerender(<ThreadSlider total={TOTAL} at={32} read={31} describe={describeReply} onGo={() => {}} />);
  expect(screen.queryByText('You were here')).toBeNull();
  rerender(<ThreadSlider total={TOTAL} at={10} describe={describeReply} onGo={() => {}} />);
  expect(container.querySelector('.thread-slider__unread')).toBeNull();
});

test('in a thread so long that not every reply is known, a drag stops at the known ones', () => {
  const { slider, track, onGo } = mount({ nearest: (n) => Math.round((n - 1) / 4) * 4 + 1 });
  fireEvent.pointerDown(track, { clientY: yOf(12), pointerId: 1 });
  expect(says(slider)).toMatch(/^13 \/ 34/);
  fireEvent.pointerUp(track, { clientY: yOf(12), pointerId: 1 });
  expect(onGo.mock.calls[0][0]).toBe(13);
});
