import { useEffect, useState } from 'react';

// The countries, regions and grapes a guess is picked from, and the flavours
// offered to a taster who types one: each list read once for a session and shared
// by every glass and every picker on the page. Only a good read is kept: one that
// failed is asked for again.
const kept = { vocabulary: new WeakMap(), flavourWords: new WeakMap() };

// A read that failed is tried again after a pause that grows with each try.
// After the last try it waits for the connection to come back.
const TRIES = 4;
const PAUSE_MS = 3000;

function read(session, id, kind) {
  const lists = kept[kind];
  if (!lists.has(session)) {
    const asked = Promise.resolve()
      .then(() => session[kind](id))
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null);
    lists.set(session, asked);
    asked.then((body) => { if (!body && lists.get(session) === asked) lists.delete(session); });
  }
  return lists.get(session);
}

/**
 * The guess vocabulary for this session's tasting, or null until it is here
 * (and when `wanted` is false: a tasting without guessing never asks). The
 * session gives up a request that hangs (utils/tastingSession), which counts
 * as a failed read.
 * → { countries: [{ id, name, code }], regions: [{ id, name, country }], grapes: [{ id, name, synonyms }] } | null
 * With 'flavourWords' for `kind` the flavours instead, → { lang, words: [{ name }] } | null.
 */
export default function useTastingVocabulary(session, id, wanted, kind = 'vocabulary') {
  const [vocabulary, setVocabulary] = useState(null);

  useEffect(() => {
    if (!wanted) return undefined;
    let alive = true;
    let have = false;
    let asking = false;
    let tries = 0;
    let timer = null;

    const ask = async () => {
      if (asking || have) return;
      asking = true;
      tries += 1;
      const body = await read(session, id, kind);
      asking = false;
      if (!alive) return;
      if (body) {
        have = true;
        setVocabulary(body);
      } else if (tries < TRIES) {
        timer = setTimeout(ask, PAUSE_MS * tries);
      }
    };
    const online = () => {
      if (have || asking) return;
      clearTimeout(timer);
      tries = 0;
      ask();
    };

    ask();
    window.addEventListener('online', online);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener('online', online);
    };
  }, [session, id, wanted, kind]);

  return vocabulary;
}
