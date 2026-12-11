import { createContext, useContext, useState, useEffect } from 'react';
import { readStored, writeStored } from '../utils/safeStorage';

const ThemeContext = createContext();

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within a ThemeProvider');
  return context;
};

// The account's synced theme arrives here when a session is applied (AuthContext
// dispatches this event); the local copy in storage keeps the first paint right.
export const THEME_SYNC_EVENT = 'cellarion:theme-sync';

const darkMedia = () =>
  (typeof window !== 'undefined' && window.matchMedia)
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : { matches: false, addEventListener: () => {}, removeEventListener: () => {} };

export const ThemeProvider = ({ children }) => {
  const [theme, setTheme] = useState(() => {
    // Light is the brand default. Cellarion's colour system, photography, and
    // wine-label imagery are designed for the warm cream palette — first-time
    // visitors see that even when their OS is in dark mode. Returning users
    // get whatever they last chose via the toggle.
    const saved = readStored('cellarion-theme');
    return saved || 'light';
  });

  // 'system' resolves against the OS preference, live.
  const [systemDark, setSystemDark] = useState(() => darkMedia().matches);
  useEffect(() => {
    const mq = darkMedia();
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const effective = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', effective);
    writeStored('cellarion-theme', theme);

    // Update theme-color meta tag
    const metaLight = document.querySelector('meta[name="theme-color"][media*="light"]');
    const metaDark = document.querySelector('meta[name="theme-color"][media*="dark"]');
    const bg = effective === 'dark' ? '#121212' : '#FAF8F6';
    if (metaLight) metaLight.setAttribute('content', bg);
    if (metaDark) metaDark.setAttribute('content', bg);
  }, [theme, effective]);

  // A signed-in account's theme (preferences.theme) is applied at sign-in via
  // this event; when it is unset, each device keeps its own local choice.
  useEffect(() => {
    const onSync = (e) => { if (e.detail) setTheme(e.detail); };
    window.addEventListener(THEME_SYNC_EVENT, onSync);
    return () => window.removeEventListener(THEME_SYNC_EVENT, onSync);
  }, []);

  // The header toggle stays a two-way Light/Dark switch: from system it goes
  // to the opposite of what the OS currently shows.
  const toggleTheme = () => {
    setTheme(effective === 'dark' ? 'light' : 'dark');
  };

  return (
    <ThemeContext.Provider value={{ theme, effectiveTheme: effective, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};
