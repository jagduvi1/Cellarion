import {
  getTasting, saveTastingEntry, leaveTasting, getTastingVocabulary,
  getGuestTasting, saveGuestEntry, leaveTastingAsGuest, getGuestVocabulary,
} from '../api/tastings';

// How one person reaches one tasting. A member goes through their session
// (apiFetch), a guest through the key their browser holds; the tasting page
// and its hooks (hooks/useTasting, hooks/useTastingEntries) are written
// against this and do not care which. What only a member can do — host a
// tasting, answer an invitation, save notes to a cellar — is not here: those
// screens call api/tastings with apiFetch themselves.

export const memberSession = (apiFetch) => ({
  guest: false,
  load: (id, options) => getTasting(apiFetch, id, options),
  saveEntry: (id, letter, fields) => saveTastingEntry(apiFetch, id, letter, fields),
  leave: (id) => leaveTasting(apiFetch, id),
  vocabulary: () => getTastingVocabulary(apiFetch),
});

export const guestSession = (guestKey) => ({
  guest: true,
  load: (id, options) => getGuestTasting(guestKey, id, options),
  saveEntry: (id, letter, fields) => saveGuestEntry(guestKey, id, letter, fields),
  leave: (id) => leaveTastingAsGuest(guestKey, id),
  vocabulary: (id) => getGuestVocabulary(guestKey, id),
});
