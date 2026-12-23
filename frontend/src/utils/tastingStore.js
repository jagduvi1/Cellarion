import { readStored, writeStored, removeStored, storedKeys } from './safeStorage';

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
//   unsent entries    what a taster enters is written here the moment it is
//                     entered and taken out when the server has it, so a
//                     cellar with no signal, a reload or a closed tab loses
//                     nothing
//   unsent forms      the same for what a form saves in one piece: a setting
//                     of the tasting, or what a wine is
//
// What is unsent goes when it can no longer be sent: when the seat it was
// entered from is gone, and when the person signs out.
//
// A browser that blocks site storage can still take part for as long as the
// page stays open: what storage did not take is held in memory, and memory is
// read first. Where storage holds a value there is no second copy, so a page
// never reads an older one of its own over what another tab stored since.

const guestKeyName = (tastingId) => `cellarion.tasting.guest.${tastingId}`;
const joinedName = (code) => `cellarion.tasting.joined.${code}`;
const linkName = (tastingId) => `cellarion.tasting.link.${tastingId}`;
const DRAFTS = 'cellarion.tasting.drafts.';
const draftsName = (tastingId, tasterId) => `${DRAFTS}${tastingId}.${tasterId}`;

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

export const readGuestKey = (tastingId) => read(guestKeyName(tastingId)) || null;
export const writeGuestKey = (tastingId, key) => keep(guestKeyName(tastingId), key);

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
 * The unsent entries of one taster in one tasting: { [letter]: { score?,
 * scale?, note?, guess?, at } }, and beside them each flight's unsent ranking:
 * { [rankingKey(flight)]: { order, at } } (utils/tastingRanking). What a host
 * typed in for the tasters on paper is kept the same way, all of it under
 * 'paper' (hooks/usePaperEntries), and where the wines are ranked the places
 * that are no whole order yet under 'paper-places' (hooks/usePaperPlaces).
 */
export function readDrafts(tastingId, tasterId) {
  try {
    const parsed = JSON.parse(read(draftsName(tastingId, tasterId)) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeDrafts(tastingId, tasterId, drafts) {
  if (!drafts || !Object.keys(drafts).length) forget(draftsName(tastingId, tasterId));
  else keep(draftsName(tastingId, tasterId), JSON.stringify(drafts));
}

// Where the unsent entries and forms are, of one tasting or of all of them.
const unsentNames = (tastingId) => {
  const start = tastingId ? `${DRAFTS}${tastingId}.` : DRAFTS;
  return [...new Set([...storedKeys(start), ...[...held.keys()].filter((name) => name.startsWith(start))])];
};

/**
 * Nothing that was entered and not sent stays on this device, whoever it was
 * entered for: of one tasting, whose seat here is gone, or of every one at
 * sign-out.
 */
export const forgetUnsent = (tastingId) => unsentNames(tastingId).forEach(forget);

/** How many things on this device are entered in a tasting and not sent yet: a glass, a flight's order, a form. */
export const countUnsent = () => unsentNames().reduce((n, name) => {
  const [tastingId, tasterId] = name.slice(DRAFTS.length).split('.');
  return n + Object.keys(readDrafts(tastingId, tasterId)).length;
}, 0);

/** What the forms of a tasting saved and got no answer for, by the name of each: { [name]: value } (hooks/useUnsentForms). */
export const readUnsentForms = (tastingId) => readDrafts(tastingId, 'forms');
/** Keep what one of them saved, or with undefined forget it. */
export function keepUnsent(tastingId, name, value) {
  const { [name]: before, ...others } = readUnsentForms(tastingId);
  if (value !== undefined) writeDrafts(tastingId, 'forms', { ...others, [name]: value });
  else if (before !== undefined) writeDrafts(tastingId, 'forms', others);
}
