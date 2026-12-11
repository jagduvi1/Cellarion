import { render, screen, act } from '@testing-library/react';
import { ThemeProvider, useTheme, THEME_SYNC_EVENT } from './ThemeContext';

// matchMedia mock: tests flip `darkMatches` to simulate the OS preference.
let darkMatches = false;
let mqListeners = [];
beforeEach(() => {
  darkMatches = false;
  mqListeners = [];
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  vi.stubGlobal('matchMedia', () => ({
    get matches() { return darkMatches; },
    addEventListener: (ev, fn) => mqListeners.push(fn),
    removeEventListener: () => {},
  }));
});
afterEach(() => vi.unstubAllGlobals());

const Probe = () => {
  const { theme, effectiveTheme } = useTheme();
  return <div data-testid="probe">{theme}:{effectiveTheme}</div>;
};
const renderTheme = () => render(<ThemeProvider><Probe /></ThemeProvider>);
const probe = () => screen.getByTestId('probe').textContent;

test('defaults to light and applies data-theme', () => {
  renderTheme();
  expect(probe()).toBe('light:light');
  expect(document.documentElement.getAttribute('data-theme')).toBe('light');
});

test('system resolves against prefers-color-scheme and follows it live', () => {
  localStorage.setItem('cellarion-theme', 'system');
  renderTheme();
  expect(probe()).toBe('system:light'); // OS light
  expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  act(() => { darkMatches = true; mqListeners.forEach((fn) => fn()); });
  expect(probe()).toBe('system:dark');
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
});

test('a synced account theme event applies and persists the choice', () => {
  renderTheme();
  act(() => { window.dispatchEvent(new CustomEvent(THEME_SYNC_EVENT, { detail: 'dark' })); });
  expect(probe()).toBe('dark:dark');
  expect(localStorage.getItem('cellarion-theme')).toBe('dark'); // local copy for next open
});

test('toggle stays a two-way light/dark switch, from system it picks the opposite of the OS', () => {
  localStorage.setItem('cellarion-theme', 'system');
  darkMatches = true;
  render(<ThemeProvider><ToggleProbe /></ThemeProvider>);
  act(() => { screen.getByTestId('toggle').click(); });
  expect(screen.getByTestId('probe').textContent).toBe('light:light'); // OS dark → light
});

const ToggleProbe = () => {
  const { theme, effectiveTheme, toggleTheme } = useTheme();
  return (<><div data-testid="probe">{theme}:{effectiveTheme}</div><button data-testid="toggle" onClick={toggleTheme}>t</button></>);
};
