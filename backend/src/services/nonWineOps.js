/**
 * The "Other" category: a drink that is not wine (cider, beer, spirits, a
 * soft drink) kept in a member's cellar.
 *
 * Cellarion's shared registry is for wine. A drink that is not wine keeps
 * working for the people who hold it — bottles, racks, notes, personal data —
 * but leaves the registry's search, its vectors and the sommelier's maturity
 * queue: the non-wine quarantine (WineDefinition.nonWine), which the app
 * shows as the category "Other" (the type is none). A member need not wait
 * for a curator to set the flag: they say so up front (add form, import, MCP:
 * category "other") or move a drink to Other from the bottle page, which is
 * what this module does.
 *
 * ONE quarantine procedure: a member's move is the same non_wine proposal the
 * sommelier files, decided by the same rule (services/proposalDirectApply:
 * direct while at most a few members hold the row) and applied by the same
 * code (services/wineProposalDecisionOps.approveProposal), so Admin → Proposals
 * shows every move under Decided with its Restore button, and a flag an
 * admin wants to re-seed or revisit has one place to look.
 */
const Bottle = require('../models/Bottle');
const Cellar = require('../models/Cellar');
const WineDefinition = require('../models/WineDefinition');
const WineCorrectionProposal = require('../models/WineCorrectionProposal');
const { logAudit } = require('./audit');
const { isValidId } = require('../utils/validation');
const { classifyProposal, countHoldingMembers } = require('./proposalDirectApply');
const { checkContributionGate } = require('./contributionGate');
const { createNotification } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');
const { bumpWineOwners } = require('./dataVersion');

// The curator reads this on the proposal when too many members hold the row
// for the flag to apply on one member's word.
const NOT_WINE_REASON = 'A bottle owner marked this record as a drink that is not wine (cider, beer, spirits or a soft drink), from their bottle page.';

/**
 * Does this member hold a bottle of the wine in a cellar they can EDIT — their
 * own, or one shared with them as an editor? A viewer of a shared cellar may
 * not change a bottle note; they do not get to move the owner's wine either.
 */
async function holdsBottleOf(userId, wineId) {
  const cellarIds = await Cellar.distinct('_id', {
    deletedAt: null,
    $or: [{ user: userId }, { members: { $elemMatch: { user: userId, role: 'editor' } } }],
  });
  if (!cellarIds.length) return false;
  return Boolean(await Bottle.exists({ wineDefinition: wineId, cellar: { $in: cellarIds } }));
}

/** The creator files their own private draft under Other: a draft edit. */
async function moveOwnDraftToOther(wine, { userId, req, via }) {
  if (String(wine.createdBy || '') !== String(userId)) return { ok: false, code: 'not_found', message: 'Wine not found' };
  if (wine.nonWine === true) return { ok: true, status: 'already', category: 'other', draft: true };
  // Required lazily: the draft service loads the taxonomy resolvers and the
  // publish path, which only this branch needs.
  const { updateDraft } = require('./wineDraftOps');
  const r = await updateDraft(wine, { category: 'other' }, userId);
  if (!r.ok) return { ok: false, code: r.code === 'conflict' ? 'conflict' : 'invalid', message: r.message };
  // The same audit row as any other draft edit (routes/wineDrafts PATCH).
  logAudit(req, 'wine.draft_edit', { type: 'wine', id: wine._id }, { diff: r.diff, via });
  return { ok: true, status: 'applied', category: 'other', draft: true };
}

/**
 * A member moves a drink that is not wine to the Other category.
 *
 * Files the non_wine proposal and, when the direct-apply rule allows it (at
 * most NON_WINE_DIRECT_MAX_OWNERS members hold bottles of the row), applies
 * it at once as the sommelier's own filings do. Otherwise the proposal waits
 * for a curator. Only a member who holds a bottle of it in a cellar they can
 * edit (or who created the row) may ask.
 *
 * A private draft is its creator's alone, outside the registry: the creator's
 * move is an ordinary draft edit (services/wineDraftOps, category "other"),
 * applied at once with no proposal and no budget, and the answer carries
 * `draft: true`. Anyone else is told the draft does not exist, as everywhere.
 *
 * @returns {Promise<{ok: true, status: 'applied'|'already'|'filed'|'pending', category: 'other'|'wine', holders?: number, draft?: true}
 *                 | {ok: false, code: 'invalid'|'not_found'|'forbidden'|'conflict', message: string}>}
 */
async function markNotWineByMember({ wineId, userId, req = null, via = 'member' }) {
  if (!isValidId(String(wineId))) return { ok: false, code: 'invalid', message: 'Invalid wine id' };
  const wine = await WineDefinition.findById(wineId);
  if (!wine) return { ok: false, code: 'not_found', message: 'Wine not found' };
  if (wine.draft === true) return moveOwnDraftToOther(wine, { userId, req, via });
  if (wine.nonWine === true) return { ok: true, status: 'already', category: 'other' };

  const holds = String(wine.createdBy || '') === String(userId) || await holdsBottleOf(userId, wine._id);
  if (!holds) {
    return { ok: false, code: 'forbidden', message: 'Only a member who holds a bottle of it in a cellar they can edit can move a drink to Other.' };
  }

  // The gate every member contribution to the shared registry pays: a banned
  // account may not move a row, and a move from the bottle page or MCP counts
  // against the day's suggestion budget — a drink added as Other up front
  // only says what the member bought, so it pays the ban check alone.
  const gate = await checkContributionGate(userId, { budget: via !== 'add' });
  if (!gate.ok) return gate;

  let proposal;
  try {
    proposal = await WineCorrectionProposal.create({
      proposer: userId,
      wineDefinition: wine._id,
      kind: 'non_wine',
      reason: NOT_WINE_REASON,
      currentSnapshot: {
        producer: wine.producer || null,
        name: wine.name || null,
        appellation: wine.appellation || null,
        classification: wine.classification || null,
        type: wine.type || null,
        colour: wine.colour || null,
      },
    });
  } catch (err) {
    // One pending proposal per (wine, kind): somebody — a member or the
    // sommelier — already asked, and a curator has not decided yet.
    if (err && err.code === 11000) return { ok: true, status: 'pending', category: 'wine' };
    throw err;
  }
  logAudit(req, 'wine.nonWineProposed', { type: 'wine', id: wine._id },
    { via, name: wine.name, producer: wine.producer || null });

  const verdict = await classifyProposal(wine, 'non_wine', null);
  if (!verdict.direct) {
    return { ok: true, status: 'filed', category: 'wine', holders: await countHoldingMembers(wine._id) };
  }

  // Required lazily: the decision service loads the search client and most
  // of the registry write path, which only an applying proposal needs (the
  // sommelier tool does the same). approveProposal reads req.user.id for
  // decidedBy; a request-less caller (MCP contexts, scripts) gets a stand-in.
  const { approveProposal } = require('./wineProposalDecisionOps');
  const asReq = req && req.user ? req : { user: { id: userId } };
  const outcome = await approveProposal(proposal._id, asReq);
  if (outcome.status !== 200) {
    // The proposal stays pending and a curator picks it up: a failed
    // self-apply must never read as a success.
    console.warn(`[nonWine] self-apply declined for proposal ${proposal._id}: ${outcome.status} ${outcome.body?.error || ''}`);
    return { ok: true, status: 'filed', category: 'wine' };
  }
  // The other holders see "Other" on their bottles from now on: tell them,
  // and let their cached lists and statistics refresh.
  await notifyOtherHolders(wine, userId);
  await bumpWineOwners([wine._id]);
  return { ok: true, status: 'applied', category: 'other' };
}

/** Every member with a bottle of the wine in a live cellar: owners and members. */
async function holdingMemberIds(wineId) {
  const cellarIds = await Bottle.distinct('cellar', { wineDefinition: wineId });
  if (!cellarIds.length) return [];
  const cellars = await Cellar.find({ _id: { $in: cellarIds }, deletedAt: null }).select('user members.user').lean();
  const people = new Set();
  for (const c of cellars) {
    if (c.user) people.add(String(c.user));
    for (const m of c.members || []) if (m.user) people.add(String(m.user));
  }
  return [...people];
}

/**
 * A row moved to Other on one member's word changes what up to two other
 * holders see on their own bottles — they are told, in the bell. Never
 * throws: the move itself is done, a missed notice must not read as failure.
 */
async function notifyOtherHolders(wine, actorId) {
  try {
    const others = (await holdingMemberIds(wine._id)).filter((id) => id !== String(actorId));
    const tOf = await tForUsers(others);
    for (const id of others) {
      const t = tOf(id);
      await createNotification(id, 'wine_moved_to_other', t('notifications.cellar.movedToOther.title'),
        wine.producer
          ? t('notifications.cellar.movedToOther.messageWithProducer', { wine: wine.name, producer: wine.producer })
          : t('notifications.cellar.movedToOther.message', { wine: wine.name }));
    }
  } catch (err) {
    console.warn('[nonWine] holder notification failed:', err.message);
  }
}

/**
 * An add with category "other" that resolved to a record the registry already
 * had as WINE: the member's choice is not dropped — they now hold a bottle of
 * it, so the move runs as from the bottle page (applied, or filed for a
 * curator). Null when nothing is to do.
 */
async function applyOtherCategoryAfterAdd({ wine, newWine, userId, req = null, via = 'add' }) {
  if (!wine || !newWine || newWine.category !== 'other' || wine.nonWine === true) return null;
  const r = await markNotWineByMember({ wineId: wine._id, userId, req, via });
  return r.ok ? { status: r.status, category: r.category, ...(r.holders !== undefined ? { holders: r.holders } : {}) } : null;
}

module.exports = { markNotWineByMember, applyOtherCategoryAfterAdd, holdsBottleOf };
