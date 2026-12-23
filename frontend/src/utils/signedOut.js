import { readStored, writeStored } from './safeStorage';

// Signing out ends the session of the whole browser and clears what this
// device keeps of an account. A page that is still open, in this tab or in
// another one, holds a part of that in memory and would store and send it
// again. So a sign-out is announced: it leaves a mark in storage, and the
// browser tells the other tabs that it changed.

const MARK = 'cellarion-signed-out';

export function announceSignOut() {
  writeStored(MARK, String(Date.now()));
  // The tab that writes to storage is the one tab the browser does not tell.
  window.dispatchEvent(new StorageEvent('storage', { key: MARK }));
}

/** Calls `heard` at every sign-out, made on this page or in another tab. → stop listening */
export function onSignOut(heard) {
  let known = readStored(MARK);
  const look = (e) => {
    const now = readStored(MARK);
    if (e.key !== MARK && now === known) return;
    known = now;
    heard();
  };
  window.addEventListener('storage', look);
  // A page the browser put aside whole, and now brings back, was told nothing meanwhile.
  window.addEventListener('pageshow', look);
  return () => {
    window.removeEventListener('storage', look);
    window.removeEventListener('pageshow', look);
  };
}
