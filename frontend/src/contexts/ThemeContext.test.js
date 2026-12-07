import { render, act } from '@testing-library/react';
import { ThemeProvider, useTheme, resolveTheme, THEME_CHOICES } from './ThemeContext';

// matchMedia stub with a mutable "OS is dark" flag and change listeners.
let osDark = false;
const listeners = new Set();
beforeEach(() => {
  osDark = false;
  listeners.clear();
  localStorage.clear();
  window.matchMedia = vi.fn((q) => ({
    matches: q.includes('dark') ? osDark : false,
    media: q,
    addEventListener: (ev, cb) => ev === 'change' && listeners.add(cb),
    removeEventListener: (ev, cb) => ev === 'change' && listeners.delete(cb),
  }));
  document.documentElement.removeAttribute('data-theme');
});
const setOsDark = (v) => { osDark = v; listeners.forEach((cb) => cb()); };

let ctx;
const Probe = () => { ctx = useTheme(); return null; };
const renderProvider = () => render(<ThemeProvider><Probe /></ThemeProvider>);

test('defaults to system and resolves from prefers-color-scheme', () => {
  renderProvider();
  expect(ctx.theme).toBe('system');
  expect(ctx.resolvedTheme).toBe('light');
  expect(document.documentElement.getAttribute('data-theme')).toBe('light');

  act(() => setOsDark(true)); // OS switches to dark while the app is open
  expect(ctx.resolvedTheme).toBe('dark');
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  expect(resolveTheme('system')).toBe('dark');
  expect(resolveTheme('light')).toBe('light');
  expect(resolveTheme('dark')).toBe('dark');
});

test('a saved choice is honoured and persisted (choice, not resolved value)', () => {
  localStorage.setItem('cellarion-theme', 'dark');
  renderProvider();
  expect(ctx.theme).toBe('dark');
  expect(ctx.resolvedTheme).toBe('dark');
  // even if the OS is light, the explicit choice wins
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark');

  act(() => ctx.toggleTheme()); // dark → system
  expect(ctx.theme).toBe('system');
  expect(localStorage.getItem('cellarion-theme')).toBe('system');
  expect(ctx.resolvedTheme).toBe('light'); // OS is light in this test
});

test('toggle cycles system → light → dark → system', () => {
  renderProvider();
  const seen = [ctx.theme];
  for (let i = 0; i < THEME_CHOICES.length; i += 1) {
    act(() => ctx.toggleTheme());
    seen.push(ctx.theme);
  }
  expect(seen).toEqual(['system', 'light', 'dark', 'system']);
});
