/**
 * Which registry wine an assistant means that read it off a menu, a shelf or a
 * page, where wines are written shortly. A second look, taken by
 * services/wineCheck when the match an add would use finds nothing certain: a
 * question can be answered with "probably this one", while an add must not link
 * a bottle to a wine nobody confirmed. Callers through it: the MCP tools
 * wine_fit and menu_fit. An add-on is not given this answer: its contract says
 * what the add that follows would do (openapi/addOns).
 *
 * Two looks, no AI. First the wines that carry every word that was said
 * (utils/shortWineName). When there is none, the text as if it were a label
 * (services/labelWineMatch), which forgives words the registry does not have.
 * What it finds there is told as a candidate only when it holds up beside what
 * was said. Nothing is stored.
 */
const { readShortName, meantBy, contradicts, fromElsewhere, wordsOf, sameWord } = require('../utils/shortWineName');
const { wineOfLabel, wineRowsNear } = require('./labelWineMatch');

const HITS = 40;
const LABEL_SCORE = 0.6; // below it the label ranking shares little more than a grape with the text
const CANDIDATE_SCORE = 0.8; // "close, ask": what a candidate that has every word is told with
const MOST = 3;

const numbersOf = (words) => words.filter((word) => /\d/.test(word) && !/^(19|20)\d\d$/.test(word)).sort().join(' ');

/** Whether a wine the label ranking found can be the one that was said: its colour, country, producer and numbers do not speak against it. */
function holdsUp(wine, described, said) {
  if (contradicts(wine, said)) return false;
  if (numbersOf(wordsOf(wine.name)) !== numbersOf(wordsOf(described.name))) return false;
  const house = wordsOf(wine.producer);
  return !described.producer || wordsOf(described.producer).some((word) => word.length > 2 && house.some((one) => sameWord(one, word)));
}

/**
 * @param {{ name: string, producer?: string, type?: string, country?: string, appellation?: string }} described
 * @param {string} userId – the member, never as a curator
 * @returns {Promise<{ wine: object|null, candidates: { wine: object, score: number }[] }>}
 */
async function wineByShortName(described, userId) {
  const none = { wine: null, candidates: [] };
  const said = readShortName(described);
  if (!said) return none;

  const near = await wineRowsNear(said.needed.slice(0, 10).join(' '), userId, HITS);
  const meant = meantBy(near, said, MOST);
  if (meant.wine) return { wine: meant.wine, candidates: [] };
  if (meant.candidates.length) return { wine: null, candidates: meant.candidates.map((wine) => ({ wine, score: CANDIDATE_SCORE })) };

  const read = await wineOfLabel({ lines: [described.producer, described.name, described.appellation].filter(Boolean) }, userId);
  if (read.wine && holdsUp(read.wine, described, said) && !fromElsewhere(read.wine, said)) return { wine: read.wine, candidates: [] };
  const close = [...(read.wine ? [{ wine: read.wine, score: CANDIDATE_SCORE }] : []), ...read.candidates];
  return { wine: null, candidates: close.filter(({ wine, score }) => score >= LABEL_SCORE && holdsUp(wine, described, said)).slice(0, MOST) };
}

module.exports = { wineByShortName };
