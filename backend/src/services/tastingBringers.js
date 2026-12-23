/**
 * Whose a wine is, in a tasting where each taster brings a bottle
 * (models/Tasting `bring`). There a wine belongs to the taster row that
 * brought it (`broughtBy`), a member's or a guest's: that person knows what it
 * is and, once the letters are dealt, its letter. Unless the wines are open
 * nobody else does before the reveal, the host included.
 *
 * Pure: read by the view (services/tastingView), by the services that change
 * a flight (tastingOps, tastingBringOps) or keep a guess (tastingEntryOps), and
 * by the ones that take a person out of a tasting (tastingPeopleOps,
 * tastingErasure, tastingRetentionJob).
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
 * back from a new one, so a wine that guests who left have poured (no name and
 * no account stands by it) counts for whoever is a guest now.
 */
const countsFor = (wine, me) => String(wine.broughtBy) === String(me._id)
  || (me.user ? String(wine.addedBy) === String(me.user) : !wine.broughtBy && !wine.addedBy);
/** The Mongo clause for "`n` more wines fit in this taster's share", counted by the write as countsFor counts. */
const roomForTheirs = (me, n) => {
  const nobody = (field) => ({ $eq: [{ $ifNull: [field, null] }, null] });
  const theirs = me.user ? { $eq: ['$$wine.addedBy', me.user] } : { $and: [nobody('$$wine.broughtBy'), nobody('$$wine.addedBy')] };
  return {
    $expr: {
      $lte: [
        { $size: { $filter: { input: '$wines', as: 'wine', cond: { $or: [{ $eq: ['$$wine.broughtBy', me._id] }, theirs] } } } },
        LIMITS.winesPerTaster - n,
      ],
    },
  };
};

/**
 * What this taster is asked to guess: the tasting's guess fields, but for the
 * host of a semi-blind tasting each taster brings a bottle to. The others pick
 * from a line-up the host is not shown, so "which wine" is not asked of them.
 * A host who took the tasting over guessed as a taster before: that counts.
 */
function guessFieldsFor(tasting, taster) {
  const fields = tasting.guessFields || [];
  if (tasting.keyHolder !== 'bringers' || taster.role !== 'host') return fields;
  const pickedOne = (tasting.entries || []).some((e) => String(e.taster) === String(taster._id) && e.guess && e.guess.wine);
  return pickedOne ? fields : fields.filter(({ field }) => field !== 'wine');
}

/**
 * The update that takes people out of a tasting: their rows, what they
 * entered, and their hold on the wines they brought. In a started tasting a
 * wine stays, since it was poured, and is nobody's from then on; in one still
 * planned the bottle leaves with the person who was going to bring it.
 *
 * `them` is a Mongo expression on a taster row, '$$row'. An aggregation
 * pipeline, because it reads the rows it rewrites: whichever stage the tasting
 * is in when the update lands decides what happens to the bottles.
 */
function withoutTasters(them) {
  const theirIds = { $map: { input: { $filter: { input: '$tasters', as: 'row', cond: them } }, as: 'row', in: '$$row._id' } };
  const theirWine = { $in: ['$$wine.broughtBy', theirIds] };
  return [{
    $set: {
      version: { $add: ['$version', 1] },
      tasters: { $filter: { input: '$tasters', as: 'row', cond: { $not: [them] } } },
      entries: { $filter: { input: '$entries', as: 'entry', cond: { $not: [{ $in: ['$$entry.taster', theirIds] }] } } },
      wines: {
        $cond: [
          { $eq: ['$status', 'planned'] },
          { $filter: { input: '$wines', as: 'wine', cond: { $not: [theirWine] } } },
          { $map: { input: '$wines', as: 'wine', in: { $cond: [theirWine, { $mergeObjects: ['$$wine', { broughtBy: null }] }, '$$wine'] } } },
        ],
      },
    },
  }];
}

module.exports = { isBringerOf, isHostsOwn, knownBottles, withoutBottles, countsFor, roomForTheirs, guessFieldsFor, withoutTasters };
