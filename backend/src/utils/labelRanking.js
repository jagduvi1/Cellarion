/**
 * Which of some wines a label names, judged by the words a phone read off it:
 * loose lines in any order, with misread letters, beside mottos, addresses and
 * the text of the law. No database and no AI: services/labelWineMatch finds the
 * wines and this ranks them.
 *
 *   readLabel(lines)      what was read, ready to search and to compare
 *   judge(wines, label)   the wines that may be it, best first
 *   compare(wine, label)  one wine against it, and isSure() of that
 *
 * A wine here is { id, name, producer, appellation, type, regionName,
 * countryName, grapeNames, otherProducers }, as the search index holds it
 * (services/search), and what a stored row says beyond that: colour,
 * classification and labelSweetness. `otherProducers`: the other names of its
 * producer.
 */
const { NAME_COLOUR_TERMS } = require('./crossFieldChecks');
const { statedStyle, styleOf } = require('./styleTerms');
const { editDistance } = require('./textDistance');
const { effectiveColour } = require('./wineColour');

const LIMITS = Object.freeze({
  // Read of what is sent; the rest is ignored.
  lines: 40, lineChars: 120, words: 80, wordChars: 24,
  // Searched with it, and how much of what is found is looked at and told.
  queries: 10, hitsPerQuery: 20, ranked: 120, candidates: 5,
  // The ranking runs on the one process every member shares, and a member can
  // give wines names of any words. So of a wine's name, producer and so on only
  // the first words count, and there is an end to looking for misread ones:
  // after this many letters only the same word is the same. A usual label takes
  // a sixth of them, and one with a long back label half to four fifths.
  fieldWords: 12, letters: 200000,
});

// Words of the legal, bottling and volume lines and the countries, folded. They
// never name a wine.
const QUIET = new Set((
  'mis mise bouteille bouteilles propriete proprietaire proprietaires recoltant recolte recoltees viticulteur viticulteurs vigneron vignerons eleveur negociant eleve futs chene appellation controlee protegee origine contient sulfites sulfite produit fondee fonde societe civile fermiere '
  + 'product products produce produced bottled bottling by grown contains sulphites established estd since family owned handcrafted wine wines imported importer vintage winemakers shipped matured barrels appointment majesty queen '
  + 'imbottigliato integralmente prodotto viticoltore viticoltori vinificato denominazione controllata garantita indicazione geografica tipica contiene solfiti vendemmia '
  + 'gutsabfullung erzeugerabfullung abfuller deutscher qualitatswein pradikatswein landwein enthalt sulfit seit familienweingut '
  + 'embotellado elaborado propiedad origen denominacion denominacio qualificada calificada protegida producto sulfitos cosecha vinedos propios '
  + 'engarrafado origem produzido denominacao controlada produto contem colheita '
  + 'france italy italia germany deutschland spain espana portugal australia argentina chile austria osterreich zealand africa states united usa canada greece hungary switzerland '
  + 'vol volume alc alcohol ml cl ltr depuis docg doc aoc aop igt igp doca dop').split(' '));
// Too common to find a wine by; they count a quarter.
const COMMON = new Set((
  'de du des la le les l d et y e and und di del della dei degli il lo el los las do da dos das the of a au aux en von zu zum am im vin '
  + 'grand grande gran chateau domaine weingut bodega bodegas cantina tenuta cascina podere azienda agricola maison cave cellars winery estate vineyard vineyards vigneti vigne vignes vieilles old vines vine '
  + 'cuvee cru classe premier reserve reserva riserva selection classico superiore red white rouge blanc rosso bianco tinto blanco rose brut dry trocken st saint ste sainte').split(' '));

// The words by which wines of one producer differ, though they are too common
// to find one by. The colours are in NAME_COLOUR_TERMS and what is said of
// sweetness and ripeness in utils/styleTerms; these are the tiers and the rest.
const TIERS = new Map([
  ['reserve', 'reserve'], ['reserva', 'reserve'], ['riserva', 'reserve'], ['gran', 'gran'],
  ['premier', 'premier'], ['1er', 'premier'], ['superiore', 'superiore'], ['superieur', 'superiore'], ['classico', 'classico'],
  ['vieilles', 'vieilles'], ['extra', 'extra'], ['nature', 'nature'],
  // Read as one another otherwise: long words with the same ending.
  ['spatburgunder', 'spatburgunder'], ['grauburgunder', 'grauburgunder'], ['weissburgunder', 'weissburgunder'],
]);

// ── Words ───────────────────────────────────────────────────────────────────

const foldText = (value) => String(value || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase()
  .replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/ß/g, 'ss').replace(/ø/g, 'o');
// Cut by letters: half a letter outside the basic plane makes Meilisearch refuse the whole search.
const cut = (word) => (word.length > LIMITS.wordChars ? Array.from(word).slice(0, LIMITS.wordChars).join('') : word);
const wordsOf = (value) => (foldText(value).match(/[\p{L}\p{N}]+/gu) || []).map(cut);
const fieldWords = (value) => [...new Set(wordsOf(value))].slice(0, LIMITS.fieldWords);
/** Letters and digits a reader takes for each other become one. Both sides of a comparison go through it. */
const shape = (word) => word.replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/0/g, 'o').replace(/[1i]/g, 'l').replace(/5/g, 's').replace(/8/g, 'b');
const isCommon = (word) => word.length < 2 || COMMON.has(word);
// A number of one digit finds nothing, but in a name it counts: 5 puttonyos are not 6.
const weight = (word) => (/^\d$/.test(word) || !(isCommon(word) || QUIET.has(word)) ? 1 : 0.25);

/** Whether more than `max` letters of `a` are nowhere in `b`: then it takes more than `max` mistakes, and there is no need to look closer. */
function isOther(a, b, max) {
  let missing = 0;
  for (let i = 0; i < a.length; i++) if (!b.includes(a[i]) && ++missing > max) return true;
  return false;
}

/** 1 = the same word, 0 = another word, between: read with mistakes. Both already through shape(). */
function likeness(label, a, b) {
  if (a === b) return 1;
  const short = Math.min(a.length, b.length);
  const max = short >= 10 ? 3 : short >= 7 ? 2 : short >= 4 ? 1 : 0;
  if (!max || Math.abs(a.length - b.length) > max || label.letters >= LIMITS.letters) return 0;
  label.letters += short;
  if (isOther(a, b, max)) return 0;
  const distance = editDistance(a, b, max);
  return distance > max ? 0 : 1 - (1.5 * distance) / Math.max(a.length, b.length);
}

const QUIET_SHAPES = [...QUIET].filter((word) => word.length >= 6).map(shape);
/** A word that never names a wine, also when it was misread. */
function isQuiet(word) {
  if (QUIET.has(word)) return true;
  if (word.length < 5) return false;
  const read = shape(word);
  return QUIET_SHAPES.some((quiet) => {
    const max = quiet.length >= 9 ? 2 : 1;
    return editDistance(read, quiet, max) <= max;
  });
}

const asDigits = (word) => word.replace(/[odq]/g, '0').replace(/[li]/g, '1').replace(/s/g, '5').replace(/z/g, '2').replace(/b/g, '8').replace(/g/g, '9');
/** A year, also a misread one: it is no name. */
const looksLikeYear = (word) => word.length === 4 && /\d/.test(word) && /^(1[89]|20)\d\d$/.test(asDigits(word));
/** A year a bottle can have, read without a mistake. */
const isVintage = (word) => /^(19[5-9]\d|20[0-4]\d)$/.test(word) && Number(word) <= new Date().getFullYear() + 1;
// A line that says of what other thing its year is: the house, the bottling, the disgorgement, the print.
const OTHER_YEAR = new RegExp('©|\\bdal \\d|\\b('
  + 'since|estab\\w*|estd?|founded|depuis|fonde\\w*|seit|gegrundet|desde|fundad\\w*|fondat\\w*|'
  + 'bottled|bouteilles?|imbottigliat\\w*|abgefullt|embotellad\\w*|engarrafad\\w*|disgorge\\w*|degorge\\w*|degorgiert|copyright)\\b');
// A price with small cents, "19 99", looks like a year in two pieces. The vintages in a shop begin with 20.
const PRICE = /[$€£]|\b(kr|sek|nok|dkk|chf|eur|usd|gbp)\b/i;
/** The line with a year that was read in two pieces, "20 23" or "201 8", in one. A piece of a longer number is no year. */
const withWholeYear = (line) => (PRICE.test(line) ? line
  : line.replace(/(?<!\d ?)(?:19\d ?|20 ?\d ?)\d(?! ?\d)/g, (year) => year.replaceAll(' ', '')));
/** The line of the volume and the alcohol. "N°5" and "100% Pinot Noir" are names. */
const isMeasure = (line) => /(?<!\b10)\d ?[%°]/.test(line) || /\d ?(m[l1i]|c[l1i]|vo[l1i]|l)\b/i.test(line);
/**
 * A piece of a sentence, as on a back label: three words in small letters. In a
 * name the words that count begin with a capital. (A script without capitals
 * has no small letters here either.)
 */
const isRunningText = (line) => (line.match(/(?<![\p{L}\p{M}\p{N}])\p{Changes_When_Titlecased}[\p{L}\p{M}]{2,}/gu) || [])
  .map(foldText).filter((word) => !isCommon(word) && !QUIET.has(word)).length >= 3;
const STORY_LINES = 3; // this many lines of it are a story
const isScrap = (query) => query.length < 4; // of a longer word, most often

/** The colour, the tier, the sweetness and the ripeness these folded words state. */
function statedBy(words) {
  const { pradikat, sweetness } = statedStyle(words.join(' '));
  return [...pradikat, ...sweetness, ...words.map((word) => NAME_COLOUR_TERMS.get(word) || TIERS.get(word)).filter(Boolean)];
}

// ── The label ───────────────────────────────────────────────────────────────

/**
 * The words of these lines: { read, naming }. The lines with the fewest words
 * come first, because a name is short and what a back label tells would use up
 * the words that are read. The line of the volume is left out whole, because
 * its numbers would be taken for those of a name ("5 Puttonyos").
 */
function wordsByLine(lines) {
  const read = [];
  const naming = [];
  let left = LIMITS.words;
  for (const line of lines.filter((text) => !isMeasure(text)).map(wordsOf).sort((a, b) => a.length - b.length)) {
    const words = line.slice(0, left);
    left -= words.length;
    read.push(words);
    const names = words.filter((word) => !isQuiet(word) && !looksLikeYear(word));
    if (names.some((word) => !isCommon(word))) naming.push(names);
  }
  return { read, naming };
}

/**
 * What the phone read: { read, naming, stated, vintage, queries } and what the
 * comparing needs. `naming`: the lines that can name a wine, without the words
 * that never do. The story on a back label speaks of other wines, of food and
 * of the law, so it is left out when another line names a wine. One or two
 * lines of running text are no story: they can be a name in small letters.
 * `stated`: what is said of colour, tier and sweetness. `queries`: one for each
 * naming line, because Meilisearch reads only ten words of a query; the
 * shortest first, but scraps of two or three letters last. `vintage`: the year,
 * or null when none or several were read. A year in running text counts only
 * when no other line names a wine.
 */
function readLabel(sent) {
  const lines = sent.slice(0, LIMITS.lines).map((line) => withWholeYear(line.slice(0, LIMITS.lineChars)));
  const titles = lines.filter((line) => !isRunningText(line));
  const hasTitle = wordsByLine(titles).naming.length > 0;
  const hasStory = lines.length - titles.length >= STORY_LINES;
  const { read: words, naming } = wordsByLine(hasTitle && hasStory ? titles : lines);
  const years = new Set((hasTitle ? titles : lines).filter((line) => !OTHER_YEAR.test(foldText(line))).flatMap(wordsOf).filter(isVintage));

  const read = words.map((line) => line.map(shape));
  const telling = naming.map((line) => line.filter((word) => !isCommon(word)));
  // Brut stands on nearly every Champagne and in few of their names, so it tells nothing apart.
  const stated = new Set(words.flatMap(statedBy).filter((what) => what !== 'brut'));
  return {
    read,
    naming,
    // Each word once, and each pair of neighbours as one word.
    single: [...new Set(read.flat())],
    joined: [...new Set(read.flatMap((line) => line.slice(1).map((word, i) => line[i] + word)))],
    // The words that are not common, each once, and line by line those of them
    // that are long enough to count against a wine they are not from.
    telling: [...new Set(telling.flat().map(shape))],
    counting: telling.map((line) => line.filter((word) => word.length >= 4 && !/\d/.test(word)).map(shape)),
    stated,
    printed: new Map(),
    asOne: new Map(),
    explained: new Map(),
    letters: 0,
    vintage: years.size === 1 ? [...years][0] : null,
    queries: [...new Set(naming.map((line) => line.slice(0, 10).join(' ')))]
      .sort((a, b) => isScrap(a) - isScrap(b) || a.length - b.length).slice(0, LIMITS.queries),
  };
}

/** How surely the label prints this word: whole, in two parts, or inside a longer one. */
function printed(label, word) {
  const wanted = shape(word);
  const known = label.printed.get(wanted);
  if (known !== undefined) return known;
  let best = label.single.includes(wanted) ? 1 : 0;
  if (best < 1) for (const read of label.single) best = Math.max(best, likeness(label, wanted, read));
  if (best < 1 && wanted.length >= 5) for (const read of label.joined) best = Math.max(best, likeness(label, wanted, read));
  if (best < 0.9 && wanted.length >= 5 && label.single.some((read) => read.length > wanted.length && read.includes(wanted))) best = 0.9;
  label.printed.set(wanted, best);
  return best;
}

/** How surely the label prints these two words as one. With a number in it only the same will do: "BIN707" is not Bin 407 misread. */
function printedAsOne(label, pair) {
  const wanted = shape(cut(pair.join('')));
  if (!label.asOne.has(wanted)) {
    label.asOne.set(wanted, /\d/.test(pair.join(''))
      ? Number(label.single.includes(wanted))
      : Math.max(0, ...label.single.map((read) => likeness(label, wanted, read))));
  }
  return label.asOne.get(wanted);
}

/**
 * How surely the label prints each word of these fields, by word. Two neighbours
 * can stand there as one: "CADEL" for Ca' del. It can still count as a word that
 * is not the wine's (`stray`), so such a wine is found, and asked about.
 */
function printedWords(label, fields) {
  const seen = new Map(fields.flat().map((word) => [word, printed(label, word)]));
  for (const field of fields) {
    for (let i = 1; i < field.length; i++) {
      const pair = [field[i - 1], field[i]];
      const apart = Math.max(...pair.map((word) => seen.get(word)));
      if (apart < 1 && printedAsOne(label, pair) > apart) pair.forEach((word) => seen.set(word, printedAsOne(label, pair)));
    }
  }
  return seen;
}

/**
 * The words of the label that a word of a wine accounts for, as [word, how many
 * of its letters are left over]: the same one, or one that holds the other. All
 * through shape().
 */
function explainedBy(label, known) {
  let words = label.explained.get(known);
  if (!words) {
    words = label.telling.flatMap((read) => {
      if (known.length >= 5 && read.includes(known)) return [[read, read.length - known.length]];
      return (read.length >= 4 && known.includes(read)) || likeness(label, known, read) >= 0.6 ? [[read, 0]] : [];
    });
    label.explained.set(known, words);
  }
  return words;
}

/** How much of these words is on the label (printedWords), 0 to 1. */
function share(words, seen) {
  let hit = 0;
  let all = 0;
  for (const word of words) {
    all += weight(word);
    hit += weight(word) * seen.get(word);
  }
  return all ? hit / all : 0;
}

// ── The wines ───────────────────────────────────────────────────────────────

/** A field without its common words, or whole when it has no others. */
const tellingWords = (words) => {
  const telling = words.filter((word) => weight(word) === 1);
  return telling.length ? telling : words;
};

const NAMED = 0.4; // this much of the telling words names a wine or a producer

/**
 * One wine against the label: { wine, rank, name, producer, score, named,
 * house, placed, stray, extra, against, left, untold }.
 * `name` and `producer`: how much of each is on the label, 0 to 1; `score`:
 * the two and the appellation in one number, which is told to programs.
 * `named`: whether the label names the wine, by its name or its producer, and
 * `house`: how much of the producer's telling words it has, 0 to 1. Common
 * words alone name nobody: "Domaine de la" is half of many names. `placed`:
 * whether the producer is only the name of the place the wine comes from.
 * `rank` is what orders the wines: the words found count for a wine and the
 * missing ones against it, so of a producer's wines the one that explains most
 * of the label wins.
 * The rest is the other way round, what the wine does not account for: the
 * words that count anywhere (`stray`) and in a line that also names the wine
 * (`extra`: "Barolo Bricco Voghera", where the wine is only a "Barolo"), what
 * the label states of colour, tier and sweetness (`against`), and how many
 * letters are left over of all words that are not common: also numbers, and the
 * rest of a word that holds one of the wine's (`left`).
 * `untold`: whether the name has a tier that the label does not print: a "Gran
 * Reserva" is not the Reserva of the label.
 */
function compare(wine, label) {
  // A producer with several names has one of them on the label: the one that explains most of it.
  // The others are no strangers there, as an estate can print both.
  const names = [wine.producer, ...(wine.otherProducers || [])];
  const each = names.map((producer) => compareAs({ ...wine, producer, otherProducers: names.filter((name) => name !== producer) }, label));
  return { ...each.reduce((best, one) => (one.rank > best.rank ? one : best)), wine };
}

function compareAs(wine, label) {
  const name = fieldWords(wine.name);
  const producer = fieldWords(String(wine.producer || '').replace(/\s*\([^)]*\)/g, ''));
  const appellation = fieldWords(wine.appellation);
  const own = [...new Set([...name, ...producer, ...appellation])];
  const known = [...new Set([...own, ...fieldWords(wine.regionName), ...fieldWords(wine.countryName), ...fieldWords(wine.grapeNames), ...(wine.otherProducers || []).flatMap(fieldWords)])];

  const { pradikat, sweetness } = styleOf(wine);
  const has = new Set([...statedBy([...known, ...fieldWords(wine.classification)]), ...pradikat, ...sweetness, effectiveColour(wine)]);
  const against = [...label.stated].filter((what) => !has.has(what)).length;

  const seen = printedWords(label, [name, producer, appellation]);
  let rank = -0.75 * against;
  for (const word of own) rank += weight(word) * (2 * seen.get(word) - 1);
  const shapes = name.map(shape);
  if (name.length > 1 && label.read.some((line) => shapes.every((word) => line.some((read) => likeness(label, word, read) >= 0.7)))) rank += 0.5;

  const over = new Map(); // the words of the label it accounts for, with the letters left over of each
  for (const word of known) for (const [read, letters] of explainedBy(label, shape(word))) over.set(read, Math.min(letters, over.get(read) ?? letters));
  const left = label.telling.reduce((sum, read) => sum + (over.get(read) ?? read.length), 0);
  const stray = new Set();
  const extra = new Set();
  for (const line of label.counting) {
    const foreign = line.filter((read) => !over.has(read));
    foreign.forEach((read) => stray.add(read));
    if (foreign.length < line.length) foreign.forEach((read) => extra.add(read));
  }

  const n = share(name, seen);
  const p = share(producer, seen);
  const score = 0.45 * n + 0.45 * p + 0.1 * (appellation.length ? share(appellation, seen) : (n + p) / 2);
  const house = share(tellingWords(producer), seen);
  const places = new Set([...appellation, ...fieldWords(wine.regionName), ...fieldWords(wine.countryName)]);
  return {
    wine, rank, name: n, producer: p, score: Math.round(score * 100) / 100,
    named: house >= NAMED || share(tellingWords(name), seen) >= NAMED, house,
    placed: tellingWords(producer).every((word) => places.has(word)),
    stray: stray.size, extra: extra.size, against, left,
    untold: name.some((word) => TIERS.has(word) && !label.stated.has(TIERS.get(word)) && seen.get(word) === 0),
  };
}

// When a wine is taken without asking. A photo of a whole bottle seldom reaches
// it, and it can still be the wrong wine: that is why every program is told to
// show the others and "none of these" as well.
const SURE = Object.freeze({ name: 0.8, producer: 0.8, lead: 0.5, stray: 3, extra: 0, against: 0 });

/** Whether both the name and the producer are on the label. */
const isWhole = (compared) => compared.name >= SURE.name && compared.producer >= SURE.producer;
/** Whether a wine is the label's when nothing else comes close. */
const isSure = (compared) => isWhole(compared) && !compared.untold
  && compared.extra <= SURE.extra && compared.stray <= SURE.stray && compared.against <= SURE.against;

/**
 * { ranked, ahead }: the wines that may be this label (compare), best first,
 * and whether the first is well before the second. A label that has the whole
 * producer brings the wines of that house also when it has nothing of their
 * names: often no more can be read, and one of a few is quickly chosen. A
 * producer that is recorded as "Mendoza" is no house: many labels print that.
 */
function judge(wines, label) {
  const ranked = wines.map((wine) => compare(wine, label))
    .filter((compared) => (compared.rank > -1.5 && compared.named) || (compared.house >= SURE.producer && !compared.placed))
    .sort((a, b) => b.rank - a.rank || a.stray - b.stray);
  const [first, second] = ranked;
  const ahead = Boolean(first) && (!second || first.rank - second.rank >= SURE.lead);
  return { ranked: ranked.slice(0, LIMITS.candidates), ahead };
}

/**
 * Whether the label speaks against a wine that its barcode says it is: it does
 * not name this one; or not its producer, beside words that are not this
 * wine's ("Barolo" is on the label of many houses); or it has the name of
 * another one and not of this one, as with a sister wine. `first` is the wine
 * that was ranked first (judge), if any.
 */
function speaksAgainst(compared, label, first) {
  if (!label.naming.length) return false;
  const another = first && first.name >= SURE.name && compared.name < SURE.name && first.rank - compared.rank >= SURE.lead;
  return another || !compared.named || (compared.house < NAMED && compared.stray > 0);
}

// How many letters a label may hold that a waiting wine does not account for:
// enough for a place, an owner and who drew the label, seven or eight words.
const OUTRIGHT_LEFT = 50;

/**
 * The one of some wines that the label names outright, or null. For wines that
 * only their member knows of: a list of guesses must not bring one out, so the
 * name and the producer are on the label, and little beside them. Letters are
 * counted and not words, because several guesses can be written as one word.
 * Whether it is sure is decided with the other wines (judge).
 */
function namedOutright(wines, label) {
  const [first] = wines.map((wine) => compare(wine, label))
    .filter((compared) => isWhole(compared) && compared.left <= OUTRIGHT_LEFT)
    .sort((a, b) => b.rank - a.rank);
  return first ? first.wine : null;
}

/**
 * The `max` wines whose name and producer share the most words with the label,
 * by a cheap count, for a list that is too long to compare whole.
 */
function closestByWords(wines, label, max) {
  if (wines.length <= max) return wines;
  const read = new Set(label.single);
  const shared = (wine) => [...fieldWords(wine.name), ...fieldWords(wine.producer)].filter((word) => !isCommon(word) && read.has(shape(word))).length;
  return wines.map((wine) => [shared(wine), wine]).sort(([a], [b]) => b - a).slice(0, max).map(([, wine]) => wine);
}

module.exports = {
  LIMITS, SURE, readLabel, compare, isSure, judge, speaksAgainst, namedOutright, closestByWords,
  _internal: { printed },
};
