import { readStored, writeStored, removeStored } from './safeStorage';

// What a tasting keeps on this device, all through the guarded storage
// helpers (a blocked storage reads as empty and never throws):
//
//   the guest's key   one per tasting, the only thing that makes this browser
//                     that guest. It is kept in localStorage, not in the
//                     session: a phone that locks at the table must still be
//                     the same guest when it wakes.
//   where a join link led   so opening the same link again goes back to the
//                     tasting instead of offering to join twice
//   unsent scores     a score is written here the moment it is entered and
//                     taken out when the server has it, so a cellar with no
//                     signal, a reload or a closed tab loses nothing

const guestKeyName = (tastingId) => `cellarion.tasting.guest.${tastingId}`;
const joinedName = (code) => `cellarion.tasting.joined.${code}`;
const draftsName = (tastingId, tasterId) => `cellarion.tasting.drafts.${tastingId}.${tasterId}`;

export const readGuestKey = (tastingId) => readStored(guestKeyName(tastingId)) || null;
export const writeGuestKey = (tastingId, key) => writeStored(guestKeyName(tastingId), key);
export const forgetGuestKey = (tastingId) => removeStored(guestKeyName(tastingId));

export const readJoinedTasting = (code) => readStored(joinedName(code)) || null;
export const writeJoinedTasting = (code, tastingId) => writeStored(joinedName(code), tastingId);
export const forgetJoinedTasting = (code) => removeStored(joinedName(code));

/** The unsent entries of one taster in one tasting: { [letter]: { score, scale, note, at } }. */
export function readDrafts(tastingId, tasterId) {
  try {
    const parsed = JSON.parse(readStored(draftsName(tastingId, tasterId)) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function writeDrafts(tastingId, tasterId, drafts) {
  if (!drafts || !Object.keys(drafts).length) removeStored(draftsName(tastingId, tasterId));
  else writeStored(draftsName(tastingId, tasterId), JSON.stringify(drafts));
}
