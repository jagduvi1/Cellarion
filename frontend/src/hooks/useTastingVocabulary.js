import { useEffect, useState } from 'react';

// The countries, regions and grapes a guess is picked from, read once for a
// session and shared by every glass and every picker on the page.
const kept = new WeakMap();

/**
 * The guess vocabulary for this session's tasting, or null until it is here
 * (and when `wanted` is false: a tasting without guessing never asks).
 * → { countries: [{ id, name, code }], regions: [{ id, name, country }], grapes: [{ id, name, synonyms }] } | null
 */
export default function useTastingVocabulary(session, id, wanted) {
  const [vocabulary, setVocabulary] = useState(null);

  useEffect(() => {
    if (!wanted) return undefined;
    let alive = true;
    if (!kept.has(session)) {
      kept.set(session, session.vocabulary(id)
        .then((res) => (res.ok ? res.json() : null))
        .catch(() => null)
        .then((body) => {
          // A failed read is not kept: the next page that asks tries again.
          if (!body) kept.delete(session);
          return body;
        }));
    }
    kept.get(session).then((body) => { if (alive) setVocabulary(body); });
    return () => { alive = false; };
  }, [session, id, wanted]);

  return vocabulary;
}
