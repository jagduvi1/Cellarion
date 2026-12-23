import { flavourId } from './flavourText';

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
