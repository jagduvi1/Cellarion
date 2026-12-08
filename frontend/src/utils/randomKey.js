/**
 * A random 32-character hex key for a write the server applies once per key:
 * the offline queue's Idempotency-Key (utils/offlineQueue) and the import key
 * of a reviewed file (utils/importPayload). crypto.randomUUID only exists on
 * https and localhost, so a self-hosted install on a plain-http address gets
 * the Math.random fallback.
 */
export function newKey() {
  try { return crypto.randomUUID().replace(/-/g, ''); } catch { /* old browser, or not a secure context */ }
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}
