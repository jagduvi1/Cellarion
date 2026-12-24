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
    bring: false,
    scale: '100',
    ownScale: false,
    revealStep: 'end',
    guessFields: [],
    gridFields: [],
    drill: false,
    flavourMode: 'off',
    calibration: null,
    currency: null,
    showPrices: false,
    seats: null,
    leaderboard: null,
    stats: null,
    status: 'running',
    version: 5,
    host: { name: 'Hanna' },
    me: { tasterId: 't-me', role: 'taster', state: 'joined', guest: false, name: 'Me', scale: '100', holdsKey: false },
    can: { edit: false, arrange: false, addWines: false, bring: false, invite: false, start: false, reveal: false, close: false, delete: false, score: true, respond: false, leave: true },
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
    myWines: [],
    card: null,
    cost: null,
    join: null,
    prompts: { notes: false, notesSaved: false },
    guestsDeletedAt: null,
    ...over,
  };
}

const NO_ANSWER = { country: null, region: null, appellation: '', grapes: [], producer: '', vintage: '', price: null, currency: null };
const flightRow = (id, bag, producer, name, vintage) => ({
  id, bag, flight: 1, wine: { name, producer, vintage }, hasBottle: false, letter: null, revealed: false,
  answer: { ...NO_ANSWER, producer, vintage },
});

/** A planned tasting seen by its host: three wines in the flight, nobody invited by link yet. */
export function plannedHostView(over = {}) {
  return tastingView({
    status: 'planned',
    me: { tasterId: 't-host', role: 'host', state: 'joined', guest: false, name: 'Hanna', scale: '100', holdsKey: false },
    can: { edit: true, arrange: true, addWines: true, invite: true, start: true, reveal: false, close: true, delete: true, score: false, respond: false, leave: false },
    tasters: TASTERS.map((taster) => ({ ...taster, me: taster.id === 't-host' })),
    counts: { wines: 3, flights: 1, tasters: 3, revealed: 0 },
    flight: [
      flightRow('w-a', 1, 'Brovia', 'Barolo Cannubi', '2016'),
      flightRow('w-b', 2, 'Dauvissat', 'Chablis Les Clos', '2020'),
      flightRow('w-c', 3, 'Tondonia', 'Rioja', '2011'),
    ],
    glasses: null,
    join: { open: false, code: null },
    ...over,
  });
}

/** A Response stand-in. */
export const answer = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });

/** A promise a test settles when it chooses to: a request still on its way. */
export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** The storage of a browser that blocks site data: every call throws. */
export function blockedStorage() {
  const refuse = () => { throw new DOMException('The operation is insecure.', 'SecurityError'); };
  return { getItem: refuse, setItem: refuse, removeItem: refuse, clear: refuse };
}

export function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    clear: () => { map.clear(); },
    get size() { return map.size; },
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    keys: () => [...map.keys()],
  };
}
