import { renderHook, act } from '@testing-library/react';
import useCountUp from './useCountUp';

// The figures of the year-in-wine run-through count up; everywhere else, and
// for a reader who asked for less motion, the figure is there at once.

let frames;
const frame = (now) => act(() => { frames.shift()(now); });

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});

afterEach(() => { vi.unstubAllGlobals(); });

test('with the run off the figure is there at once, and no frame is asked for', () => {
  const { result } = renderHook(() => useCountUp(40, false));
  expect(result.current).toBe(40);
  expect(frames).toHaveLength(0);
});

test('with the run on it counts from nothing up to the figure, and stops there', () => {
  const { result } = renderHook(() => useCountUp(40, true, 700));
  expect(result.current).toBe(0);
  frame(1000);
  expect(result.current).toBe(0);
  frame(1350);
  expect(result.current).toBe(35);
  frame(1700);
  expect(result.current).toBe(40);
  expect(frames).toHaveLength(0);
});

test('a reader who asked for less motion gets the figure at once', () => {
  vi.stubGlobal('matchMedia', vi.fn((query) => ({ matches: query.includes('prefers-reduced-motion: reduce'), media: query })));
  const { result } = renderHook(() => useCountUp(40, true));
  expect(result.current).toBe(40);
  expect(frames).toHaveLength(0);
});

test('leaving the card stops the count', () => {
  const { unmount } = renderHook(() => useCountUp(40, true));
  unmount();
  expect(window.cancelAnimationFrame).toHaveBeenCalled();
});
