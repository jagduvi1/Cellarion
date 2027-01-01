/**
 * Tastings: the fixed words and limits of a tasting, read by the model, the
 * services (services/tasting*.js), both routers and the MCP tools. The
 * frontend keeps its own copy of the words in frontend/src/config/tastings.js.
 */

// What tasters know about the wines before the host reveals them.
//   open         the wines by name
//   semi_blind   the list of wines, but not which glass is which
//   blind        letters only; the host holds the key
//   double_blind letters only, and the host does not hold the key either
const MODES = Object.freeze(['open', 'semi_blind', 'blind', 'double_blind']);

// Who can read which letter stands for which wine before the reveal.
//   host    the host (open, semi_blind and blind)
//   helper  one taster the host chose, who bags the bottles
//   split   nobody: the host numbers the bags in flight order, the helper gets
//           a card that turns each bag number into a letter
//   bringers nobody: each taster brings a bottle and knows only their own
const KEY_HOLDERS = Object.freeze(['host', 'helper', 'split', 'bringers']);
const KEY_HOLDERS_BY_MODE = Object.freeze({
  open: Object.freeze(['host']),
  semi_blind: Object.freeze(['host']),
  blind: Object.freeze(['host']),
  double_blind: Object.freeze(['helper', 'split']),
});
const BRINGERS_ONLY = Object.freeze(['bringers']);
/**
 * Who may hold the key of a tasting, the one it gets by itself first. Where
 * each taster brings a bottle there is no choice: nobody holds it, unless the
 * wines are open and there is no key to hold.
 */
const keyHoldersFor = (mode, bring = false) => (bring && mode !== 'open' ? BRINGERS_ONLY : KEY_HOLDERS_BY_MODE[mode]);
/** Does this key holder need a taster who helps the host: somebody who bags the bottles, or turns bag numbers into letters? */
const needsHelper = (keyHolder) => keyHolder === 'helper' || keyHolder === 'split';
/** Does this taster hold the key: may they know which letter is which wine before the reveal? */
function holdsKey(tasting, me) {
  if (tasting.keyHolder === 'host') return me.role === 'host';
  if (tasting.keyHolder === 'helper') return me.role === 'helper';
  // split: the host knows the bags, the helper the card, nobody both.
  // bringers: each knows the wine they brought, and nobody the others'.
  return false;
}

// The rating scales of utils/ratingUtils.
const SCALES = Object.freeze(['5', '20', '100']);

// How the wines are judged.
//   score  each taster scores every wine, on the tasting's scale or their own
//   rank   each taster puts the wines of a flight in order, best first, and
//          the group's result is a wine's average rank: lower is better. The
//          scales are not used (services/tastingRanking)
const METHODS = Object.freeze(['score', 'rank']);
/** Are the wines of this tasting ranked rather than scored? One without a method is scored. */
const isRanked = (tasting) => tasting.method === 'rank';

// How much the host means to reveal at a time. It words the host's button
// and tells the tasters what to expect; the reveal itself names its wines.
const REVEAL_STEPS = Object.freeze(['wine', 'flight', 'end']);

// What a taster may be asked to guess about a glass. Each field the host
// turns on has its points; services/tastingGuess says how a guess earns
// them. 'wine' is "which wine of the line-up is in this glass", so it only
// exists where the tasters know the line-up: a semi-blind tasting.
const GUESS_FIELDS = Object.freeze(['wine', 'grape', 'country', 'region', 'appellation', 'vintage', 'producer', 'price']);
const GUESS_POINTS = Object.freeze({ standard: 10, max: 100 });
/** Is the price among the things guessed? */
const asksForPrice = (guessFields) => (guessFields || []).some((f) => f.field === 'price');
/**
 * Is what a revealed wine cost told to everyone in the tasting? Where the
 * price is guessed, and where the host chose to show the prices: a price is
 * somebody's purchase data, so otherwise only the host reads it.
 */
const showsPrices = (tasting) => Boolean(tasting.showPrices) || asksForPrice(tasting.guessFields);

// What a taster may be asked to assess about a glass, in the order the senses
// meet a wine: two lines in their own words, then seven levels on five steps
// (services/tastingGrid).
const GRID_FIELDS = Object.freeze(['appearance', 'nose', 'sweetness', 'acidity', 'tannin', 'alcohol', 'body', 'intensity', 'finish']);
const GRID_TEXTS = Object.freeze(['appearance', 'nose']);
const GRID_LEVELS = Object.freeze(GRID_FIELDS.filter((field) => !GRID_TEXTS.includes(field)));
// The names of the steps of the levels a registry profile does not have;
// config/profileLevels names the steps of the other four.
const GRID_STEPS = Object.freeze({
  alcohol: Object.freeze(['low', 'medium-', 'medium', 'medium+', 'high']),
  intensity: Object.freeze(['low', 'medium-', 'medium', 'medium+', 'high']),
  finish: Object.freeze(['short', 'medium-', 'medium', 'medium+', 'long']),
});
// "How you compare" says something of a field from this many wines on: one is
// a difference, not a habit.
const CALIBRATION_MIN_WINES = 3;

// Whether the tasters name the flavours of each wine (services/tastingFlavours).
//   off   they do not
//   free  each gives a glass up to LIMITS.flavours words of their own
const FLAVOUR_MODES = Object.freeze(['off', 'free']);
/** Do the tasters of this tasting name flavours? One without the setting does not ask. */
const asksForFlavours = (tasting) => (tasting.flavourMode || 'off') !== 'off';
// The words offered while a taster types: the flavours of the registry's tasting
// profiles that at least `minWines` wines share, the `max` most used, read once in
// `keepMs` and again after `retryMs` where that failed (services/tastingVocabulary).
const FLAVOUR_WORDS = Object.freeze({ max: 400, minWines: 3, keepMs: 24 * 60 * 60 * 1000, retryMs: 10 * 60 * 1000 });
// What is the group's word: one that at least `minTasters` chose. `shown` of them
// go out with a wine, and `kept` stay with a closed tasting.
const FLAVOUR_GROUP = Object.freeze({ minTasters: 2, shown: 12, kept: 40 });

const STATUSES = Object.freeze(['planned', 'running', 'revealed', 'closed']);
const ROLES = Object.freeze(['host', 'helper', 'taster']);
// Where a person stands: invited and still to answer; seated; no to the
// invitation; or yes where every seat was taken, on the waiting list
// (services/tastingSeats).
const TASTER_STATES = Object.freeze(['invited', 'joined', 'declined', 'waiting']);

const LIMITS = Object.freeze({
  wines: 40,
  // Wines one taster may bring, where each taster brings a bottle.
  winesPerTaster: 4,
  flights: 10,
  // The people of a tasting: everyone seated, waiting or invited and still to
  // answer, guests included, and not a member who declined. The most seats a
  // host can set, too.
  tasters: 60,
  guests: 40,
  // People on the waiting list, from which on nobody is added to it who was not
  // invited: not by the join link, nor through the tasting's group. Somebody the
  // host invited may always wait.
  waiting: 20,
  // Tastings one member may host that are not closed yet, and in all.
  openPerHost: 25,
  perHost: 500,
  // The most tastings one answer lists: all a member can host, and a hundred
  // they are a taster in. A list cut off there says so.
  listed: 600,
  // What is read of the text a member searches their tastings for.
  search: 100,
  // Members one host may invite in any 24 hours, over all their tastings and
  // the groups they organise: enough to fill the largest table once. Each
  // invitation is a notification carrying the host's own words, so it has a
  // budget, taken before the invitation is written
  // (services/tastingInviteBudget); the join link has none, and neither has a
  // tasting started from a group, whose members said yes to being invited:
  // that is counted by the group (groupSendsPerDay).
  invitesPerDay: 60,
  name: 120,
  place: 120,
  theme: 500,
  // A taster's note on one wine. With its score in front it has to fit a
  // journal pairing's notes (services/journalOps), where saved notes land.
  note: 480,
  guestName: 40,
  labelText: 200,
  // Grape varieties one guess may name: enough for a blend, too few to list them all.
  guessGrapes: 3,
  // What an evening may have cost, in whatever currency.
  cost: 9999999,
  // A group of members who taste together again and again (models/TastingGroup).
  // Its rows are everyone in it, invited to it, or who said no: with the
  // largest group at the table a third of the seats is left for guests.
  groupName: 80,
  groupMembers: 40,
  // Groups one member may organise.
  groupsPerOwner: 20,
  // Tastings started from one group in a day (UTC). Each one invites every
  // member, and a tasting deleted again makes room for the next one under
  // openPerHost, so without this one member could notify the others without end.
  groupSendsPerDay: 6,
  // The host's text about a closed tasting (services/tastingWriteupOps): two
  // sentences on each wine of a long flight are about 3,000 characters.
  writeup: 4000,
  // Reports on one write-up that wait for a moderator. More of them say nothing
  // new, and anybody who holds the link can send one.
  writeupReports: 20,
  // The two lines of a tasting grid.
  gridAppearance: 80,
  gridNose: 160,
  // Flavour words one taster gives one glass, and how long one may be (utils/flavourText).
  flavours: 8,
  flavourText: 40,
});

// An invitation to a group that nobody answered, or that was declined, is kept
// this many days: long enough that somebody who said no is not asked again at
// once (services/tastingGroupRetention). As long is kept that a member has left
// or was taken out, so the organiser is not offered them again.
const GROUP_INVITE_RETENTION_DAYS = 90;

// What the page of a group reads and shows (services/tastingGroupView).
const GROUP = Object.freeze({
  // Groups one answer lists, the most recently changed.
  listed: 100,
  // Tastings on one page of its history.
  historyPage: 30,
  historyPageMax: 60,
  // The newest tastings of a group its page knows of, and of these the closed
  // ones whose figures the tables are made of.
  maxTastings: 600,
  statTastings: 120,
  // Winners named beside one evening where the first place is shared; where the
  // wines were ranked in several flights, as many of each.
  winners: 3,
  // The best wines, and how many must have scored one: two people who agree make no best wine of a group.
  bestWines: 10,
  bestMinScores: 3,
  // People from the group's tastings the organiser is offered to invite.
  candidates: 20,
  // Of the members who have left, the last ones that are remembered.
  former: 200,
});

// How a tasting runs: what one that is started from a group, or held again,
// takes over from the one before it (services/tastingGroupOps.seedFrom). Never
// what it was about, when, where, which wines, who, or what it cost.
const COPIED_SETTINGS = Object.freeze([
  'mode', 'keyHolder', 'bring', 'method', 'scale', 'ownScale', 'revealStep', 'guessFields', 'gridFields', 'drill', 'flavourMode',
  'currency', 'showPrices', 'seats',
]);
// Of these, the ones that say something of the host and not of the evening: that
// what their own bottles cost is told to the table, and how many their table
// seats. They are taken over only from a tasting the same member hosted. So is a
// price among the things to guess, since the reveal then tells it as well; and
// the currency, unless the evening told everybody its prices: a tasting may get
// its first with the host's note of the cost, which nobody else is told of
// (services/tastingGroupOps.pickSettings).
const HOSTS_OWN_SETTINGS = Object.freeze(['showPrices', 'seats']);

/** How long each line of a grid may be. */
const GRID_TEXT_MAX = Object.freeze({ appearance: LIMITS.gridAppearance, nose: LIMITS.gridNose });

/**
 * The fields of one filled-in grid as a Mongoose schema takes them: a taster's
 * entry (models/Tasting) and the journal pairing it is saved into
 * (models/JournalEntry) hold the same thing.
 */
const gridFieldDefs = () => Object.fromEntries(GRID_FIELDS.map((field) => [field, GRID_TEXTS.includes(field)
  ? { type: String, trim: true, maxlength: GRID_TEXT_MAX[field], default: '' }
  : { type: Number, min: 1, max: 5, default: null }]));

// A guest is a person without an account: only their row (models/Tasting) and
// their entries, deleted this many days after the tasting closed.
const GUEST_RETENTION_DAYS = 30;

// A tasting nobody closes still ends, so the guests' clock starts: this many
// days after everything was revealed, or, for a tasting that never got that far
// and has guests in it, or a price that a guest who left had said, after the
// later of its last change and its date. One of members only stays open, and
// forgets by then who never had a seat at it (services/tastingRetentionJob).
const AUTO_CLOSE_REVEALED_DAYS = 7;
const AUTO_CLOSE_IDLE_DAYS = 45;

// A seat given up sooner than this after it was taken is no news to the host:
// somebody tapped, and tapped back. Nor is a notification of one that says the
// very same as another did less than this ago (services/tastingNotify).
const SEAT_NOTICE_AFTER_MS = 10 * 60 * 1000;

// How often one host's invitations to tastings ring the same member, over all
// their tastings (services/tastingNotify): not within `everyMs` of the last one
// that rang, nor within `afterNoMs` of it where one has come to nothing since, by
// the member's no or because the host took them out. The invitation itself is
// there to answer every time, and the host is told whom it did not ring.
const INVITATION_RINGS = Object.freeze({ everyMs: 24 * 60 * 60 * 1000, afterNoMs: 7 * 24 * 60 * 60 * 1000 });

// A report on a write-up is deleted this many days after a moderator has dealt
// with it (services/tastingWriteupReports): a reader without an account has no
// way of their own to have it erased.
const WRITEUP_REPORT_RETENTION_DAYS = 90;
// What one address may report. Whoever reads a write-up may have no account, so nobody else can be counted.
const WRITEUP_REPORTS = Object.freeze({ windowMs: 24 * 60 * 60 * 1000, perAddress: 5 });

// Requests a person may send in 15 minutes. A table shares one address, so
// these count each member and each guest, never the address; the address has
// a ceiling of its own against a flood, and joining by link is counted by
// address because nobody is known yet.
//
// Both address ceilings are worked out from the largest table there can be,
// all of it on one Wi-Fi, so that the room is never stopped where no single
// person is:
//   perAddress       every taster's screen asks whether anything moved every
//                    four seconds while the tasting runs (frontend hooks/
//                    useTasting), 225 times a window, and may spend their
//                    whole write budget on top, and the host the one for the
//                    tasters on paper: 60 × (225 + 400) + 900 = 38,400
//   joinsPerAddress  looking at the link and joining are one request each,
//                    and every seat may do both twice over (a reload, a name
//                    typed again): 60 × 2 × 2 = 240
const WINDOW_MS = 15 * 60 * 1000;
const POLLS_PER_WINDOW = WINDOW_MS / 4000;
const WRITES_PER_PERSON = 400;
// What a host types in for the tasters on paper has a budget of its own: one
// person enters what a whole table wrote, and must still be able to score,
// reveal and close. A save a second for the whole window is more than anyone
// types.
const PAPER_WRITES_PER_HOST = WINDOW_MS / 1000;
const RATE = Object.freeze({
  windowMs: WINDOW_MS,
  readsPerPerson: 900,
  // Of these, searches through the list. Each looks into every tasting the
  // member has, where a poll reads one number. The page sends one at a pause in
  // the typing, so this is eight pauses a minute, all window long.
  searchesPerPerson: 120,
  writesPerPerson: WRITES_PER_PERSON,
  paperWritesPerHost: PAPER_WRITES_PER_HOST,
  perAddress: LIMITS.tasters * (POLLS_PER_WINDOW + WRITES_PER_PERSON) + PAPER_WRITES_PER_HOST,
  joinsPerAddress: LIMITS.tasters * 2 * 2,
  // The page of a published write-up, read by whoever has its link.
  writeupReadsPerAddress: 120,
});

/** The letter of the glass at `index` (0 → A, 25 → Z, 26 → AA). */
function letterAt(index) {
  let n = index;
  let out = '';
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}
/** Glasses, or whatever else has a letter, in the order the letters are dealt: A before B, Z before AA. */
const byLetter = (a, b) => (a.letter.length - b.letter.length) || a.letter.localeCompare(b.letter);

module.exports = {
  MODES, KEY_HOLDERS, KEY_HOLDERS_BY_MODE, keyHoldersFor, needsHelper, holdsKey, SCALES, METHODS, isRanked, REVEAL_STEPS, STATUSES, ROLES, TASTER_STATES,
  GUESS_FIELDS, GUESS_POINTS, asksForPrice, showsPrices, GRID_FIELDS, GRID_TEXTS, GRID_LEVELS, GRID_STEPS, GRID_TEXT_MAX, CALIBRATION_MIN_WINES, gridFieldDefs,
  FLAVOUR_MODES, asksForFlavours, FLAVOUR_WORDS, FLAVOUR_GROUP, LIMITS, GROUP, GROUP_INVITE_RETENTION_DAYS, COPIED_SETTINGS, HOSTS_OWN_SETTINGS, GUEST_RETENTION_DAYS, AUTO_CLOSE_REVEALED_DAYS, AUTO_CLOSE_IDLE_DAYS,
  SEAT_NOTICE_AFTER_MS, INVITATION_RINGS, WRITEUP_REPORT_RETENTION_DAYS, WRITEUP_REPORTS, RATE, letterAt, byLetter,
};
