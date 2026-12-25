/**
 * The wines that members told Cellarion about (models/WineTip), as the curators
 * meet them.
 *
 * Each member tells with a row of their own, the one an add of theirs would make
 * (services/apiWineTell). So while a wine waits, all that a member is answered, or
 * finds in a wine check or their export, comes from their own telling, and nothing
 * in it can show that somebody else told the same wine. Once it is public that is
 * no longer so: its id and its date can be older than the member's own telling.
 * They show that the wine was there before, not by whom or how it came.
 *
 * The rows are put together only here: the queue lists a wine once and says how
 * many people told it (toldInQueue), and a curator who publishes or merges it
 * answers all who told it in the same words (settleTips). Two that may be one wine
 * stay two entries: that costs a curator a minute, while a wrong join would delete
 * a wine that a member asked for.
 */
const crypto = require('crypto');
const Bottle = require('../models/Bottle');
const BottleImage = require('../models/BottleImage');
const Notification = require('../models/Notification');
const WineDefinition = require('../models/WineDefinition');
const WineTip = require('../models/WineTip');
const { isIdentitySentinel, normalizeString, resolveCountryName } = require('../utils/normalize');
const { logger } = require('./audit');
const { promotedScanDeadline } = require('./labelScanAccess');
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');
const { gcOrphanMintedWine } = require('./registryGc');
const { DRAFT_EXCLUDED } = require('./wineVisibility');

const FIELDS = 'canonicalKey name producer appellation classification country type colour scanImage scanImageBack';

/** The wines a curator still has to look at: neither a private draft nor a drink that is not wine is in their queue. */
const WAITING = { pendingIdentity: true, ...DRAFT_EXCLUDED, nonWine: { $ne: true } };
/** The same of a wine in hand. */
const isWaiting = (wine) => wine.pendingIdentity === true && wine.draft !== true && wine.nonWine !== true;

const text = (value) => (typeof value === 'string' ? value : '');

/** The letters that the keys of the registry leave out: all of another alphabet, and a few Latin ones such as ø. */
const lettersLeftOut = (value) => text(value).normalize('NFD').toLowerCase()
  .replace(/(?<=[a-z])\p{M}+/gu, '').replace(/[a-z0-9]|[^\p{L}\p{M}\p{N}]/gu, '');

/**
 * What can make it another wine and is not in its key: a Riserva, a rosé, and the
 * name itself where it is written in letters the key leaves out, for which two wines
 * of one producer ("Мукузани", "Хванчкара") have the same key.
 */
const besideTheKey = ({ name, producer, appellation, classification, type, colour }) => [
  text(type), text(colour), normalizeString(text(classification)),
  ...[producer, name, appellation, classification].map(lettersLeftOut),
].join('|');

/**
 * What two rows share when people mean the same wine: the key the registry matches
 * by, the country, since two wineries can have one name, and all that is beside the
 * key. Null without a producer, because a name alone does not say which wine it is.
 */
function describedAs(wine) {
  const { canonicalKey, producer, country } = wine;
  return !canonicalKey || isIdentitySentinel(producer) ? null : [canonicalKey, country?._id || country, besideTheKey(wine)].join('|');
}

/**
 * What a member said of a wine beside its key, as a hash. A member has one row for
 * each key, so a telling that finds their row in other words is of another wine
 * (services/apiWineTell). `wine`: a described wine as it was sent, or a row with its
 * country populated.
 */
const wordsOf = (wine) => crypto.createHash('sha256')
  .update(`${normalizeString(resolveCountryName(text(wine.country?.name || wine.country)))}|${besideTheKey(wine)}`).digest('hex');

/** The rows in the queue that describe one of these wines. */
async function waitingAs(wines) {
  const described = new Set(wines.map(describedAs).filter(Boolean));
  if (!described.size) return [];
  const rows = await WineDefinition.find({ canonicalKey: { $in: wines.map((wine) => wine.canonicalKey) }, ...WAITING }).select(FIELDS).lean();
  return rows.filter((row) => described.has(describedAs(row)));
}

/**
 * What the queue has to know of the wines that were told. Called by
 * services/pendingWineOps for the REST list, the MCP list and the count.
 *
 * @param {ObjectId[]} notHeld wines the queue leaves out because nobody holds them
 * @returns {Promise<{ toldBy: Map<string, number>, notHeld: ObjectId[], twins: ObjectId[] }>}
 *   `toldBy`: for each row of a told wine, how many people told it. `notHeld`:
 *   without those that somebody told, for they are asked for. `twins`: rows that
 *   stand for no more than a telling, of a wine another row speaks for.
 */
async function toldInQueue(notHeld) {
  const tips = Map.groupBy(await WineTip.find().select('user wineDefinition').lean(), (tip) => String(tip.wineDefinition));
  if (!tips.size) return { toldBy: new Map(), notHeld, twins: [] };
  const tipsOn = (row) => tips.get(String(row._id)) || [];

  const stillOut = notHeld.filter((id) => !tips.has(String(id)));
  const out = new Set(stillOut.map(String));
  const told = await WineDefinition.find({ _id: { $in: [...tips.keys()] }, ...WAITING }).select(FIELDS).lean();
  const others = (await waitingAs(told)).filter((row) => !tipsOn(row).length && !out.has(String(row._id)));
  const rows = [...told, ...others];
  const held = new Set((await Bottle.distinct('wineDefinition', { wineDefinition: { $in: rows.map((row) => row._id) } })).map(String));
  const hasPhoto = (row) => !!(row.scanImage || row.scanImageBack);
  const isHeld = (row) => held.has(String(row._id));

  const toldBy = new Map();
  const twins = [];
  for (const wine of Map.groupBy(rows, (row) => describedAs(row) || String(row._id)).values()) {
    const people = new Set(wine.flatMap(tipsOn).map((tip) => String(tip.user)));
    for (const row of wine) toldBy.set(String(row._id), people.size);
    // The first speaks for the wine: one with a photo of the label, then one that
    // somebody has a bottle of, then the oldest.
    const [, ...rest] = wine.sort((a, b) => hasPhoto(b) - hasPhoto(a) || isHeld(b) - isHeld(a) || (String(a._id) < String(b._id) ? -1 : 1));
    twins.push(...rest.filter((row) => tipsOn(row).length && !isHeld(row)).map((row) => row._id));
  }
  return { toldBy, notHeld: stillOut, twins };
}

/**
 * The registry has a wine now, so whoever told it hears so, once, and their tips are
 * gone. A row that was there for the telling alone goes with them; one with a bottle
 * or a wish stays in the queue. Does nothing for a wine that is not public.
 *
 * Only where a curator or an admin decides: when they publish a waiting wine
 * (services/pendingWineOps applyPendingFix) or merge one (services/wineMergeOps,
 * routes/admin/wines). A member who publishes a draft of their own settles nothing
 * for others. No caller waits for it: many may have told a wine, it never throws,
 * and the daily job goes on where a restart cut it off (settleLeftTips).
 *
 * @param {ObjectId|string} wineId
 * @param {{ toldAs?: object[], req?: object }} [opts] `toldAs`: whole rows this wine
 *   was before: as it stood when the curator corrected it, or the ones merged into it
 */
async function settleTips(wineId, { toldAs = [], req = null } = {}) {
  try {
    const wine = await WineDefinition.findOne({ _id: wineId, pendingIdentity: { $ne: true }, nonWine: { $ne: true } }).select(FIELDS).lean();
    if (!wine) return;
    // With the rows merged into it, for a telling that came while they were.
    const itself = [wine._id, ...toldAs.map((row) => row._id)];
    // A photo of a public wine has a deadline. One that came with a telling, or with
    // a merge, can have reached it past the places that set one.
    await BottleImage.updateMany(
      { wineDefinition: { $in: itself }, kind: 'label-scan', retainUntil: null },
      { $set: { wineDefinition: wine._id, retainUntil: promotedScanDeadline() } },
    );

    const twins = (await waitingAs([wine, ...toldAs])).map((row) => row._id);
    const tips = await WineTip.find({ wineDefinition: { $in: [...itself, ...twins] } }).lean();
    // First all of them go to the wine itself: there the daily job finds what is left,
    // and there a member can have one, however many of their rows it was told in.
    for (const { _id } of tips) {
      await WineTip.updateOne({ _id }, { $set: { wineDefinition: wine._id } })
        .catch((err) => { if (err?.code === 11000) return WineTip.deleteOne({ _id }); throw err; });
    }

    const news = { type: 'told_wine_known', link: `/wines/${wine._id}` };
    const label = [wine.producer, wine.name].filter(Boolean).join(' — ');
    const tOf = await tForUsers(tips.map((tip) => tip.user));
    for (const { _id, user } of await WineTip.find({ wineDefinition: wine._id }).lean()) {
      // Whoever takes the tip away brings the news, so two at once bring it once. A
      // member who told the wine by another name has heard it already.
      const { deletedCount } = await WineTip.deleteOne({ _id });
      if (!deletedCount || await Notification.exists({ user, ...news })) continue;
      const t = tOf(user);
      await createNotifications([{
        ...news, userId: user,
        title: t('notifications.cellar.toldWineKnown.title'), message: t('notifications.cellar.toldWineKnown.message', { wine: label }),
      }]);
    }

    const told = new Set(tips.map((tip) => String(tip.wineDefinition)));
    for (const id of twins.filter((twin) => told.has(String(twin)))) {
      await gcOrphanMintedWine(id, req, { action: 'wine.told_settled_delete', via: 'told', onlyIf: { uncheckedIdentity: true } });
    }
  } catch (err) {
    logger.warn({ err, wineId: String(wineId) }, 'The members who told a wine did not all hear that it is known');
  }
}

/**
 * The tips that settleTips left: of a wine that became public some other way, or
 * where a restart cut it off. A wine that is gone, or that turned out to be none, has
 * nothing to tell. Called daily by services/uncheckedWineSweepJob, which then takes
 * the rows that are left without a tip.
 */
async function settleLeftTips() {
  const told = await WineTip.distinct('wineDefinition');
  const wines = await WineDefinition.find({ _id: { $in: told }, nonWine: { $ne: true } }).select('pendingIdentity').lean();
  const there = new Set(wines.map((wine) => String(wine._id)));
  await WineTip.deleteMany({ wineDefinition: { $in: told.filter((id) => !there.has(String(id))) } });
  for (const wine of wines) if (wine.pendingIdentity !== true) await settleTips(wine._id);
}

module.exports = { WAITING, isWaiting, wordsOf, toldInQueue, settleTips, settleLeftTips };
