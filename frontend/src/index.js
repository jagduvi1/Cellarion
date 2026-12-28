import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
// Fonts ship with the app: no request to Google Fonts
// leaves the visitor's browser. Weights match what index.css asks for.
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/playfair-display/600.css';
import './i18n';
import App from './App';
import ErrorBoundary from './components/ErrorBoundary';
import * as serviceWorkerRegistration from './serviceWorkerRegistration';
import { reloadForMissingChunk } from './utils/chunkReload';
import { captureSignupSource } from './utils/signupSource';
import { stopIOSFocusZoom } from './utils/iosFocusZoom';

// Note where this visit came from before any in-app navigation rewrites the
// URL: the referrer and the landing link's campaign tags (in memory only).
captureSignupSource();

// iOS zooms in on a focused field with text under 16 px and stays zoomed.
stopIOSFocusZoom();

// A page's code file that a deploy has replaced: reload once onto the current build.
window.addEventListener('vite:preloadError', reloadForMissingChunk);

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);

// Remove static pre-boot elements once React has painted
requestAnimationFrame(() => {
  document.getElementById('preboot-logo')?.remove();
  document.getElementById('preboot-heading')?.remove();
});

// Register the service worker for PWA support (offline caching + installability)
serviceWorkerRegistration.register();
