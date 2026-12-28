import { readStored, writeStored, removeStored, storedKeys } from './safeStorage';
import { isAbandoned } from './offlineQueue';

// What a tasting keeps on this device, all through the guarded storage
// helpers (a blocked storage reads as empty and never throws):
//
//   a guest's seat    the key, one per tasting, the only thing that makes this
//                     browser that guest. It is kept in localStorage, not in
//                     the session: a phone that locks at the table must still
//                     be the same guest when it wakes. With it, where the join
//                     link led, so opening the same link again goes back to
//                     the tasting instead of offering to join twice. That note
//                     is kept from both ends (by the link's code and by the
//                     tasting), so a seat that is gone can be forgotten whole.
//   a guest's move    which account that seat was asked to go to
//   unsent entries    what a taster enters is written here the moment it is
//                     entered and taken out when the server has it, so a
//                     cellar with no signal, a reload or a closed tab loses
//                     nothing
//   unsent forms      the same for what a form saves in one piece: a setting
//                     of the tasting, what a wine is, or what the evening cost
//   a write-up        what a host typed about the evening and has not saved: it
//                     goes nowhere before they say so
//
// What is unsent is kept under the name of whoever entered it: the account's
// id, or GUEST. Two people who use this device never read or replace each
// other's. It goes when it can no longer be sent: that person's when the
// server tells them their seat is gone, every account's when somebody signs
// out, and what nobody came back for (sweepUnsent).
//
// A browser that blocks site storage can still take part for as long as the
// page stays open: what storage did not take is held in memory, and memory is
// read first. Where storage holds a value there is no second copy, so a page
// never reads an older one of its own over what another tab stored since.

const guestKeyName = (tastingId) => `cellarion.tasting.guest.${tastingId}`;
const joinedName = (code) => `cellarion.tasting.joined.${code}`;
const linkName = (tastingId) => `cellarion.tasting.link.${tastingId}`;
const MOVES = 'cellarion.tasting.move.';
const moveName = (tastingId) => `${MOVES}${tastingId}`;
const DRAFTS = 'cellarion.tasting.drafts.';
const draftsName = (by, tastingId, set) => `${DRAFTS}${by}.${tastingId}.${set}`;
const partsOf = (name) => {
  const [by, tastingId, set] = name.slice(DRAFTS.length).split('.');
  return { by, tastingId, set };
};

/** Whose unsent entries those of a guest are. */
export const GUEST = 'guest';

const held = new Map();
const read = (name) => (held.has(name) ? held.get(name) : readStored(name));
const keep = (name, value) => {
  writeStored(name, value);
  if (readStored(name) === value) held.delete(name);
  else held.set(name, value);
};
const forget = (name) => {
  held.delete(name);
  removeStored(name);
};
const namesFrom = (start) => [...new Set([...storedKeys(start), ...[...held.keys()].filter((name) => name.startsWith(start))])];

export const readGuestKey = (tastingId) => read(guestKeyName(tastingId)) || null;
export function writeGuestKey(tastingId, key) {
  // A new seat: where the one before it went says nothing about this one.
  forget(moveName(tastingId));
  keep(guestKeyName(tastingId), key);
}

/** The tasting the join link with this code led this browser to, or null. */
export const readJoinedTasting = (code) => read(joinedName(code)) || null;
export function writeJoinedTasting(code, tastingId) {
  keep(joinedName(code), tastingId);
  keep(linkName(tastingId), code);
}

/**
 * This browser's seat in a tasting is gone (the guest left, was removed, or
 * took the seat to an account): forget the key and the note of the link that
 * led here, so the same link offers to join again.
 */
export function forgetGuestSeat(tastingId) {
  const code = read(linkName(tastingId));
  if (code) forget(joinedName(code));
  forget(linkName(tastingId));
  forget(guestKeyName(tastingId));
}

/**
 * The account this browser's guest seat in a tasting was asked to go to, or
 * null. It is noted before the server is asked, since the answer may be lost,
 * and it stays when the seat has moved: another tab may still be open on that
 * seat, and learns from this where it went. null forgets it.
 */
export const readMove = (tastingId) => read(moveName(tastingId)) || null;
export const writeMove = (tastingId, to) => (to ? keep(moveName(tastingId), to) : forget(moveName(tastingId)));

// One set as it is stored: { at, entries }, `at` being when it was last changed.
function readSet(name) {
  try {
    const { at, entries } = JSON.parse(read(name));
    return { at: at || 0, entries: entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {} };
  } catch {
    return { at: 0, entries: {} };
  }
}

/**
 * What `by` (an account's id, or GUEST) entered in one tasting and the server
 * does not have, one `set` of it:
 *   a taster's id     their own: { [letter]: { score?, scale?, note?, guess?,
 *                     grid?, flavours?, shown?, at } } (`shown`: utils/tastingFlavours), and beside them each flight's unsent ranking:
 *                     { [rankingKey(flight)]: { order, at } } (utils/tastingRanking)
 *   'paper'           the same, typed in by the host for the tasters on paper (hooks/usePaperEntries)
 *   'paper-places'    where the wines are ranked, their places that are no whole order yet (hooks/usePaperPlaces)
 *   'forms'           what the forms saved, by the name of each: { [name]: value } (hooks/useUnsentForms)
 *   'writeup'         { text: { text, over } }, the host's write-up as it stands in its field, and which text
 *                     it was typed over (hooks/useWriteupDraft)
 */
export const readUnsent = (by, tastingId, set) => readSet(draftsName(by, tastingId, set)).entries;

/**
 * Keep one entry of such a set, or with undefined forget it. The others in it
 * are left as they are: a second page on the same seat keeps its own there.
 */
export function keepUnsent(by, tastingId, set, key, value) {
  const name = draftsName(by, tastingId, set);
  const { [key]: before, ...entries } = readSet(name).entries;
  if (value === undefined && before === undefined) return;
  if (value !== undefined) entries[key] = value;
  if (Object.keys(entries).length) keep(name, JSON.stringify({ at: Date.now(), entries }));
  else forget(name);
}

const setsWhere = (wanted) => namesFrom(DRAFTS).filter((name) => wanted(partsOf(name)));
const ofAccounts = ({ by }) => by !== GUEST;

/** Nothing `by` entered in this tasting and did not send stays on this device: their seat in it is gone. */
export const forgetUnsent = (by, tastingId) => setsWhere((set) => set.by === by && set.tastingId === tastingId).forEach(forget);

/** The same for every account in every tasting: somebody signs out. A guest's is not theirs, and stays with its seat. */
export const forgetAccountsUnsent = () => [...setsWhere(ofAccounts), ...namesFrom(MOVES)].forEach(forget);

/** How many things forgetAccountsUnsent would take from this device: a glass, a flight's order, a form. */
export const countUnsent = () => setsWhere(ofAccounts).reduce((n, name) => n + Object.keys(readSet(name).entries).length, 0);

/** Forget what nobody came back for, by the rule for changes made offline (utils/offlineQueue). `userId` is who is signed in, or null. */
export const sweepUnsent = (userId) => setsWhere(() => true)
  .filter((name) => isAbandoned(Date.now() - readSet(name).at, userId !== null && partsOf(name).by !== userId))
  .forEach(forget);

/**
 * This browser's guest seat went to the account `readMove` names: what was
 * entered from it and not sent is that account's now, and its own page sends
 * it, since the seat keeps its id. → the account, or null when the seat went
 * to none.
 */
export function handOverUnsent(tastingId) {
  const to = readMove(tastingId);
  if (!to) return null;
  for (const name of setsWhere((one) => one.by === GUEST && one.tastingId === tastingId)) {
    const { set } = partsOf(name);
    const theirs = readUnsent(to, tastingId, set);
    for (const [key, value] of Object.entries(readSet(name).entries)) {
      // Unless they changed it since, on the account's own page.
      if (!(theirs[key]?.at > value.at)) keepUnsent(to, tastingId, set, key, value);
    }
    forget(name);
  }
  return to;
}
