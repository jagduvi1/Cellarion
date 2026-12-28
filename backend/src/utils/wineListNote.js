/**
 * The note a wine list shows under a wine (layout.showNotes): which one a line
 * with several bottles has, and how much of it is printed. Pure rules, no
 * database: services/wineListData reads the bottles.
 *
 * The server alone applies them. The editor gets the finished text with its
 * rows, so the preview, the web menu, the PDF and MCP show the same words.
 */
const crypto = require('crypto');
const { listText } = require('./wineListFields');

const MAX_NOTE_LENGTH = 500;

/**
 * A note as it is shown: at most MAX_NOTE_LENGTH characters. A longer one is
 * cut after the last word that fits and ends in "…"; one word longer than that
 * is cut where the room ends.
 */
function shortNote(note) {
  if (note.length <= MAX_NOTE_LENGTH) return note;
  const room = MAX_NOTE_LENGTH - 1; // the "…" takes a place too
  const wordEnd = note.lastIndexOf(' ', room);
  // The second way out must not leave half of a sign that is stored as two units.
  const kept = wordEnd > 0 ? note.slice(0, wordEnd) : note.slice(0, room).replace(/[\ud800-\udbff]$/, '');
  return `${kept}…`;
}

/** Was bottle `a` ({ at, id }, a number and a string) added after `b`? The id decides between two of the same moment: the answer never varies. */
const addedAfter = (a, b) => a.at > b.at || (a.at === b.at && a.id > b.id);

/** The notes of one line, before any bottle of it is counted. */
const noNotesYet = () => ({ counted: new Map(), leader: null, text: '' });

/**
 * Count the note of one more bottle into its line. The note most bottles have
 * leads, and of two as common the one on the bottle added last. Two that print
 * the same are one note, and one with nothing to print is none.
 *
 * Of all the notes only the leader's text is kept, of the others a digest and
 * which bottle has it: a line can have thousands of bottles, each with a long
 * note of its own, and a published list is read without a sign-in. No other text
 * can be needed later. A note only gains by a bottle that has it, so the one that
 * leads in the end took the lead with its text in hand.
 *
 * @param {ReturnType<typeof noNotesYet>} line
 * @param {{ note: string, at?: Date, id: any }} bottle  its note, when it was added
 *   (one without a date counts as the oldest) and its id
 */
function countNote(line, { note, at, id }) {
  const text = listText(note);
  if (!text) return;
  const digest = crypto.createHash('sha256').update(text).digest('base64');
  const bottle = { at: Number(at || 0), id: String(id) };
  const held = line.counted.get(digest) || { count: 0, ...bottle }; // `at` and `id` of the one added last
  held.count += 1;
  if (addedAfter(bottle, held)) Object.assign(held, bottle);
  line.counted.set(digest, held);

  const { leader } = line;
  const leads = !leader || held.count > leader.count || (held.count === leader.count && addedAfter(held, leader));
  if (leads) Object.assign(line, { leader: held, text });
}

/** The note a line shows once all its bottles are counted; '' without any. */
const noteToShow = (line) => shortNote(line.text);

module.exports = { MAX_NOTE_LENGTH, shortNote, noNotesYet, countNote, noteToShow };
