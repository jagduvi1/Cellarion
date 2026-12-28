/**
 * Whether a wine is the one somebody names shortly, the way a wine list does:
 * "Vajra, Barolo Albe" for G.D. Vajra — Barolo Albe, "Penfolds, Bin 389" for the
 * Bin 389 Cabernet Shiraz. No database: services/shortNameMatch finds the wines
 * and this judges them.
 *
 * A short name leaves words out, so every word that was said has to be on the
 * wine, and what the wine says beyond them decides how sure the answer is. The
 * label ranking (utils/labelRanking) asks the other way round, how much of a wine
 * is on a label, because a label says more than the wine's name.
 */
const { NAME_COLOUR_TERMS } = require('./crossFieldChecks');
const { grapeSearchNames } = require('./grapeDisplay');
const { normalizeString, resolveCountryName } = require('./normalize');
const { editDistance } = require('./textDistance');
const { effectiveColour } = require('./wineColour');

const FIELD_WORDS = 16; // of each field: a member can give a wine a name of any length

// Said or left out as it comes, on a wine list and in the registry: the small words, the marks of the law, what a winery calls itself.
const LOOSE = new Set((
  'de du des da do dos das di del della dei degli d la le les l el los las il lo the and et e y und of von vom zu zum '
  + 'docg doc aoc aop ava igt igp do doca dop vdp nv '
  + 'domaine domaines chateau weingut bodega bodegas cantina cantine tenuta cascina podere azienda agricola maison cave caves winery estate vineyard vineyards wines cellars famille family brut').split(' '));
// Grapes a colour belongs to: without it Pinot Blanc would be any Pinot.
const COLOURED = new Set('pinot grenache garnacha garnatxa sauvignon chenin muscat moscato cabernet picpoul ugni seyval malvasia lambrusco clairette tempranillo'.split(' '));

const wordsOf = (value) => (String(value || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
  .replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ß/g, 'ss').replace(/ø/g, 'o')
  .match(/[\p{L}\p{N}]+/gu) || []).slice(0, FIELD_WORDS);
const isYear = (word) => /^(19|20)\d\d$/.test(word);
const isLoose = (word) => LOOSE.has(word) || (word.length < 2 && !/\d/.test(word));

/** The same word, with a slip of the pen in a long one. A number is never nearly the same. */
function sameWord(a, b) {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 5 || /\d/.test(a + b)) return false;
  const max = shorter < 9 ? 1 : 2;
  return editDistance(a, b, max) <= max;
}
const has = (words, word) => words.some((one) => sameWord(one, word));

/** The colour words of a name that say its colour, and are no part of a grape. */
const coloursIn = (name) => name.filter((word, i) => NAME_COLOUR_TERMS.has(word) && !COLOURED.has(name[i - 1]));

/**
 * What was said, ready to compare: null when it names no producer and no wine.
 * @param {{ name: string, producer?: string, type?: string, country?: string, appellation?: string }} said
 */
function readShortName({ name, producer, type, country, appellation }) {
  const nameWords = wordsOf(name);
  const colours = coloursIn(nameWords);
  const needed = [...new Set([...wordsOf(producer), ...nameWords])]
    .filter((word) => !isLoose(word) && !isYear(word) && !colours.includes(word));
  if (!needed.length) return null;
  return {
    needed,
    colour: effectiveColour({ type }) || (colours.length ? NAME_COLOUR_TERMS.get(colours[0]) : null),
    country: normalizeString(resolveCountryName(country || '') || ''),
    appellation: placeWords(appellation),
  };
}

const placeWords = (value) => wordsOf(value).filter((word) => !isLoose(word));
/** Whether two appellations are two places: "Fixin" and "Marsannay", not "Sonoma" and "Sonoma Coast". */
function otherPlace(a, b) {
  if (!a.length || !b.length) return false;
  const within = (small, large) => small.every((word) => has(large, word));
  return !within(a, b) && !within(b, a);
}

const houseWords = (wine) => wordsOf(wine.producer).filter((word) => !isLoose(word));

/** Whether the wine is another one whatever its name: its colour or its country is not the one that was said. */
function contradicts(wine, said) {
  const colour = effectiveColour(wine);
  if (said.colour && colour && said.colour !== colour) return true;
  return !!(said.country && wine.country?.name && normalizeString(wine.country.name) !== said.country);
}

/** Whether the appellation that was said is another one than the wine's. */
const fromElsewhere = (wine, said) => otherPlace(said.appellation, placeWords(wine.appellation));

/**
 * How a wine answers to a short name, or null when it cannot be meant.
 * @param {object} wine – a registry row with country, region and grapes filled in
 * @param {object} said – of readShortName
 * @returns {null | { housed: boolean, more: number, other: number, houseUnsaid: number }}
 *   `housed`: its producer was named, by more than a place or a grape that is in its name too;
 *   `more`: words of its name that nobody said and nothing else explains, such as a vineyard or a
 *   ripeness, and one for an appellation that is not the one that was said; `other`: those its place, its grapes, its colour or its producer explain
 */
function answersTo(wine, said) {
  if (contradicts(wine, said)) return null;
  const house = [wine.producer, ...(wine.otherProducers || []).map((other) => other.name)].flatMap(wordsOf);
  const name = wordsOf(wine.name);
  const known = [wine.appellation, wine.region?.name, wine.country?.name, grapeSearchNames(wine)].flatMap(wordsOf);
  const all = [...house, ...name, ...known, ...wordsOf(wine.classification)];
  if (!said.needed.every((word) => has(all, word))) return null;

  const unsaid = name.filter((word) => !has(said.needed, word));
  const explained = unsaid.filter((word) => isLoose(word) || isYear(word) || NAME_COLOUR_TERMS.has(word) || has([...known, ...house], word));
  return {
    housed: said.needed.some((word) => has(house, word) && !has(known, word)),
    more: unsaid.length - explained.length + (fromElsewhere(wine, said) ? 1 : 0),
    other: explained.length,
    houseUnsaid: houseWords(wine).filter((word) => !has(said.needed, word)).length,
  };
}

const closer = (a, b) => a.more - b.more || a.other + a.houseUnsaid - b.other - b.houseUnsaid;

/**
 * The wines that answer to a short name, the closest first.
 * @param {object[]} wines – what a search for the words found, the wines that do not answer among them
 * @returns {{ wine: object|null, candidates: object[] }} `wine` when one alone is the closest and its name says
 *   nothing more than was said; otherwise the closest few as `candidates`
 */
function meantBy(wines, said, most = 3) {
  const fits = wines.map((wine) => ({ wine, fit: answersTo(wine, said) })).filter(({ fit }) => fit).sort((a, b) => closer(a.fit, b.fit));
  const housed = fits.filter(({ fit }) => fit.housed);
  if (!housed.length) {
    // Without a producer the name has to be one wine's alone: "Sassicaia", not "Barolo".
    const named = fits.filter(({ fit }) => fit.more === 0);
    return { wine: named.length === 1 ? named[0].wine : null, candidates: [] };
  }
  const [first, second] = housed;
  const alone = first.fit.more === 0 && (!second || closer(first.fit, second.fit) < 0);
  // "Leflaive" is Domaine Leflaive before it is Olivier Leflaive, also where only Olivier's wine is known.
  const anotherHouse = first.fit.houseUnsaid > 0
    && wines.some((wine) => { const house = houseWords(wine); return house.length > 0 && house.every((word) => has(said.needed, word)); });
  return alone && !anotherHouse ? { wine: first.wine, candidates: [] } : { wine: null, candidates: housed.slice(0, most).map(({ wine }) => wine) };
}

module.exports = { readShortName, meantBy, contradicts, fromElsewhere, wordsOf, sameWord };
