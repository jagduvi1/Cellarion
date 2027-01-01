import { formatNumber } from '../utils/appLocale';
import { AXES, stepKey } from '../utils/profileLevels';

// Tastings: the fixed words and limits the screens need. The server's copy
// is backend/src/config/tastings.js, which decides; config/tastings.test.js
// reads both and fails when they drift.

export const MODES = ['open', 'semi_blind', 'blind', 'double_blind'];
export const KEY_HOLDERS_BY_MODE = {
  open: ['host'],
  semi_blind: ['host'],
  blind: ['host'],
  double_blind: ['helper', 'split'],
};
/**
 * Who may hold the key, for the host to choose from. Where each taster brings
 * a bottle nobody does, unless the wines are open.
 */
export const keyHoldersFor = (mode, bring = false) => (bring && mode !== 'open' ? ['bringers'] : KEY_HOLDERS_BY_MODE[mode]);
/** Does somebody have to bag the bottles for the host? Not where the host holds the key, or everyone bags their own. */
export const needsHelper = (tasting) => tasting.keyHolder === 'helper' || tasting.keyHolder === 'split';
export const SCALES = ['100', '20', '5'];
// How the wines are judged: each taster scores them, or puts the wines of a
// flight in order, best first.
export const METHODS = ['score', 'rank'];
export const isRanked = (tasting) => tasting.method === 'rank';
export const REVEAL_STEPS = ['wine', 'flight', 'end'];
export const LIMITS = {
  wines: 40, winesPerTaster: 4, flights: 10, tasters: 60, search: 100, name: 120, place: 120, theme: 500, note: 480, guestName: 40, guessGrapes: 3,
  cost: 9999999, groupName: 80, writeup: 4000, gridAppearance: 80, gridNose: 160, flavours: 8, flavourText: 40,
};

// What a taster may be asked to guess about a glass, in the order the forms
// show them. 'wine' (which wine of the line-up is this) is for a semi-blind
// tasting only.
export const GUESS_FIELDS = ['wine', 'grape', 'country', 'region', 'appellation', 'vintage', 'producer', 'price'];
export const GUESS_POINTS = { standard: 10, max: 100 };
/** Is the price among the things guessed? */
export const asksForPrice = (guessFields) => guessFields.some((f) => f.field === 'price');
/** Does the host show what the wines cost, in a tasting where nobody guesses it? */
export const onlyShowsPrices = (tasting) => Boolean(tasting.showPrices) && !asksForPrice(tasting.guessFields);

// What a taster may be asked to assess about a glass, in the order the senses
// meet a wine: two lines in their own words, then levels on five steps.
export const GRID_FIELDS = ['appearance', 'nose', 'sweetness', 'acidity', 'tannin', 'alcohol', 'body', 'intensity', 'finish'];
export const GRID_TEXTS = ['appearance', 'nose'];
export const GRID_LEVELS = GRID_FIELDS.filter((field) => !GRID_TEXTS.includes(field));
export const LEVEL_STEPS = [1, 2, 3, 4, 5];
// The names of the steps of the levels a registry profile does not have;
// utils/profileLevels names the steps of the other four.
export const GRID_STEPS = {
  alcohol: ['low', 'medium-', 'medium', 'medium+', 'high'],
  intensity: ['low', 'medium-', 'medium', 'medium+', 'high'],
  finish: ['short', 'medium-', 'medium', 'medium+', 'long'],
};
/** The fields of a tasting's grid, in their order. Empty where it has none. */
export const gridFieldsOf = (tasting) => tasting.gridFields || [];
/** Of these the ones that are levels: counted, and compared at the reveal. */
export const levelsOf = (fields) => fields.filter((field) => GRID_LEVELS.includes(field));
/** Is anything filled in for this field of a grid? */
export const isPlaced = (grid, field) => Boolean(grid && grid[field]);

// Whether the tasters name the flavours of each wine: not, or each in words of their own.
export const FLAVOUR_MODES = ['off', 'free'];
export const asksForFlavours = (tasting) => (tasting.flavourMode || 'off') !== 'off';

/**
 * What a taster gives a glass, part by part, in the order they give it: the same
 * at the table (TastingTable, DrillSteps), on the sheet the host types in from
 * (PaperSheet), on a printed one with a grid (TastingPrint) and where the results
 * tell what somebody gave (TastingResults). With a grid they say first what they
 * find in the glass, then what they guess, and what they think of it last.
 */
export const glassOrder = (tasting) => (gridFieldsOf(tasting).length
  ? ['grid', 'flavours', 'guess', 'score', 'note']
  : ['score', 'flavours', 'note', 'guess']);

/**
 * Has a taster nothing left to do at this glass, for the dots and for the
 * glass the table opens on? Once it has its score, or its place where the wines
 * are ranked: what is entered last, after a grid and the guess that goes with
 * one. The host is told by the server's own rule who is done (backend
 * services/tastingGuess isDone).
 */
export const entryDone = (entry, tasting) => ((isRanked(tasting) ? entry?.rank : entry?.score) ?? null) !== null;

/**
 * The wine of a glass as the page to score on names it, or null for one that is
 * served blind. Whoever holds the key gets every name from the server and reads
 * them off the key (HostPanel KeyCard). Here a hidden wine has no name for them
 * either: somebody else may have bagged the bottles, and the others at the table
 * can see their phone.
 */
export const wineAtTable = (tasting, glass) => (tasting.mode !== 'open' && tasting.me.holdsKey && !glass.revealed ? null : glass.wine);

/**
 * What a taster guesses about a glass. Nothing where the server says so: at a
 * bottle they brought, or while they hold the key and others taste (backend
 * services/tastingGuessTable guessingIn).
 */
export const guessedAt = (tasting, glass) => (glass.noGuess ? [] : tasting.guessFields.map((f) => f.field));

/**
 * The wines a glass can be matched to in a semi-blind tasting, a row for each:
 * a taster's flight. The host's flight has a row for each bottle, and the
 * server sends them the tasters' line-up beside it, where each taster brings a
 * bottle once the tasting has started. The same wine poured twice is one row,
 * and a guess that names it is right for either glass (backend
 * services/tastingLineup, which says what the same wine is).
 */
export const lineupOf = (tasting) => tasting.lineup || tasting.flight || [];

// The steps a score moves in when it is dragged or nudged. Finer values can
// still be typed where the scale has them (utils/ratingUtils SCALE_META).
// Stars move in tenths, as everywhere else in the app, so the score shown is
// the score stored.
export const SCORE_STEP = { 100: 1, 20: 0.5, 5: 0.1 };

/** The letter of the glass at `index` (0 → A, 25 → Z, 26 → AA), as the server deals them. */
export function letterAt(index) {
  const last = String.fromCharCode(65 + (index % 26));
  return index < 26 ? last : letterAt(Math.floor(index / 26) - 1) + last;
}

/**
 * What the person who adds a wine has before them. Sent along with it, so the
 * server can say no when the tasting has started, or its mode has changed, since:
 * then adding one is another thing (backend services/tastingOps.readShown).
 */
export const asShown = ({ status, mode }) => ({ status, mode });

/** What a mode is called and what it means for the people at the table. */
export function modeText(t, mode) {
  switch (mode) {
    case 'semi_blind':
      return {
        name: t('tastings.mode.semiBlind', 'Semi-blind'),
        hint: t('tastings.mode.semiBlindHint', 'Everyone knows which wines are poured, not which glass is which.'),
      };
    case 'blind':
      return {
        name: t('tastings.mode.blind', 'Blind'),
        hint: t('tastings.mode.blindHint', 'The tasters see only letters. You hold the key, so you know the wines. With Double blind a helper holds it, and you taste blind too.'),
      };
    case 'double_blind':
      return {
        name: t('tastings.mode.doubleBlind', 'Double blind'),
        hint: t('tastings.mode.doubleBlindHint', 'Only letters, and you taste blind too: a helper holds the key.'),
      };
    default:
      return {
        name: t('tastings.mode.open', 'Open'),
        hint: t('tastings.mode.openHint', 'Everyone sees which wine is in which glass.'),
      };
  }
}

/** Who holds the key of a double-blind tasting, in words. */
export function keyHolderText(t, keyHolder) {
  return keyHolder === 'split'
    ? {
        name: t('tastings.key.split', 'You bag, a helper letters'),
        hint: t('tastings.key.splitHint', 'You number the bags in flight order. Your helper gets a card that turns each number into a letter, so nobody knows the whole key.'),
      }
    : {
        name: t('tastings.key.helper', 'A helper bags the bottles'),
        hint: t('tastings.key.helperHint', 'Your helper sees which letter goes on which wine. You see only letters.'),
      };
}

export function methodText(t, method) {
  return method === 'rank' ? t('tastings.method.rank', 'Ranking') : t('tastings.method.score', 'Scores');
}

/** "Average rank 1.8": what the group made of a wine that was ranked, to the two decimals the places go by. */
export function averageRankText(t, average) {
  const rank = formatNumber(average, { maximumFractionDigits: 2 });
  return t('tastings.results.averageRank', { rank, defaultValue: 'Average rank {{rank}}' });
}

/** "2 of 6": where a wine stands in its flight. */
export const placeText = (t, n, total) => t('tastings.table.place', { n, total, defaultValue: '{{n}} of {{total}}' });

/** What stands by a glass the host marked, on screen and on paper: its bottle was faulty (backend services/tastingFaulty). */
export const faultyText = (t) => t('tastings.faulty.label', 'Faulty bottle, not counted');

/**
 * What every taster is told before they write: what they enter is read by the
 * whole table once the host reveals the wine. Said where a taster comes in
 * without passing the lobby or the guest's form: on a member's join card, and
 * by the note at the table. A join link does not say how the wines are
 * judged, so the words hold for scores and for ranks. They hold for a tasting
 * grid and for flavours too, which the sentences about scores or a ranking do not
 * name: with either it is also said in the lobby and on a sheet to rank on, and at
 * the table before the first field of a grid, or before the flavours of a ranking.
 */
export const shownAtRevealText = (t) => t('tastings.shownAtReveal', 'What you enter for a wine is shown to everyone in the tasting when the host reveals it.');

/** The same where the wines are ranked, with what a ranking is: in the lobby, and by the note at the table. */
export const rankedAtRevealText = (t) => t('tastings.rank.shownAtReveal', 'You put the wines of each flight in order, best first. Your ranking and notes are shown to everyone in the tasting when the host reveals the flight.');

/** "Seats taken: 9 of 12": for the host, and for whoever is asked to come. */
export const seatsTakenText = (t, tasting) => t('tastings.seats.taken', { taken: tasting.counts.tasters, total: tasting.seats, defaultValue: 'Seats taken: {{taken}} of {{total}}' });
/** What a yes gets somebody where every seat is taken, said before they tap it, and the button they tap: by the link, in the lobby, on the list of tastings and on the page of a group. */
export const seatsFullText = (t) => t('tastings.seats.full', 'Every seat is taken. If you join, you wait in line for a seat.');
export const joinWaitingText = (t) => t('tastings.seats.joinWaiting', 'Join the waiting list');

/**
 * What the page of a write-up is and who can read it: to the host before they
 * publish, and to who was there. The page itself adds nobody's name; what the
 * tasting is called may be one, also where its host never typed it: an evening of
 * a group is called after the group (backend services/tastingShared nextTastingName).
 */
export const writeupAboutText = (t) => t('tastings.writeup.about', 'A page for people who were not there: the tasting\'s name and date, the wines with the group\'s result, and the host\'s text. No taster\'s name, score or note is on it, unless the tasting\'s name or the host\'s text has one. Anyone who has the link can read it.');

export function guessFieldText(t, field) {
  switch (field) {
    case 'wine': return t('tastings.guess.wine', 'Which wine');
    case 'grape': return t('tastings.guess.grape', 'Grape');
    case 'country': return t('tastings.guess.country', 'Country');
    case 'region': return t('tastings.guess.region', 'Region');
    case 'appellation': return t('tastings.guess.appellation', 'Appellation');
    case 'vintage': return t('tastings.guess.vintage', 'Vintage');
    case 'producer': return t('tastings.guess.producer', 'Producer');
    default: return t('tastings.guess.price', 'Price');
  }
}

/** What a field of the tasting grid is called: a wine word the app has elsewhere wherever there is one. */
export function gridFieldText(t, field) {
  switch (field) {
    case 'appearance': return t('tastings.grid.appearance', 'Appearance');
    case 'nose': return t('reviews.aroma', 'Aroma / Nose');
    case 'alcohol': return t('tastings.grid.alcohol', 'Alcohol');
    case 'intensity': return t('tastings.grid.intensity', 'Flavour intensity');
    case 'finish': return t('reviews.finish', 'Finish');
    default: return t(`somm.profile.${field}`, { sweetness: 'Sweetness', acidity: 'Acidity', tannin: 'Tannin', body: 'Body' }[field]);
  }
}

/**
 * What a step of a level is called: ('body', 5) → "Full". It stands as the
 * value of its field ("Body: Full"), never in a sentence, where the word would
 * have to agree with its noun in several languages.
 */
export function gridStepText(t, field, level) {
  const name = (AXES[field] ? AXES[field].steps : GRID_STEPS[field])[level - 1];
  if (name === 'short') return t('tastings.grid.short', 'Short');
  if (name === 'long') return t('tastings.grid.long', 'Long');
  return t(`somm.profile.value.${stepKey(name)}`, name);
}

export const flavoursText = (t) => t('bottleDetail.flavours', 'Flavours');
/** That each taster gives a wine words for its flavours: on the switch the host turns, and in the lobby. */
export const flavoursAskedText = (t) => t('tastings.flavours.setup', 'The tasters name the flavours of each wine');

/** What a vintage field keeps of what is typed in it: the figures of a year, or NV. */
export const typedVintage = (text) => text.toUpperCase().replace(/[^0-9NV]/g, '');
/** Is this a whole vintage: a year there has been, or NV? The server's twin is utils/validation parseAndValidateVintage. */
export const isVintage = (text) => text === 'NV' || (/^\d{4}$/.test(text) && Number(text) >= 1900 && Number(text) <= new Date().getFullYear());
/** The vintage somebody meant who is done typing: two figures are the latest year that ends in them ("18" is 2018, "98" is 1998). Empty for what is none. */
export const wholeVintage = (text) => {
  const year = new Date().getFullYear();
  const meant = /^\d{2}$/.test(text) ? String(year - ((year - Number(text)) % 100)) : text;
  return isVintage(meant) ? meant : '';
};

export function revealStepText(t, step) {
  if (step === 'wine') return t('tastings.reveal.stepWine', 'After each wine');
  if (step === 'flight') return t('tastings.reveal.stepFlight', 'After each flight');
  return t('tastings.reveal.stepEnd', 'All at the end');
}

export function statusText(t, status) {
  if (status === 'running') return t('tastings.status.running', 'Under way');
  if (status === 'revealed') return t('tastings.status.revealed', 'Results are in');
  if (status === 'closed') return t('tastings.status.closed', 'Closed');
  return t('tastings.status.planned', 'Planned');
}

/**
 * "Brovia — Barolo Cannubi 2016", from what a tasting says a wine is. A wine
 * whose name already carries its producer ("Cloudy Bay Sauvignon Blanc" by
 * Cloudy Bay) is said once. The server's twin is tastingShared.wineLine.
 */
export function wineLine(wine) {
  if (!wine) return '';
  const name = wine.name || '';
  const producer = wine.producer || '';
  const repeated = producer && name.toLowerCase().includes(producer.toLowerCase());
  const full = producer && name && !repeated ? `${producer} — ${name}` : name || producer;
  return [full, wine.vintage].filter(Boolean).join(' ');
}

/** A row of the line-up as it reads: its wine, and "× 2" after one that stands in two glasses. */
export const lineupLine = (row) => [wineLine(row.wine), row.count > 1 && `×\u00a0${row.count}`].filter(Boolean).join(' ');
