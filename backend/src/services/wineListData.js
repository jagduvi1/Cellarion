const mongoose = require('mongoose');
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const { DRAFT_EXCLUDED } = require('./wineVisibility');
const { getOrCreateDailySnapshot, convertCurrency } = require('../utils/exchangeRates');
const { normalizeCurrency } = require('../config/currencies');
const { noNotesYet, countNote, noteToShow } = require('../utils/wineListNote');
const { cellarMemberIds } = require('./personalData');
const { editableCellars } = require('../utils/cellarAccess');

const WINE_SELECT = 'name producer type nonWine appellation country region grapes classification';
const WINE_POPULATE = [
  { path: 'country', select: 'name translations' },
  { path: 'region', select: 'name translations' },
  { path: 'grapes', select: 'name' },
];

/** Canonical key for a wine-list entry: wine + vintage + bottle size. */
function entryKey(entry) {
  return `${entry.wine}|${entry.vintage || 'NV'}|${entry.bottleSize || '750ml'}`;
}

/** Iterate all entries of a wine list regardless of structure mode. */
function allEntries(wineList) {
  if (wineList.structureMode === 'custom') {
    return (wineList.sections || []).flatMap(s => s.entries || []);
  }
  return wineList.autoGroupEntries || [];
}

/**
 * Average purchase price of one entry from its per-currency price totals
 * (Map<currency, { sum, n }>, priced bottles only) — see loadStockMap.
 */
function averagePrice(prices, currency, rates) {
  if (prices.size === 0) return null;
  if (prices.size === 1) {
    const [[from, { sum, n }]] = prices;
    if (!currency || from === normalizeCurrency(currency)) return sum / n;
  }
  if (!currency) return null;
  let total = 0;
  let count = 0;
  for (const [from, { sum, n }] of prices) {
    // convertCurrency reads 0 as nothing to convert; 0 is 0 in any currency.
    const converted = sum === 0 ? 0 : convertCurrency(sum, from, currency, rates);
    if (converted == null) return null;
    total += converted;
    count += n;
  }
  return total / count;
}

/**
 * Aggregate the cellar's active bottles per wine + vintage + bottle size.
 * Returns Map<entryKey, { stock, avgPrice }>. Stock is scoped to the list's
 * cellar — entry wine IDs reference the shared registry, but counts and
 * purchase prices must never leak from other cellars.
 *
 * Each price is in its bottle's own currency. An entry whose priced bottles
 * are all in `currency` (the list's) gets their plain average. Any other entry
 * — one foreign currency or several — gets the count-weighted average
 * converted into `currency` with today's rates, or null when a rate is
 * missing: no price beats a SEK figure printed as euros, or EUR and SEK added
 * up as one number. Without a `currency` an entry in one currency keeps its
 * plain average and a mixed one has none.
 *
 * @param {any} cellarId
 * @param {{ currency?: string }} [options]
 */
async function loadStockMap(cellarId, { currency } = {}) {
  const groups = await Bottle.aggregate([
    {
      $match: {
        cellar: new mongoose.Types.ObjectId(String(cellarId)),
        status: 'active',
        wineDefinition: { $ne: null },
      },
    },
    {
      $group: {
        _id: {
          wine: '$wineDefinition',
          vintage: { $ifNull: ['$vintage', 'NV'] },
          bottleSize: { $ifNull: ['$bottleSize', '750ml'] },
          currency: { $ifNull: ['$currency', 'USD'] },
        },
        stock: { $sum: 1 },
        priced: { $sum: { $cond: [{ $isNumber: '$price' }, 1, 0] } },
        priceSum: { $sum: '$price' },
      },
    },
  ]);

  // Fold the per-currency groups into one row per entry. A bottle without a
  // price still carries the default currency, so only priced groups count
  // towards an entry's currencies.
  const rows = new Map();
  for (const g of groups) {
    const key = entryKey({ wine: g._id.wine, vintage: g._id.vintage, bottleSize: g._id.bottleSize });
    const row = rows.get(key) || { stock: 0, prices: new Map() };
    row.stock += g.stock;
    if (g.priced > 0) {
      const cur = normalizeCurrency(g._id.currency);
      const p = row.prices.get(cur) || { sum: 0, n: 0 };
      p.sum += g.priceSum;
      p.n += g.priced;
      row.prices.set(cur, p);
    }
    rows.set(key, row);
  }

  // Rates are needed as soon as one priced bottle is in another currency than
  // the list's.
  const target = currency && normalizeCurrency(currency);
  let rates = null;
  if (target && [...rows.values()].some(r => [...r.prices.keys()].some(c => c !== target))) {
    try {
      rates = (await getOrCreateDailySnapshot())?.rates || null;
    } catch (_) { /* entries needing a conversion get no average */ }
  }

  const map = new Map();
  for (const [key, row] of rows) {
    map.set(key, { stock: row.stock, avgPrice: averagePrice(row.prices, currency, rates) });
  }
  return map;
}

const NO_NOTES = new Map();

/**
 * The note each line shows (layout.showNotes): Map<entryKey, text>, only lines
 * that have one. Which note it is, and how much of it, is utils/wineListNote.
 *
 * A note counts because its bottle is ACTIVE and in this cellar, which the query
 * itself says. Who wrote it does not matter: a bottle has one note, and everyone
 * who can edit the cellar can write it.
 *
 * One query whatever the number of lines, on the {cellar, status} index, which
 * loadStockMap reads by too. The bottles arrive in batches and are counted here,
 * each text let go at once (countNote): grouped by their text, or held until the
 * end, the long notes of a big cellar are more than MongoDB or this process has
 * room for when a few guests open the menu together.
 *
 * @param {any} cellarId
 * @param {string[]} [wineIds]  only these wines; without it all of the cellar
 */
async function loadNotes(cellarId, wineIds) {
  if (wineIds && !wineIds.length) return NO_NOTES;
  const bottles = Bottle.find({
    cellar: cellarId,
    status: 'active',
    wineDefinition: wineIds ? { $in: wineIds } : { $ne: null },
    notes: { $type: 'string' },
  }).select('wineDefinition vintage bottleSize notes createdAt').lean().cursor({ batchSize: 200 });

  const lines = new Map(); // entryKey → the notes of that line
  for await (const b of bottles) {
    const key = entryKey({ wine: b.wineDefinition, vintage: b.vintage, bottleSize: b.bottleSize });
    if (!lines.has(key)) lines.set(key, noNotesYet());
    countNote(lines.get(key), { note: b.notes, at: b.createdAt, id: b._id });
  }
  return new Map([...lines].map(([key, line]) => [key, noteToShow(line)]).filter(([, note]) => note));
}

/**
 * Which of `wineIds` these people may have on a wine list: every published
 * registry wine, plus the pending-identity rows that are THEIR OWN: created by
 * one of them, or held by a bottle in one of `cellars` (a member's unread label
 * in a shared cellar is an ordinary wine on its menu). The public page prints
 * such a row the way the bottle page does (name, no producer).
 *
 * Nothing else: a published list is served by routes/wineListPublic.js with
 * NO auth at all, so a stranger's hidden row must stay hidden there too. That
 * is why this is a QUERY filter rather than a post-filter — `pendingIdentity`
 * and `createdBy` are deliberately absent from WINE_SELECT, and a post-filter
 * reading an absent field would pass every row (services/wineVisibility
 * explains the trap).
 *
 * @param {any[]} people   user ids
 * @param {Object} cellars  filter for the cellars whose bottles count
 * @param {any[]} wineIds
 */
async function wineFilterFor(people, cellars, wineIds) {
  const ids = [...new Set(wineIds.map(String))];
  // The hidden ones, private drafts among them: what may be had of them is decided
  // below. Nearly always there is none, and then no cellar and no bottle is asked.
  const hidden = ids.length ? await WineDefinition.find({ _id: { $in: ids }, pendingIdentity: true }).distinct('_id') : [];
  if (!hidden.length) return { _id: { $in: ids }, pendingIdentity: { $ne: true } };

  const cellarIds = await Cellar.find(cellars).distinct('_id');
  const held = cellarIds.length
    ? await Bottle.distinct('wineDefinition', { cellar: { $in: cellarIds }, wineDefinition: { $in: hidden } })
    : [];
  return {
    _id: { $in: ids },
    $or: [
      { pendingIdentity: { $ne: true } },
      // Rows of their own making, private drafts included.
      { pendingIdentity: true, createdBy: { $in: people } },
      // Held by a bottle in a cellar of theirs, but never somebody else's
      // private draft.
      { pendingIdentity: true, ...DRAFT_EXCLUDED, _id: { $in: held } },
    ],
  };
}

/**
 * What the picker shows a member (loadCellarWines): a cellar they may only view
 * counts, because they can look at its unread labels too.
 */
const listableWineFilter = (userId, wineIds) => wineFilterFor(
  [userId], { $or: [{ user: userId }, { 'members.user': userId }], deletedAt: null }, wineIds);

/**
 * What a list of `cellar` shows (loadWineMap), to its guests and in the app
 * alike, so that the preview is what guests get. The rows its current members
 * made: a private draft is on a list by its creator's hand only
 * (addableWineFilter), who thereby shows it. And the labels held in a cellar that
 * the owner or an editor can edit, as for what they add.
 */
const shownWineFilter = (cellar, wineIds) => {
  const editors = (cellar.members || []).filter((m) => m.role === 'editor').map((m) => m.user);
  const writers = cellarMemberIds({ user: cellar.user, members: editors.map((user) => ({ user })) });
  return wineFilterFor(cellarMemberIds(cellar), editableCellars({ $in: writers }), wineIds);
};

/**
 * What a person can ADD to a list: by a save, by add-bottles and by MCP
 * add_to_list alike. Only what is held in a cellar they can edit, because a list
 * can be published. So another member's private draft never goes on a list by
 * their hand (services/wineVisibility, decision 2: they can look at a draft,
 * never publish it).
 */
const addableWineFilter = (userId, wineIds) => wineFilterFor([userId], editableCellars(userId), wineIds);

/**
 * Those of `wineIds` this person may not put on a list: the hidden rows that are
 * not theirs (addableWineFilter). For PUT /api/wine-lists/:id, with the wines a
 * save adds. An id that is no wine at all is not among them: a list may outlive a
 * wine, and a save must not fail over it. One query on _id when there is no
 * hidden row, which is nearly always.
 *
 * @returns {Promise<string[]>}
 */
async function winesNotTheirs(userId, wineIds) {
  if (!wineIds.length) return [];
  // Private drafts are among them: a draft is a pending row.
  const hidden = await WineDefinition.find({ _id: { $in: wineIds }, pendingIdentity: true }).distinct('_id');
  if (!hidden.length) return [];
  const theirs = new Set((await WineDefinition.find(await addableWineFilter(userId, hidden)).distinct('_id')).map(String));
  return hidden.map(String).filter((id) => !theirs.has(id));
}

/**
 * Load everything needed to render a wine list: populated WineDefinitions for
 * every entry plus per-entry stock from the list's cellar.
 *
 * Returns Map<entryKey, { wine, stock, avgPrice, note }> — entries whose wine no
 * longer exists in the registry, or is a hidden row that belongs to nobody in
 * the cellar (shownWineFilter), are simply absent. `note` is there only on a
 * line that has one, and the notes are read only when the list shows them.
 *
 * @param {Object} wineList
 * @param {{ _id: any, user: any, members?: Array }} cellar  the list's cellar
 * @param {{ notes?: boolean }} [options]  true reads the notes of a list that
 *   does not show them too (the editor: its preview shows choices that are not
 *   saved yet), false never reads them
 */
async function loadWineMap(wineList, cellar, { notes = !!wineList.layout?.showNotes } = {}) {
  const wineIds = new Set();
  for (const entry of allEntries(wineList)) {
    if (entry.wine) wineIds.add(entry.wine.toString());
  }

  const [wines, stockMap, noteOf] = await Promise.all([
    shownWineFilter(cellar, [...wineIds]).then(filter =>
      WineDefinition.find(filter)
        .select(WINE_SELECT)
        .populate(WINE_POPULATE)
        .lean()
    ),
    loadStockMap(cellar._id, { currency: wineList.layout?.currency || 'USD' }),
    notes ? loadNotes(cellar._id, [...wineIds]) : NO_NOTES,
  ]);

  const wineById = new Map(wines.map(w => [w._id.toString(), w]));

  const map = new Map();
  for (const entry of allEntries(wineList)) {
    const key = entryKey(entry);
    if (map.has(key)) continue;
    const wine = entry.wine && wineById.get(entry.wine.toString());
    if (!wine) continue;
    const stock = stockMap.get(key) || { stock: 0, avgPrice: null };
    const note = noteOf.get(key);
    map.set(key, { wine, stock: stock.stock, avgPrice: stock.avgPrice, ...(note ? { note } : {}) });
  }
  return map;
}

/**
 * All distinct wines in a cellar (active bottles grouped by wine + vintage +
 * size) with stock, average purchase price and, where there is one, the note a
 * list would show — the editor's picker data. Another member's private draft is
 * not among them (listableWineFilter); the caller has checked
 * their access to the cellar.
 *
 * @param {{ currency?: string }} [options]  the currency of the list the wines
 *   are picked for: the average is the price a wine gets there (loadStockMap)
 */
async function loadCellarWines(cellarId, userId, { currency } = {}) {
  const [stockMap, noteOf] = await Promise.all([loadStockMap(cellarId, { currency }), loadNotes(cellarId)]);

  const wineIds = new Set();
  for (const key of stockMap.keys()) {
    wineIds.add(key.split('|')[0]);
  }
  const wines = await WineDefinition.find(await listableWineFilter(userId, [...wineIds]))
    .select(WINE_SELECT)
    .populate(WINE_POPULATE)
    .lean();
  const wineById = new Map(wines.map(w => [w._id.toString(), w]));

  const result = [];
  for (const [key, { stock, avgPrice }] of stockMap) {
    const [wineId, vintage, bottleSize] = key.split('|');
    const wine = wineById.get(wineId);
    if (!wine) continue;
    const note = noteOf.get(key);
    result.push({ wine, vintage, bottleSize, stock, avgPrice, ...(note ? { note } : {}) });
  }

  // Stable, scannable picker order: name, vintage, size
  result.sort((a, b) =>
    (a.wine.name || '').localeCompare(b.wine.name || '') ||
    (a.vintage || '').localeCompare(b.vintage || '') ||
    (a.bottleSize || '').localeCompare(b.bottleSize || '')
  );
  return result;
}

module.exports = {
  entryKey, allEntries, listableWineFilter, addableWineFilter, winesNotTheirs, loadStockMap, loadWineMap, loadCellarWines,
};
