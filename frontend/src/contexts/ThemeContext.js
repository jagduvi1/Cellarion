import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { readStored, writeStored } from '../utils/safeStorage';

const ThemeContext = createContext();

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within a ThemeProvider');
  return context;
};

// The user's CHOICE: 'system' follows the OS/browser (prefers-color-scheme),
// 'light'/'dark' force it. Only the choice is persisted — never the resolved
// value — so an OS that switches theme at sunset is followed live.
export const THEME_CHOICES = ['system', 'light', 'dark'];
const STORAGE_KEY = 'cellarion-theme';

const prefersDark = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false;

export const resolveTheme = (choice) =>
  choice === 'dark' || (choice === 'system' && prefersDark()) ? 'dark' : 'light';

export const ThemeProvider = ({ children }) => {
  const [theme, setTheme] = useState(() => {
    // 'system' is the default for first-time visitors: the app honours the
    // OS/browser preference instead of forcing the brand's light palette.
    // A previously saved 'light'/'dark' choice stays respected.
    const saved = readStored(STORAGE_KEY);
    return THEME_CHOICES.includes(saved) ? saved : 'system';
  });
  const [resolvedTheme, setResolvedTheme] = useState(() => resolveTheme(readStored(STORAGE_KEY) || 'system'));

  // Follow the OS/browser theme live while the choice is 'system'.
  useEffect(() => {
    const update = () => setResolvedTheme(resolveTheme(theme));
    update();
    if (typeof window.matchMedia !== 'function') return undefined; // no live updates
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    // Let native UI (scrollbars, form controls) match the theme too.
    document.documentElement.style.colorScheme = resolvedTheme;
    writeStored(STORAGE_KEY, theme);

    // Update theme-color meta tag
    const metaLight = document.querySelector('meta[name="theme-color"][media*="light"]');
    const metaDark = document.querySelector('meta[name="theme-color"][media*="dark"]');
    const content = resolvedTheme === 'dark' ? '#121212' : '#FAF8F6';
    if (metaLight) metaLight.setAttribute('content', content);
    if (metaDark) metaDark.setAttribute('content', content);
  }, [theme, resolvedTheme]);

  // Cycle system → light → dark.
  const toggleTheme = useCallback(() => {
    setTheme((prev) => THEME_CHOICES[(THEME_CHOICES.indexOf(prev) + 1) % THEME_CHOICES.length]);
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, toggleTheme, setTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};
