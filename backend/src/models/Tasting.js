const mongoose = require('mongoose');
const {
  MODES, KEY_HOLDERS, SCALES, METHODS, REVEAL_STEPS, STATUSES, ROLES, TASTER_STATES, GUESS_FIELDS, GUESS_POINTS, LIMITS,
  GRID_FIELDS, GRID_LEVELS, gridFieldDefs, FLAVOUR_MODES,
} = require('../config/tastings');

// A tasting: an evening with a host, a flight of wines and a group of
// tasters, each of whom scores and notes every wine. One document holds all
// of it, so "is this wine still open for scores" and the score itself are one
// atomic update (services/tastingEntryOps), and one read answers a poll.
//
// The order of `wines` is the order the host arranged the flight in. A wine
// gets its letter and its bag number when the tasting starts
// (services/tastingOps.startTasting); tasters only ever address a glass by
// that letter, so nothing sent to a blind taster ties a glass to a wine
// before its reveal. A letter or a bag number is dealt once: a wine that
// leaves the flight takes its own along, and no other wine ever gets it.

const { ObjectId } = mongoose.Schema.Types;

// What the label said when the wine was put in the flight. The references
// are the truth while they exist; this keeps the tasting readable after a
// bottle is deleted or a registry wine is merged away, and it is all there is
// for a wine that was typed in.
const labelSchema = new mongoose.Schema({
  name: { type: String, trim: true, maxlength: LIMITS.labelText, default: '' },
  producer: { type: String, trim: true, maxlength: LIMITS.labelText, default: '' },
  vintage: { type: String, trim: true, maxlength: 12, default: '' },
  type: { type: String, trim: true, maxlength: 20, default: null },
}, { _id: false });

// A country, region or grape as a tasting holds it: the taxonomy row's id and
// its name as it was. Deliberately not a reference: a tasting is a record of
// one evening, and a variety merged into another next year does not change
// what was poured or guessed. An id is compared first, the name otherwise.
const namedSchema = new mongoose.Schema({
  id: { type: ObjectId, default: null },
  name: { type: String, trim: true, maxlength: 100, default: '' },
}, { _id: false });
const regionSchema = new mongoose.Schema({
  id: { type: ObjectId, default: null },
  name: { type: String, trim: true, maxlength: 100, default: '' },
  // The country the region lies in: half the points go to a wrong region of the right country.
  country: { type: ObjectId, default: null },
}, { _id: false });

// What a wine's levels are known to be, for the tasters' own to be compared
// with at its reveal (services/tastingGrid): a copy of the registry profile's
// four, taken when the wine joins the flight, and the host's to correct until
// then. `from` to `to` is the range of steps the profile's word covers and
// `level` the step, where one is known; a host's step is a range of one, and is
// there with `host`. `source` is who wrote the profile the others are from, null
// for a wine that has none.
const referenceLevelSchema = new mongoose.Schema({
  level: { type: Number, min: 1, max: 5, default: null },
  from: { type: Number, min: 1, max: 5, required: true },
  to: { type: Number, min: 1, max: 5, required: true },
  host: { type: Boolean, default: undefined },
}, { _id: false });
const structureSchema = new mongoose.Schema({
  source: { type: String, enum: ['ai', 'curator', null], default: null },
  ...Object.fromEntries(GRID_LEVELS.map((field) => [field, { type: referenceLevelSchema, default: null }])),
}, { _id: false });

// What a wine IS, for the guessing: taken from the registry and the bottle
// when the wine joins the flight, and the host's to correct before the
// reveal (the registry does not know every wine's region or grapes); a price
// nobody guesses, until the tasting is closed. The price a bottle brings along
// is its owner's: one from somebody else's cellar comes without
// (services/tastingOps.resolveWineInputs).
const answerSchema = new mongoose.Schema({
  country: { type: namedSchema, default: null },
  region: { type: regionSchema, default: null },
  appellation: { type: String, trim: true, maxlength: LIMITS.labelText, default: '' },
  grapes: { type: [namedSchema], default: [] },
  producer: { type: String, trim: true, maxlength: LIMITS.labelText, default: '' },
  vintage: { type: String, trim: true, maxlength: 12, default: '' },
  price: { type: Number, min: 0, default: null },
  currency: { type: String, trim: true, maxlength: 3, default: null },
  structure: { type: structureSchema, default: null },
}, { _id: false });

// A taster's guess for one glass: the same shapes, plus the wine of the
// line-up they think it is (a wine's _id in this tasting; sent and shown as
// the pick key of its row, and right for every glass of the same wine:
// services/tastingLineup).
const guessSchema = new mongoose.Schema({
  wine: { type: ObjectId, default: null },
  grapes: { type: [namedSchema], default: [] },
  country: { type: namedSchema, default: null },
  region: { type: regionSchema, default: null },
  appellation: { type: String, trim: true, maxlength: LIMITS.labelText, default: '' },
  vintage: { type: String, trim: true, maxlength: 12, default: '' },
  producer: { type: String, trim: true, maxlength: LIMITS.labelText, default: '' },
  price: { type: Number, min: 0, default: null },
}, { _id: false });

const guessFieldSchema = new mongoose.Schema({
  field: { type: String, enum: GUESS_FIELDS, required: true },
  points: { type: Number, min: 0, max: GUESS_POINTS.max, default: GUESS_POINTS.standard },
}, { _id: false });

// What a taster made of one glass, where the tasting has a grid: only the
// fields it asks for hold anything. With nothing in it there is none.
const gridSchema = new mongoose.Schema(gridFieldDefs(), { _id: false });

// One flavour, as it was typed (utils/flavourText cleanFlavour). `key` is the
// word's name in a fixed list of flavours. There is no such list, and nothing
// writes one: the comparison (flavourId) goes by it where it is there.
const flavourDefs = () => ({
  name: { type: String, required: true, trim: true, maxlength: LIMITS.flavourText },
  key: { type: String, trim: true, maxlength: 40, match: /^[a-z0-9_.-]+$/, default: undefined },
});
const flavourSchema = new mongoose.Schema(flavourDefs(), { _id: false });
// The same with how many tasters chose it, and nothing of who they were.
const flavourCountSchema = new mongoose.Schema({ ...flavourDefs(), count: { type: Number, required: true } }, { _id: false });

// How many tasters placed a wine on each of the five steps of a level.
const levelCountsSchema = new mongoose.Schema(
  Object.fromEntries(GRID_LEVELS.map((field) => [field, { type: [Number], default: undefined }])),
  { _id: false },
);

// The group's figures for one wine, frozen when the tasting closes: the
// record of the evening stays as it was when a guest's entries are deleted
// later, or a taster's account is.
const resultSchema = new mongoose.Schema({
  // All on the tasting's own scale (services/tastingTally). In a tasting that
  // is ranked they are ranks: average is the average rank, low the best rank
  // the wine got (the smallest number), high the worst, rank its place. They
  // count the sound wines alone, and a faulty one there has none of them.
  average: { type: Number, default: null },
  count: { type: Number, default: 0 },
  spread: { type: Number, default: null },    // standard deviation
  low: { type: Number, default: null },
  high: { type: Number, default: null },
  rank: { type: Number, default: null },
  // Where the tasting has a grid, for the levels it asks for.
  levels: { type: levelCountsSchema, default: undefined },
  // Where the tasters name flavours: the words at least two of them gave this
  // wine, most first, and how many gave it any (services/tastingFlavours).
  flavours: { type: [flavourCountSchema], default: undefined },
  flavourTasters: { type: Number, default: undefined },
}, { _id: false });

// How many of the group preferred the first wine of the evening to the second,
// frozen with the results and for the same reason: counted again from the
// entries that are left, a clear winner could become a split group, or the
// other way round. The wines go by their letters (services/tastingStats).
const headToHeadSchema = new mongoose.Schema({
  first: { type: String, maxlength: 3 },
  second: { type: String, maxlength: 3 },
  forFirst: { type: Number, default: 0 },
  forSecond: { type: Number, default: 0 },
  undecided: { type: Number, default: 0 },
  clear: { type: Boolean, default: false },
}, { _id: false });

// The host's note of what the evening cost, for the people who share it to pay
// each other (services/tastingCost). No money moves through here.
const costSchema = new mongoose.Schema({
  // One figure the host typed, in the tasting's currency. Null: nothing is shared.
  total: { type: Number, min: 0, max: LIMITS.cost, default: null },
  // The shares of people whose rows were deleted once the results were out: a count that names nobody.
  gone: { type: Number, min: 0, default: 0 },
}, { _id: false });

const wineSchema = new mongoose.Schema({
  flight: { type: Number, min: 1, max: LIMITS.flights, default: 1 },
  letter: { type: String, maxlength: 3, default: null },
  // The number on the bag the bottle goes in: its place in the flight when
  // the letters were dealt, and the next free number for a late bottle.
  bag: { type: Number, min: 1, default: null },
  // Put in the flight once the tasting was running: everyone saw it come.
  late: { type: Boolean, default: false },
  // What a taster calls this wine when they pick it from a semi-blind
  // line-up: random, so that unlike the _id it says nothing about the order
  // the wines were added in. Of the same wine poured twice the row goes by the
  // key of the one put in first (services/tastingLineup).
  pick: { type: String, default: null },
  wineDefinition: { type: ObjectId, ref: 'WineDefinition', default: null },
  bottle: { type: ObjectId, ref: 'Bottle', default: null },
  // The member who put the wine in the flight. They are the one asked, once,
  // whether their bottle should be marked as drunk. A guest who takes their
  // seat along to an account takes the wines they brought with it. Of somebody
  // who has left it is kept, with their bottle, while the tasting is open, to
  // count against the wines they may bring; a closed one ties no wine to anybody
  // who is not in it.
  addedBy: { type: ObjectId, ref: 'User', default: null },
  // Where each taster brings a bottle: the _id of the taster row that brought
  // this one, a member's or a guest's. Null where nobody brings any (every
  // wine is the host's), and once its bringer is no longer in the tasting.
  broughtBy: { type: ObjectId, default: null },
  // A guest put it in, so no account stands by it. It outlives the guest's row,
  // to count against the number of wines a guest may bring; a wine left without
  // an account because one was erased is none of these (services/tastingBringers).
  byGuest: { type: Boolean, default: false },
  // The mode the tasting was in when a taster brought it: how much they were
  // told the table would read of it. Null for a wine the host put in.
  broughtIn: { type: String, enum: MODES, default: null },
  label: { type: labelSchema, default: () => ({}) },
  answer: { type: answerSchema, default: () => ({}) },
  revealedAt: { type: Date, default: null },
  // The bottle was corked, or something else was wrong with it: the host's to
  // say while the tasting runs or is revealed (services/tastingFaulty). The wine
  // has no place, and no part in anything that compares the wines.
  faulty: { type: Boolean, default: false },
  drunkAnsweredAt: { type: Date, default: null },
  result: { type: resultSchema, default: null },
});

const tasterSchema = new mongoose.Schema({
  // A member, or null for a guest: a person without an account who joined by
  // link. What is kept about a guest is this row (a display name, the hash of
  // the key their browser holds, when they came, and what the host noted of the
  // evening's cost for them: whether they share it and whether they have paid)
  // and their entries, and, on a wine they brought, whose it is. Their own
  // actions are in the activity log by the row, without their address or their
  // browser (services/tastingShared.auditRequestOf); only a flood of requests is
  // written down by the address it came from (middleware/tastingLimits).
  user: { type: ObjectId, ref: 'User', default: null },
  guestName: { type: String, trim: true, maxlength: LIMITS.guestName, default: null },
  guestKeyHash: { type: String, default: null },
  // A guest without a phone: added by name by the host, who types in what
  // they wrote on a printed sheet. Never has a user or a key, so nobody signs
  // in as one (services/tastingPaperOps).
  paper: { type: Boolean, default: false },
  role: { type: String, enum: ROLES, default: 'taster' },
  state: { type: String, enum: TASTER_STATES, default: 'joined' },
  // The scale this taster scores on, where the host lets each choose.
  scale: { type: String, enum: SCALES, default: null },
  invitedAt: { type: Date, default: null },
  // Since when they have their seat.
  joinedAt: { type: Date, default: null },
  // When they said yes to a tasting whose seats were taken: the order of the
  // waiting list. It stays when a seat becomes theirs, as the mark of where
  // they came from, until the results are out or the tasting closes
  // (services/tastingSeats.afterTheLine).
  waitingSince: { type: Date, default: null },
  // "Save your notes to your cellar?" is asked once; this is when it was answered.
  notesAnsweredAt: { type: Date, default: null },
  notesSaved: { type: Boolean, default: false },
  // The shares of the evening's cost this person carries: 0 = the host took
  // them out, 1 = the host put them in, null = as it goes by itself, in when
  // they had their seat before the results were out (services/tastingCost.inSplit).
  // A number, so that "pays for two" is a wider range and not a second field.
  costParts: { type: Number, min: 0, default: null },
  // The host ticked this person's share as paid.
  costPaid: { type: Boolean, default: false },
  // Where something is guessed: what they earned and what there was to earn,
  // frozen when the tasting closes, since what a wine was can go later on: its
  // price goes with whoever paid it. On their own row, so it goes with them.
  // Not there for somebody who is not in that table (services/tastingGuessTable).
  guessed: {
    type: new mongoose.Schema({ points: { type: Number, required: true }, of: { type: Number, required: true } }, { _id: false }),
    default: undefined,
  },
});

const entrySchema = new mongoose.Schema({
  taster: { type: ObjectId, required: true },
  wine: { type: ObjectId, required: true },
  score: { type: Number, default: null },
  scale: { type: String, enum: SCALES, required: true },
  // The score on the 0–100 scale of utils/ratingUtils, through which a score
  // given on one scale is read on another.
  normalized: { type: Number, default: null },
  // Where the wines are ranked: this wine's place among the wines of its
  // flight, 1 the best, as the taster gave it: with the faulty ones among them,
  // which services/tastingTally soundPlaces leaves out. A flight is ranked in
  // one update (services/tastingRanking).
  rank: { type: Number, min: 1, default: null },
  note: { type: String, maxlength: LIMITS.note, default: '' },
  guess: { type: guessSchema, default: null },
  grid: { type: gridSchema, default: null },
  // Where the tasters name flavours: this one's words, in the order they gave them.
  flavours: {
    type: [flavourSchema],
    default: [],
    validate: { validator: (v) => !v || v.length <= LIMITS.flavours, message: `At most ${LIMITS.flavours} flavours for a glass` },
  },
  updatedAt: { type: Date, default: Date.now },
}, { _id: false });

// What the host wrote about the evening once it was closed, and the page it is
// published on (services/tastingWriteupOps). It belongs to the host who wrote
// it: whatever gives the tasting another host takes it away in the same write
// and deletes the reports on it.
const writeupSchema = new mongoose.Schema({
  // Plain text with its line breaks. Empty is allowed: the page then shows the results alone.
  text: { type: String, maxlength: LIMITS.writeup, default: '' },
  // The link of the page, there exactly while it is published. Kept as it is,
  // like joinCode, because the host has to be shown it again.
  token: { type: String, default: null },
  publishedAt: { type: Date, default: null },
  editedAt: { type: Date, default: null },
  // When a moderator took the page down; the next publication clears it.
  takenDownAt: { type: Date, default: null },
}, { _id: false });

const tastingSchema = new mongoose.Schema({
  host: { type: ObjectId, ref: 'User', required: true },
  // The tasting passed to its host when the account of the one who held it was
  // erased (services/tastingErasure): they are never named as who hosted it.
  hostInherited: { type: Boolean, default: false },
  // The group whose evening this is (models/TastingGroup), or null. One that
  // points at a group that is gone reads as none everywhere, and is cleared by
  // the daily job (services/tastingGroupRetention).
  group: { type: ObjectId, ref: 'TastingGroup', default: null },
  name: {
    type: String,
    required: [true, 'A tasting needs a name'],
    trim: true,
    maxlength: [LIMITS.name, `Tasting name too long (max ${LIMITS.name} characters)`],
  },
  date: { type: Date, default: null },
  place: { type: String, trim: true, maxlength: LIMITS.place, default: '' },
  theme: { type: String, trim: true, maxlength: LIMITS.theme, default: '' },
  mode: { type: String, enum: MODES, default: 'open' },
  keyHolder: { type: String, enum: KEY_HOLDERS, default: 'host' },
  // Each taster brings a bottle and puts it in the flight themselves. Unless
  // the wines are open, nobody else is told what it is before its reveal, the
  // host included (services/tastingBringers).
  bring: { type: Boolean, default: false },
  // Scored or ranked. Where the wines are ranked the two scale settings stay as they are, unused.
  method: { type: String, enum: METHODS, default: 'score' },
  scale: { type: String, enum: SCALES, default: '100' },
  // Each taster may score on the scale they are used to; the tally converts.
  ownScale: { type: Boolean, default: false },
  revealStep: { type: String, enum: REVEAL_STEPS, default: 'end' },
  // What the tasters are asked to guess about each glass, with the points of
  // each. Empty: a tasting that only scores.
  guessFields: { type: [guessFieldSchema], default: [] },
  // What each taster assesses about each glass, in the order of
  // config/tastings GRID_FIELDS. Empty: no grid.
  gridFields: { type: [{ type: String, enum: GRID_FIELDS }], default: [] },
  // The screens take a taster through a glass one field at a time. How it is
  // shown and nothing more; never true without a grid.
  drill: { type: Boolean, default: false },
  // Whether each taster names the flavours of a glass.
  flavourMode: { type: String, enum: FLAVOUR_MODES, default: 'off' },
  // The key the form it was started from sent along (services/tastingOps.
  // createTasting): the same start sent again finds this tasting.
  requestKey: { type: String, maxlength: 64 },
  // The currency the wines' prices are in, for a price guess and for value.
  currency: { type: String, trim: true, maxlength: 3, default: null },
  // Whether the results tell everyone in the tasting what each wine cost. The
  // host's to say; where the price is guessed the reveal tells it anyway.
  showPrices: { type: Boolean, default: false },
  // How many people taste, the host included; null for as many as come. A seat
  // is a taster row in the state 'joined', and there can be more of them than
  // this by the host's own hand (services/tastingSeats).
  seats: { type: Number, min: 1, max: LIMITS.tasters, default: null },
  // Never set to null as a whole: its fields are written by path.
  cost: { type: costSchema, default: () => ({}) },
  status: { type: String, enum: STATUSES, default: 'planned' },
  // Counts every change another taster's screen has to show; a poll that
  // sends the number it holds gets the tasting back only when it moved.
  version: { type: Number, default: 1 },
  // The link a host shares so people can join. It only lets someone become a
  // taster of this one tasting, and the host has to be able to show it again
  // at the table, so it is kept as it is (as a published wine list keeps its
  // link). A guest's own key is another matter: only its hash is kept.
  joinCode: { type: String },
  joinOpen: { type: Boolean, default: false },
  // How many letters (and bag numbers) have been dealt in all, the wines
  // taken out since included: the next late bottle gets the one after.
  lettersDealt: { type: Number, min: 0, default: 0 },
  startedAt: { type: Date, default: null },
  revealedAt: { type: Date, default: null },
  closedAt: { type: Date, default: null },
  guestsPurgedAt: { type: Date, default: null },
  wines: {
    type: [wineSchema],
    default: [],
    validate: { validator: (v) => !v || v.length <= LIMITS.wines, message: `A tasting holds at most ${LIMITS.wines} wines` },
  },
  // The row of a member who declined stays until the tasting closes, so they
  // are not invited a second time, and does not count towards the most people
  // a tasting holds (services/tastingPeopleOps counts them in its guarded
  // writes).
  tasters: {
    type: [tasterSchema],
    default: [],
    validate: {
      validator: (v) => !v || v.filter((t) => t.state !== 'declined').length <= LIMITS.tasters,
      message: `A tasting holds at most ${LIMITS.tasters} tasters`,
    },
  },
  // The members the host has taken out of it, from a seat or from the waiting
  // list, whether or not it is in a group: it can be put in one later. They
  // cannot come back through its group (services/tastingGroupSeat), only by an
  // invitation or a link of the host's. Empty again when the tasting closes, or
  // has stood still for long enough (services/tastingRetentionJob).
  keptOut: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
  entries: { type: [entrySchema], default: [] },
  // Something has been entered for a glass: set by every write that adds an
  // entry (services/tastingEntryOps, tastingRanking), and it stays when the
  // entry goes again, with the person or by their own hand. From then on a seat
  // that comes free is the host's to give (services/tastingSeats).
  scoringBegun: { type: Boolean, default: false },
  // Null until the tasting closes, and after that where no two wines could be compared.
  headToHead: { type: headToHeadSchema, default: null },
  // The letter of the best wine for its money, frozen with the results: a price
  // that leaves with an erased account must not make another wine the best.
  // Which glass it was, never what it cost. Null where there was none to name.
  bestValue: { type: String, maxlength: 3, default: null },
  // Only a closed tasting with a wine in it ever has one, so a page never tells of a wine that is hidden.
  writeup: { type: writeupSchema, default: undefined },
}, { timestamps: true });

tastingSchema.index({ host: 1, updatedAt: -1 });
tastingSchema.index({ 'tasters.user': 1, updatedAt: -1 });
// A group's evenings, newest first. Most tastings have no group and are not in
// it. "After the first id there can be" is every id, and "after the empty text"
// below every text: a filter by $type says the same, but MongoDB does not use
// such an index to look one of them up.
tastingSchema.index({ group: 1, createdAt: -1 }, { partialFilterExpression: { group: { $gt: new mongoose.Types.ObjectId('0'.repeat(24)) } } });
tastingSchema.index({ joinCode: 1 }, { unique: true, partialFilterExpression: { joinCode: { $gt: '' } } });
// The page of a write-up is looked up by its link. "After the empty text", as for the join code.
tastingSchema.index({ 'writeup.token': 1 }, { unique: true, partialFilterExpression: { 'writeup.token': { $gt: '' } } });
// One tasting for each start a member sent, however often it was sent.
tastingSchema.index({ host: 1, requestKey: 1 }, { unique: true, partialFilterExpression: { requestKey: { $gt: '' } } });
tastingSchema.index({ 'wines.wineDefinition': 1 });
// Erasing an account clears who added which wine (services/tastingErasure).
tastingSchema.index({ 'wines.addedBy': 1 });
// The retention job's two reads: tastings to close, closed ones with guests left.
tastingSchema.index({ status: 1, updatedAt: 1 });

module.exports = mongoose.model('Tasting', tastingSchema);
