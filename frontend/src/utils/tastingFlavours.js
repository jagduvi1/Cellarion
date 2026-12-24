import { flavourId } from './flavourText';
import { LIMITS } from '../config/tastings';

// The flavour words a taster is offered while they give a glass its own
// (components/tastings/FlavourPick): ones that are on their screen already. What
// the others write for a glass that is still hidden is not, and nothing here is
// chosen by which glass or wine it is for.

/** The words of these lists, each once: the ones most of them have first, and otherwise as they came. */
function mostUsed(lists) {
  const words = new Map();
  for (const word of lists.flatMap((list) => list || [])) {
    const id = flavourId(word);
    if (words.has(id)) words.get(id).lists += 1;
    else words.set(id, { word, lists: 1 });
  }
  return [...words.values()].sort((a, b) => b.lists - a.lists).map(({ word }) => word);
}

/** What this taster gave the other glasses of the tasting, what is not sent yet included. `entryOf(letter)` is their entry (hooks/useTastingEntries). */
export const ownFlavours = (glasses, entryOf, letter) => mostUsed(glasses.filter((g) => g.letter !== letter).map((g) => entryOf(g.letter).flavours));

/** What the table gave the wines that are revealed. */
export const tableFlavours = (glasses) => mostUsed(glasses.filter((g) => g.revealed).flatMap((g) => (g.scores || []).map((s) => s.flavours)));

// The list is sent whole, and a word can come to a glass from elsewhere: another
// page on this seat, another device, an assistant that was told of it. So a draft
// says beside its `flavours` which words this screen has had for the glass
// (`shown`, names). One that is not among those was not taken away here: nobody
// here knew of it.

const namesOf = (words) => (words || []).map(({ name }) => name);
const idsOf = (names) => new Set(names.map((name) => flavourId({ name })));

/**
 * The words of a glass as somebody changed them on this screen, for its draft.
 * `showing` is what the screen had there, and `before` the draft that is on the
 * phone, which another page on this seat may have written: a word of that one
 * which was not on this screen stays. → { flavours, shown }
 */
export function changedFlavours(before, showing, flavours) {
  const had = [...(before?.shown || []), ...namesOf(showing), ...namesOf(flavours)];
  const here = idsOf(namesOf([...showing, ...flavours]));
  const others = (before?.flavours || []).filter((word) => !here.has(flavourId(word)));
  return { flavours: [...others, ...flavours].slice(0, LIMITS.flavours), shown: [...new Set([...had, ...namesOf(others)])] };
}

/** Has the server the words of this draft, spelled and in the order they were given here? What it has beside them came from elsewhere. */
export function hasFlavours(draft, stored) {
  const had = idsOf([...(draft.shown || []), ...namesOf(draft.flavours)]);
  return JSON.stringify(namesOf(draft.flavours)) === JSON.stringify(namesOf((stored || []).filter((word) => had.has(flavourId(word)))));
}
