/**
 * The cost of an evening and who shares it: what the figures are, who may be
 * told them, and what a change to them is. The host notes one total and ticks
 * who shares it and who has paid; everybody pays each other directly, and no
 * money moves through here. The write is services/tastingCostOps, what a
 * person is sent goes through services/tastingView.
 *
 * One rule stands behind who shares it: FROM THE MOMENT THE RESULTS ARE OUT,
 * ONLY THE HOST CHANGES THE SPLIT. Before it the split follows the people, and
 * nobody but the host reads a figure. After it a share may be on everybody's
 * phone: who comes to the tasting then is out until the host ticks them, and
 * whose row goes, by whatever way, leaves their share behind as a count that
 * names nobody (`cost.gone`, sharesStay), until the host takes those shares out.
 *
 * And one behind who is told: a total is the sum of the wines' prices and some
 * more, so with one wine still hidden it would say what that one cost. Nobody
 * but the host is sent a figure, or that there is one, before every wine is
 * revealed: in every mode, and whether or not the host shows the prices.
 *
 * Pure: reads a tasting in hand and says what to write.
 */
const { LIMITS, asksForPrice, showsPrices } = require('../config/tastings');
const { isValidId } = require('../utils/validation');
const { REFUSE, invalid, rowById } = require('./tastingShared');

const STAGES_WITH_RESULTS = Object.freeze(['revealed', 'closed']);
const resultsOut = (tasting) => STAGES_WITH_RESULTS.includes(tasting.status);
/** Is no wine hidden any more? By the wines as well as the stage. */
const allRevealed = (tasting) => resultsOut(tasting) && !(tasting.wines || []).some((wine) => !wine.revealedAt);

/** Did they have their seat when the results came out? While those are not out, everybody seated has. */
function seatedBeforeResults(tasting, row) {
  const out = tasting.revealedAt || tasting.closedAt;
  return !out || !row.joinedAt || new Date(row.joinedAt) <= new Date(out);
}

/**
 * Does this taster row carry a share? Only somebody with a seat can: never who
 * is invited, declined or waits. What the host ticked counts; without a tick it
 * is in where they had their seat before the results were out.
 */
function inSplit(tasting, row) {
  if (row.state !== 'joined') return false;
  return (row.costParts ?? null) === null ? seatedBeforeResults(tasting, row) : row.costParts > 0;
}

/** Among how many the cost is split: the people who share it, and the shares left behind. */
const headsOf = (tasting) => (tasting.tasters || []).filter((row) => inSplit(tasting, row)).length + (tasting.cost?.gone || 0);

/**
 * What each of them pays: rounded up, so that whoever bought the wine is never
 * short, to a whole amount from 100 on and to two decimals below. Never more
 * than the whole of it. → a number, or null with nothing to share or nobody to share it
 */
function shareOf(total, heads) {
  if (!(total > 0) || !(heads > 0)) return null;
  const cents = Math.round(total * 100);
  const each = cents / heads;
  const up = each >= 10000 ? Math.ceil(each / 100) * 100 : Math.ceil(each);
  return Math.min(cents, up) / 100;
}

/**
 * The cost as this taster row may read it, for services/tastingView. The host
 * reads it at every stage, with who shares it and who has paid. Anybody else
 * reads it once every wine is revealed and while they share it themselves: the
 * total, how many share it, the share of each and whether their own is ticked
 * as paid. For everybody else, and before that, it is null: not even that there
 * is one.
 * → { total, heads, share, mine: { inSplit, paid } }, for the host also
 *   { gone, people: [{ id, inSplit, paid }] }; or null
 */
function costFor(tasting, me) {
  const isHost = me.role === 'host';
  const total = tasting.cost?.total ?? null;
  const mine = inSplit(tasting, me);
  if (!isHost && (total === null || !mine || !allRevealed(tasting))) return null;
  const heads = headsOf(tasting);
  return {
    total,
    heads,
    share: shareOf(total, heads),
    mine: { inSplit: mine, paid: total !== null && mine && Boolean(me.costPaid) },
    ...(isHost ? {
      gone: tasting.cost?.gone || 0,
      people: tasting.tasters.filter((row) => row.state === 'joined').map((row) => {
        const shares = inSplit(tasting, row);
        return { id: row._id, inSplit: shares, paid: shares && Boolean(row.costPaid) };
      }),
    } : {}),
  };
}

/**
 * The step that keeps the shares of the people who go, ahead of the one that
 * takes their rows out (tastingBringers.withoutTasters) in the same pipeline
 * update: where the results are out, `cost.gone` grows by as many of them as
 * share the cost as the tasting is when the update lands. For every way out: they
 * leave, the host takes them out, their account is erased, or they are a guest
 * and the 30 days are over. Somebody who asks the host to be taken out may have
 * paid, and what the others owe is not to grow for it. `them` is a Mongo
 * expression on '$$row', as there.
 *
 * It asks what inSplit asks, and a test holds the two to the same answer. A
 * host's row goes only once their account is erased and the tasting is somebody
 * else's (services/tastingErasure): the note they kept is gone by then, and
 * their share of it with it.
 */
function sharesStay(them) {
  const out = { $ifNull: ['$revealedAt', '$closedAt', null] };
  const parts = { $ifNull: ['$$row.costParts', null] };
  const joinedAt = { $ifNull: ['$$row.joinedAt', null] };
  const shares = {
    $and: [
      them,
      { $eq: ['$$row.state', 'joined'] },
      { $ne: ['$$row.role', 'host'] },
      { $cond: [
        { $eq: [parts, null] },
        { $or: [{ $eq: [out, null] }, { $eq: [joinedAt, null] }, { $lte: [joinedAt, out] }] },
        { $gt: [parts, 0] },
      ] },
    ],
  };
  const staying = { $cond: [{ $in: ['$status', [...STAGES_WITH_RESULTS]] }, { $size: { $filter: { input: '$tasters', as: 'row', cond: shares } } }, 0] };
  return [{ $set: { 'cost.gone': { $add: [{ $ifNull: ['$cost.gone', 0] }, staying] } } }];
}

/** The note starts anew for whoever a tasting is handed to: what it cost, and who had paid, was the former host's (services/tastingErasure). */
const COST_FORGOTTEN = Object.freeze({ 'cost.total': null, 'cost.gone': 0, 'tasters.$[].costParts': null, 'tasters.$[].costPaid': false });

// ── A change ────────────────────────────────────────────────────────────────

/**
 * Why the cost cannot bring this tasting another currency, or null. The total
 * is in the tasting's own, and what is judged or compared in that one stays as
 * it was: the guesses at a price once the tasting has started, and the prices
 * the results show once it is closed. The first currency it gets changes neither.
 */
function currencyRefusal(tasting) {
  if (!tasting.currency) return null;
  if (tasting.status !== 'planned' && asksForPrice(tasting.guessFields)) return REFUSE.notPlanned();
  return tasting.status === 'closed' && showsPrices(tasting) ? REFUSE.closed() : null;
}

const CURRENCY = /^[A-Za-z]{3}$/;

/** → { total } (null for none), or { error } */
function readTotal(raw) {
  if (raw === null || raw === 0) return { total: null };
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > LIMITS.cost) {
    return invalid(`total must be a number up to ${LIMITS.cost}, or null for no cost`);
  }
  return { total: Math.round(raw * 100) / 100 || null };
}

/** The people a request names, each with a tick to set. → { ticks: [{ id, inSplit?, paid? }] } | { error } */
function readTicks(raw) {
  const isTick = (value) => value === undefined || typeof value === 'boolean';
  const wellFormed = (one) => one && isValidId(one.id) && isTick(one.inSplit) && isTick(one.paid) && !(one.inSplit === undefined && one.paid === undefined);
  if (!Array.isArray(raw) || raw.length > LIMITS.tasters || !raw.every(wellFormed)) {
    return invalid('people must be a list of { id, inSplit?, paid? }, each with one of the two as true or false');
  }
  if (new Set(raw.map((one) => one.id.toLowerCase())).size < raw.length) return invalid('people must name each person once');
  return { ticks: raw };
}

/**
 * What the person had before them when they sent the change, as far as the
 * request says: how many shares left behind, and everything that stood in the
 * fields of the total and the currency while they typed in them.
 * → { gone?, totals?, currencies? } | { error }
 */
function readShown(raw) {
  if (raw === undefined || raw === null) return {};
  const { gone, totals, currencies } = raw;
  const isListOf = (list, fits) => list === undefined || (Array.isArray(list) && list.every((one) => one === null || fits(one)));
  if (typeof raw !== 'object' || !(gone === undefined || Number.isInteger(gone))
    || !isListOf(totals, (one) => !readTotal(one).error) || !isListOf(currencies, (one) => typeof one === 'string' && CURRENCY.test(one))) {
    return invalid('shown must hold what the person was shown: gone, how many shares of people no longer in the tasting; totals and currencies, lists of what stood in those fields, null for none');
  }
  return { gone, totals: totals?.map((one) => readTotal(one).total), currencies: currencies?.map((one) => one && one.toUpperCase()) };
}

/**
 * May this replace what is stored? Where the person knew of that value, or it
 * is the one they send. A request that does not say what stood there is not asked.
 */
const knewOf = (stored, stood, sent) => !stood || stood.includes(stored) || stored === sent;

const FIELDS = ['total', 'currency', 'people', 'gone'];
// What the activity log says of each change: its kind and how many, never whose and never how much.
const COUNTED = ['split', 'paid'];

/**
 * What a change to the cost writes, worked out from the tasting as it was read.
 * `input` is { total?, currency?, people?: [{ id, inSplit?, paid? }], gone?: 0 };
 * only what is sent changes, and nothing is cleared along with it: somebody
 * taken out, or a total cleared, keeps the tick that says they had paid.
 * `shown` is what the person had before them, and what has become another since
 * is refused. { gone } is how many shares left behind they were shown: taken out
 * they do not come back, so not more of them than that. { totals, currencies }
 * is what stood in the two fields while they typed, the value they found and what
 * they had typed there before: an amount that was kept without a connection may
 * arrive days later, and must not replace one noted elsewhere meanwhile, nor
 * count as one in another currency than the one beside it.
 *
 * `asRead` is what has to be so still when the write lands, a list of whole
 * clauses: each value that changes is the one that was read, so two requests
 * for the same change make it once, and what it rests on holds.
 * → { changed, $set, arrayFilters, asRead, detail } | { error }. `changed` names
 *   what is another: 'total', 'currency', 'split', 'paid', 'gone'; empty where
 *   it was all so before. `detail` is for the activity log
 */
function planCost(tasting, input, { shown } = {}) {
  if (!input || typeof input !== 'object' || !FIELDS.some((field) => input[field] !== undefined)) return invalid('Nothing to change');
  const seen = readShown(shown);
  if (seen.error) return seen;
  const now = { total: tasting.cost?.total ?? null, currency: tasting.currency || null, gone: tasting.cost?.gone || 0 };
  const $set = {};
  const arrayFilters = [];
  const asRead = [];
  const changed = {};

  let { currency } = now;
  if (input.currency !== undefined) {
    if (typeof input.currency !== 'string' || !CURRENCY.test(input.currency)) return invalid('currency must be a three-letter code, such as EUR');
    currency = input.currency.toUpperCase();
    if (!knewOf(now.currency, seen.currencies, currency)) return REFUSE.changed();
    if (currency !== now.currency) {
      const refusal = currencyRefusal(tasting);
      if (refusal) return refusal;
      changed.currency = true;
      $set.currency = currency;
      asRead.push({ status: tasting.status, currency: now.currency });
      if (input.total === undefined) {
        // It makes the total that stands there one in this currency: that has to be the one they had before them.
        if (!knewOf(now.total, seen.totals)) return REFUSE.changed();
        asRead.push({ 'cost.total': now.total });
      }
      if (!now.currency) {
        // The first one is also that of the prices said before there was any (tastingOps.updateTasting). Not of the one
        // somebody else said for a bottle they brought, while prices are told to nobody: they read that price, and a
        // currency on it would tell them of the cost. It gets the currency once prices are told, there too.
        const { _id: host } = tasting.tasters.find((row) => row.role === 'host');
        $set['wines.$[priced].answer.currency'] = currency;
        arrayFilters.push({
          'priced.answer.price': { $ne: null }, 'priced.answer.currency': null,
          ...(tasting.bring && !showsPrices(tasting) ? { 'priced.broughtBy': { $in: [null, host] } } : {}),
        });
      }
    }
  }

  let { total } = now;
  if (input.total !== undefined) {
    const read = readTotal(input.total);
    if (read.error) return read;
    total = read.total;
    if (!knewOf(now.total, seen.totals, total)) return REFUSE.changed();
    // An amount sent without a currency is in the one beside it; no cost is none in any currency.
    if (total !== null && input.currency === undefined && !knewOf(now.currency, seen.currencies)) return REFUSE.changed();
    if (total !== null && !currency) return invalid('Say which currency the amount is in');
    if (total !== now.total) {
      changed.total = total === null ? 'cleared' : 'set';
      $set['cost.total'] = total;
      // In the currency that was read: where it is another by then, setCost takes no second try for it.
      asRead.push({ 'cost.total': now.total }, ...(changed.currency ? [] : [{ currency: now.currency }]));
    }
  }

  if (input.people !== undefined) {
    const read = readTicks(input.people);
    if (read.error) return read;
    for (const [i, tick] of read.ticks.entries()) {
      const row = rowById(tasting.tasters, tick.id);
      // They left, or never had a seat, while the host was tapping.
      if (!row || row.state !== 'joined') return REFUSE.changed();
      const shares = inSplit(tasting, row);
      // Paid is said of somebody who shares a cost there is. A screen that offers it to anybody else is behind.
      if (tick.paid === true && !((tick.inSplit ?? shares) && total !== null)) return REFUSE.changed();
      const moves = tick.inSplit !== undefined && tick.inSplit !== shares;
      const pays = tick.paid !== undefined && tick.paid !== Boolean(row.costPaid);
      if (!moves && !pays) continue;
      if (moves) {
        $set[`tasters.$[p${i}].costParts`] = tick.inSplit ? 1 : 0;
        changed.split = (changed.split || 0) + 1;
      }
      if (pays) {
        $set[`tasters.$[p${i}].costPaid`] = tick.paid;
        changed.paid = (changed.paid || 0) + 1;
        if (tick.paid && !changed.total) asRead.push({ 'cost.total': { $ne: null } });
      }
      arrayFilters.push({ [`p${i}._id`]: row._id });
      asRead.push({ tasters: { $elemMatch: { _id: row._id, state: 'joined', costParts: row.costParts ?? null, costPaid: row.costPaid ? true : { $ne: true } } } });
    }
  }

  if (input.gone !== undefined) {
    if (input.gone !== 0) return invalid('gone can only be 0: the shares of people who are no longer in the tasting are taken out together');
    if (shown && seen.gone === undefined) return invalid('shown must hold gone, how many shares of people no longer in the tasting the person was shown');
    if (shown && now.gone > seen.gone) return REFUSE.changed();
    if (now.gone) {
      changed.gone = 'cleared';
      $set['cost.gone'] = 0;
      asRead.push({ 'cost.gone': now.gone });
    }
  }

  return { changed: ['total', 'currency', ...COUNTED, 'gone'].filter((what) => changed[what]), $set, arrayFilters, asRead, detail: changed };
}

module.exports = { inSplit, headsOf, shareOf, costFor, sharesStay, COST_FORGOTTEN, planCost };
