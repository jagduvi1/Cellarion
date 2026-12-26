// The connection to Cellarion: signing in, keeping the keys fresh, and making calls.
// Nothing here is about wine lists, so you can take this file into an add-on of your own.
import { createHash, randomBytes } from 'node:crypto';

export const random = () => randomBytes(32).toString('base64url');

/** `reason` is the word Cellarion gives a refusal, such as `invalid_grant` or `addon_daily_limit`. */
export class CellarionError extends Error {
  constructor(message, { status, reason }) {
    super(message);
    Object.assign(this, { status, reason });
  }
}

/**
 * `onKeys(member)` runs when a member has new keys, and with `member.keys` null when the
 * connection is over. Save them there, encrypted: the old ones have stopped working.
 */
export function cellarion({ server, clientId, clientSecret, returnAddress, scope, onKeys = () => {} }) {
  const send = (path, options) => fetch(server + path, { signal: AbortSignal.timeout(15000), ...options });

  const postForm = (path, form) => send(path, {
    method: 'POST',
    body: new URLSearchParams(form),
    headers: { Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}` },
  });

  async function getKeys(grant) {
    const res = await postForm('/api/mcp/oauth/token', grant);
    const answer = await res.json().catch(() => null);
    if (!res.ok || !answer) {
      throw new CellarionError(answer?.error_description ?? `HTTP ${res.status}`, { status: res.status, reason: answer?.error });
    }
    return { access: answer.access_token, refresh: answer.refresh_token };
  }

  // One refresh at a time for a member: of two at once, one would be refused.
  function refresh(member) {
    const renew = () => getKeys({ grant_type: 'refresh_token', refresh_token: member.keys.refresh });
    member.refreshing ??= renew()
      // No answer came. The same token is good until one of the new keys has been used.
      .catch((err) => { if (err.reason) throw err; return renew(); })
      .then((keys) => { member.keys = keys; return onKeys(member); })
      .catch(async (err) => {
        // Only this one ends the connection. Any other failure is not about the member.
        if (err.reason === 'invalid_grant') { member.keys = null; await onKeys(member); }
        throw err;
      })
      .finally(() => { member.refreshing = null; });
    return member.refreshing;
  }

  return {
    /** Where to send the browser, and the two words to keep with it until it is back. */
    startSignIn() {
      const pending = { state: random(), verifier: random() };
      const request = new URLSearchParams({
        response_type: 'code', client_id: clientId, redirect_uri: returnAddress, scope, state: pending.state,
        code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'), code_challenge_method: 'S256',
      });
      return { pending, address: `${server}/api/mcp/oauth/authorize?${request}` };
    },

    async finishSignIn(pending, code) {
      const member = { keys: await getKeys({ grant_type: 'authorization_code', code, code_verifier: pending.verifier }) };
      await onKeys(member);
      return member;
    },

    async call(member, path, { body, headers } = {}) {
      const ask = () => send(path, {
        method: body ? 'POST' : 'GET',
        body: body && JSON.stringify(body),
        headers: { Authorization: `Bearer ${member.keys.access}`, 'Content-Type': 'application/json', ...headers },
      });
      const used = member.keys;
      if (!used) throw new CellarionError('Not connected', { status: 401, reason: 'invalid_grant' });
      let res = await ask();
      if (res.status === 401) { // Once, never in a loop, and not when another page has renewed the keys since.
        if (member.keys === used) await refresh(member);
        res = await ask();
      }
      const answer = await res.json().catch(() => null);
      if (!res.ok || !answer) throw new CellarionError(answer?.error ?? `HTTP ${res.status}`, { status: res.status, reason: answer?.code });
      return answer;
    },

    async disconnect(member) {
      const res = await postForm('/api/mcp/oauth/revoke', { token: member.keys.refresh });
      if (!res.ok) throw new CellarionError('Cellarion did not end the connection. Try again.', { status: res.status });
      member.keys = null;
      await onKeys(member);
    },
  };
}
