import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

import localeCoverage from './vite-plugins/localeCoverage.js';
import swPrecache from './vite-plugins/swPrecache.js';

// React, the router and i18next change a few times a year; the app changes with
// every release. Bundled into the entry with the app, every release would
// rename nearly every file (the other chunks import the entry by its hashed
// name), so installed and offline devices would download ~1.2 MB again each
// time. In a chunk of their own, those names stay put.
const VENDOR = /node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|i18next|react-i18next|i18next-browser-languagedetector|react-helmet-async|react-fast-compare|invariant|shallowequal|use-sync-external-store|cookie|set-cookie-parser)[\\/]/;

export default defineConfig({
  plugins: [
    react({
      include: /\.(js|jsx|ts|tsx)$/,
    }),
    // Supplies `virtual:locale-coverage` — per-language completeness, counted
    // over user-facing strings only. Drives which languages are offered and
    // which are flagged beta.
    localeCoverage(),
    // Stamps this build's file list into dist/service-worker.js so the worker
    // can keep the app on the device for offline use.
    swPrecache(),
  ],
  server: {
    port: 3000,
    // Vite's default host: the dev server answers this machine only. A dev
    // server is not built to face a network, and the machine running it holds
    // the developer's keys. To open the app from a phone, or when Vite runs
    // inside a container, ask for it each time: `npm start -- --host`.
    proxy: {
      // Bare-metal dev: the backend publishes localhost:5000 (also via the
      // compose override). Override with BACKEND_PROXY when the backend runs
      // elsewhere, e.g. BACKEND_PROXY=http://backend:5000 inside a container.
      '/api': process.env.BACKEND_PROXY || 'http://localhost:5000',
    },
  },
  build: {
    outDir: 'dist',
    // Don't inline Vite's modulePreload polyfill — it's emitted as an inline
    // <script>, which the strict CSP in index.html (script-src 'self' …, with
    // no 'unsafe-inline'/hash/nonce) would block. All target browsers support
    // <link rel="modulepreload"> natively, so the polyfill is unnecessary.
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (VENDOR.test(id)) return 'vendor';
          return undefined;
        },
      },
    },
  },
  esbuild: {
    loader: 'jsx',
    include: /src\/.*\.jsx?$/,
    exclude: [],
  },
  optimizeDeps: {
    esbuildOptions: {
      loader: { '.js': 'jsx' },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/setupTests.js',
  },
});
