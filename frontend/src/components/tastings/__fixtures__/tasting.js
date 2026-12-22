// For the tastings tests: a t() that answers the English it was given, and a
// tasting as GET /api/tastings/:id answers (backend services/tastingView).

/** The English default of a t() call, with its {{values}} filled in. */
export function englishT(key, second) {
  const text = typeof second === 'string' ? second : (second && second.defaultValue) || key;
  const values = second && typeof second === 'object' ? second : {};
  return text.replace(/\{\{(\w+)\}\}/g, (match, name) => (name in values ? String(values[name]) : match));
}

const TASTERS = [
  { id: 't-host', name: 'Hanna', role: 'host', state: 'joined', guest: false, me: false },
  { id: 't-me', name: 'Me', role: 'taster', state: 'joined', guest: false, me: true },
  { id: 't-ben', name: 'Ben', role: 'taster', state: 'joined', guest: false, me: false },
];

/** A running blind tasting seen by a taster: glass A revealed, B scored, C untouched. */
export function tastingView(over = {}) {
  return {
    id: 'tasting1',
    name: 'Friday flight',
    date: null,
    place: '',
    theme: '',
    mode: 'blind',
    keyHolder: 'host',
    scale: '100',
    ownScale: false,
    revealStep: 'end',
    guessFields: [],
    currency: null,
    leaderboard: null,
    status: 'running',
    version: 5,
    host: { name: 'Hanna' },
    me: { tasterId: 't-me', role: 'taster', state: 'joined', guest: false, name: 'Me', scale: '100', holdsKey: false },
    can: { edit: false, arrange: false, addWines: false, invite: false, start: false, reveal: false, close: false, delete: false, score: true, respond: false, leave: true },
    counts: { wines: 3, flights: 1, tasters: 3, revealed: 1 },
    tasters: TASTERS,
    flight: null,
    glasses: [
      {
        letter: 'A', flight: 1, revealed: true, wine: { name: 'Barolo Cannubi', producer: 'Brovia', vintage: '2016', wineId: 'w1' },
        my: { score: 92, scale: '100', note: 'tar and roses' },
        result: { average: 88, low: 84, high: 92, spread: 3.27, count: 3, rank: 1, mostDivisive: false, myDelta: 4 },
        scores: [
          { taster: 't-host', score: 88, scale: '100', note: '' },
          { taster: 't-me', score: 92, scale: '100', note: 'tar and roses' },
          { taster: 't-ben', score: 84, scale: '100', note: 'A bit closed' },
        ],
        askDrunk: false,
      },
      { letter: 'B', flight: 1, revealed: false, wine: null, my: { score: 87, scale: '100', note: '' } },
      { letter: 'C', flight: 1, revealed: false, wine: null, my: null },
    ],
    card: null,
    join: null,
    prompts: { notes: false, notesSaved: false },
    guestsDeletedAt: null,
    ...over,
  };
}

/** A Response stand-in. */
export const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });

export function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => { map.clear(); },
    get size() { return map.size; },
    keys: () => [...map.keys()],
  };
}
