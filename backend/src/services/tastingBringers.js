/**
 * Whose a wine is, in a tasting where each taster brings a bottle
 * (models/Tasting `bring`). There a wine belongs to the taster row that
 * brought it (`broughtBy`), a member's or a guest's: that person knows what it
 * is and, once the letters are dealt, its letter. Unless the wines are open
 * nobody else is told that before the reveal, the host included; what everyone
 * reads in a semi-blind tasting is the list of the wines, with no name by any.
 *
 * Pure: read by the view (services/tastingView), by the services that change
 * a flight (tastingOps, tastingBringOps), and by the ones that take a person
 * out of a tasting (tastingPeopleOps, tastingErasure, tastingRetentionJob).
 */
const { LIMITS } = require('../config/tastings');

/** Did this taster bring this wine? Never true where nobody brings any. */
const isBringerOf = (tasting, wine, me) => Boolean(tasting.bring && wine.broughtBy && String(wine.broughtBy) === String(me._id));

/**
 * Is this wine the host's own to know and to answer for? Every wine is, except
 * where each taster brings a bottle: there only the ones the host brought are.
 */
const isHostsOwn = (tasting, wine, host) => !tasting.bring || isBringerOf(tasting, wine, host);

/**
 * The bottles of the flight this person may know of, for "that bottle is
 * already in the flight". Where nobody knows what the others brought,
 * somebody else's hidden bottle is not among them: the refusal would say that
 * it is there to anyone who can see its cellar.
 */
const knownBottles = (tasting, me) => tasting.wines
  .filter((wine) => wine.bottle && (tasting.keyHolder !== 'bringers' || wine.revealedAt || isBringerOf(tasting, wine, me)))
  .map((wine) => wine.bottle);

/**
 * The Mongo clause for "none of these bottles is in the flight", as far as
 * this person may know of it: what knownBottles reads, asked by the write that
 * adds them.
 */
const withoutBottles = (tasting, me, bottles) => ({
  wines: {
    $not: {
      $elemMatch: {
        bottle: { $in: bottles },
        ...(tasting.keyHolder === 'bringers' ? { $or: [{ broughtBy: me._id }, { revealedAt: { $ne: null } }] } : {}),
      },
    },
  },
});

/**
 * Does this wine count against the number one taster may bring? The ones they
 * brought do, and so does what they poured from a seat they have left since: a
 * member's by the account that put it in. Nobody can tell a guest who comes
 * back from a new one, so a wine a guest who left has poured (`byGuest`) counts
 * for whoever is a guest now. One that lost its name because an account was
 * erased was no guest's, and counts for nobody.
 */
const countsFor = (wine, me) => String(wine.broughtBy) === String(me._id)
  || (me.user ? String(wine.addedBy) === String(me.user) : Boolean(wine.byGuest) && !wine.broughtBy);
/** The Mongo clause for "`n` more wines fit in this taster's share", counted by the write as countsFor counts. */
const roomForTheirs = (me, n) => {
  const theirs = me.user
    ? { $eq: ['$$wine.addedBy', me.user] }
    : { $and: [{ $eq: ['$$wine.byGuest', true] }, { $eq: [{ $ifNull: ['$$wine.broughtBy', null] }, null] }] };
  return {
    $expr: {
      $lte: [
        { $size: { $filter: { input: '$wines', as: 'wine', cond: { $or: [{ $eq: ['$$wine.broughtBy', me._id] }, theirs] } } } },
        LIMITS.winesPerTaster - n,
      ],
    },
  };
};

// How much a mode tells the table of the wines before a reveal: which wine is
// in which glass, which wines there are, or nothing.
const TELLS = Object.freeze({ open: 2, semi_blind: 1, blind: 0, double_blind: 0 });
/** Does the one mode tell the table more of the wines than the other? */
const tellsMore = (mode, than) => TELLS[mode] > TELLS[than];

/**
 * The bottles that keep the host from opening the tasting to `mode`, or, with
 * no mode, from making the flight their own again: somebody else's, brought
 * while the tasting told the table less of the wines than `mode` does. What a
 * bringer was told the table would read is what they agreed to, whatever the
 * host has tried since. Asked before the write and, by the filter, by it.
 * → { any, filter }
 */
function broughtUnderLess(tasting, me, mode = null) {
  const covers = mode ? Object.keys(TELLS).filter((told) => !tellsMore(mode, told)) : [];
  return {
    any: tasting.wines.some((wine) => !isBringerOf(tasting, wine, me) && !covers.includes(wine.broughtIn)),
    filter: { $not: { $elemMatch: { broughtBy: { $ne: me._id }, broughtIn: { $nin: covers } } } },
  };
}

// Of a wine in an expression, '$$wine'. Its price is one of the things the table guesses, has been told, and still counts by:
// a closed tasting has everybody's points frozen.
const EARNS_POINTS = {
  $and: [{ $ne: ['$status', 'closed'] }, { $gt: ['$$wine.revealedAt', null] }, { $in: ['price', { $ifNull: ['$guessFields.field', []] }] }],
};
// What is laid over it to take its price away.
const WITHOUT_PRICE = { answer: { $mergeObjects: ['$$wine.answer', { price: null, currency: null }] } };
/** The Mongo filter for a tasting that still keeps the price of a guest who has left (withoutTasters). */
const keepsPriceOfGuestWhoLeft = () => ({ wines: { $elemMatch: { byGuest: true, broughtBy: null, 'answer.price': { $ne: null } } } });
/** What the closing lays over a wine, '$$wine': one whose guest has left loses the price it kept until then (withoutTasters). */
const guestLeft = { $cond: [{ $and: ['$$wine.byGuest', { $eq: [{ $ifNull: ['$$wine.broughtBy', null] }, null] }] }, WITHOUT_PRICE, {}] };

/**
 * The update that takes people out of a tasting: their rows, what they
 * entered, and their hold on the wines they brought. In a started tasting a
 * wine stays, since it was poured, and is nobody's from then on; in one still
 * planned the bottle leaves with the person who was going to bring it.
 *
 * What a guest said their bottle cost goes with them, as it does with an erased
 * account: there is none by which they could have it taken away later, and nobody
 * earns a guess at it from then on. But where the price is guessed and the table
 * has read it, the others have been shown what their guesses earned: there it
 * stays, by nobody's name, until the closing has frozen those points and takes it
 * away (guestLeft, tastingOps.closeNow). For it a tasting that its host never
 * closes is closed by the daily pass, as it is for a guest who is still in it
 * (keepsPriceOfGuestWhoLeft, services/tastingRetentionJob). What the wine is
 * stays, for the others' results. A member's wine is known by their account until
 * the tasting closes (countsFor), and in a closed one it goes with them.
 *
 * `them` is a Mongo expression on a taster row, '$$row'. An aggregation
 * pipeline, because it reads the rows it rewrites: whichever stage the tasting
 * is in when the update lands decides what happens to the bottles.
 */
function withoutTasters(them) {
  const theirs = (field) => ({ $map: { input: { $filter: { input: '$tasters', as: 'row', cond: them } }, as: 'row', in: `$$row.${field}` } });
  const theirIds = theirs('_id');
  const theirWine = { $in: ['$$wine.broughtBy', theirIds] };
  const guestsPrice = { $cond: [{ $and: ['$$wine.byGuest', { $not: [EARNS_POINTS] }] }, WITHOUT_PRICE, {}] };
  const poured = { $cond: [theirWine, { $mergeObjects: ['$$wine', { broughtBy: null }, guestsPrice] }, '$$wine'] };
  // Theirs by their account, also the one they poured before they left once and came back.
  const byTheirAccount = { $and: [{ $eq: ['$status', 'closed'] }, { $gt: ['$$wine.addedBy', null] }, { $in: ['$$wine.addedBy', theirs('user')] }] };
  return [{
    $set: {
      version: { $add: ['$version', 1] },
      tasters: { $filter: { input: '$tasters', as: 'row', cond: { $not: [them] } } },
      entries: { $filter: { input: '$entries', as: 'entry', cond: { $not: [{ $in: ['$$entry.taster', theirIds] }] } } },
      wines: {
        $cond: [
          { $eq: ['$status', 'planned'] },
          { $filter: { input: '$wines', as: 'wine', cond: { $not: [theirWine] } } },
          { $map: { input: '$wines', as: 'wine', in: { $mergeObjects: [poured, { $cond: [byTheirAccount, { addedBy: null, bottle: null }, {}] }] } } },
        ],
      },
    },
  }];
}

module.exports = { isBringerOf, isHostsOwn, knownBottles, withoutBottles, countsFor, roomForTheirs, tellsMore, broughtUnderLess, keepsPriceOfGuestWhoLeft, guestLeft, withoutTasters };
