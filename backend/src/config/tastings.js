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
  // People on the waiting list, from which on the join link adds nobody to it.
  // Somebody the host invited may always wait.
  waiting: 20,
  // Tastings one member may host that are not closed yet, and in all.
  openPerHost: 25,
  perHost: 500,
  // The most tastings one answer lists: all a member can host, and a hundred
  // they are a taster in. A list cut off there says so.
  listed: 600,
  // What is read of the text a member searches their tastings for.
  search: 100,
  // Members one host may invite in any 24 hours, over all their tastings:
  // enough to fill the largest table once. Each invitation is a notification
  // carrying the host's own words, so it has a budget, taken before the
  // invitation is written (services/tastingInviteBudget); the join link has none.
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
});

// A guest is a person without an account: only their row (models/Tasting) and
// their entries, deleted this many days after the tasting closed.
const GUEST_RETENTION_DAYS = 30;

// A tasting nobody closes still ends, so the guests' clock starts: this many
// days after everything was revealed, or, for a tasting with guests in it
// that never got that far, after the later of its last change and its date
// (services/tastingRetentionJob).
const AUTO_CLOSE_REVEALED_DAYS = 7;
const AUTO_CLOSE_IDLE_DAYS = 45;

// A seat given up sooner than this after it was taken is no news to the host:
// somebody tapped, and tapped back.
const SEAT_NOTICE_AFTER_MS = 10 * 60 * 1000;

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

module.exports = {
  MODES, KEY_HOLDERS, KEY_HOLDERS_BY_MODE, keyHoldersFor, needsHelper, SCALES, METHODS, isRanked, REVEAL_STEPS, STATUSES, ROLES, TASTER_STATES,
  GUESS_FIELDS, GUESS_POINTS, asksForPrice, showsPrices, LIMITS, GUEST_RETENTION_DAYS, AUTO_CLOSE_REVEALED_DAYS, AUTO_CLOSE_IDLE_DAYS,
  SEAT_NOTICE_AFTER_MS, RATE, letterAt,
};
