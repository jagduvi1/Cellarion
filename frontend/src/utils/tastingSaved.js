import { flavoursText, isRanked } from '../config/tastings';

// What the two questions after the evening say their buttons do, from what this person
// entered in this tasting: the server saves that and nothing else (backend
// services/tastingEntryOps saveNotes and answerDrunk). Of a wine whose bottle was
// faulty that is their note alone. Who gave nothing that would be saved is not
// asked (backend services/tastingSaved).

const onlyTheNote = (t) => t('tastings.ask.faulty', 'For a faulty bottle only your note is saved.');

/** Under "Save your notes to your cellar?": their scores or ranks and their notes, the tasting grid and the flavours where they gave any, and what becomes of a faulty bottle. */
export function notesPromise(t, tasting) {
  const mine = (tasting.glasses || []).filter((glass) => glass.my);
  const sound = mine.filter((glass) => !glass.faulty);
  const beside = [
    sound.some(({ my }) => my.grid) && t('tastings.grid.title', 'Tasting grid'),
    sound.some(({ my }) => my.flavours?.length > 0) && flavoursText(t),
  ].filter(Boolean);
  return [
    isRanked(tasting)
      ? t('tastings.ask.notesRanked', 'Your ranks and notes go into your journal as one entry. Nothing is saved unless you say so.')
      : t('tastings.ask.notesText', 'Your scores and notes go into your journal as one entry, and your score onto your own bottles from this flight. Nothing is saved unless you say so.'),
    beside.length > 0 && t('tastings.ask.alongWith', { what: beside.join(', '), defaultValue: 'Also saved with them: {{what}}.' }),
    mine.length > sound.length && onlyTheNote(t),
  ].filter(Boolean).join(' ');
}

/** Under "Mark your bottles as drunk?", about the bottles it asks for, `glasses`: with their score where the wines were scored, and their note. */
export function drunkPromise(t, tasting, glasses) {
  const scored = !isRanked(tasting) && glasses.some((glass) => !glass.faulty);
  return [
    scored
      ? t('tastings.ask.drunkText', '“Drunk” moves a bottle to your history on the day of the tasting, with your score and note where you gave them. “Keep” leaves it in your cellar.')
      : t('tastings.ask.drunkNote', '“Drunk” moves a bottle to your history on the day of the tasting, with your note where you gave one. “Keep” leaves it in your cellar.'),
    scored && glasses.some((glass) => glass.faulty && glass.my) && onlyTheNote(t),
  ].filter(Boolean).join(' ');
}
