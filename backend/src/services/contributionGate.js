/**
 * The ONE contributor gate for community suggestions: discussion-ban
 * check + the per-tier daily budget, counted across ALL suggestion
 * collections — wine corrections, registry key proposals and registry value
 * suggestions share a single pool, so "your daily limit" means one number
 * everywhere (the MCP tool descriptions promise exactly this).
 *
 * One gate, not a copy per suggestion kind: copies drift, and the shared
 * budget the tools promise holds only when every kind counts through here.
 *
 * A curator account (somm or admin) has no daily budget: the budget protects
 * the people who read the review queues, and a curator is one of them.
 */
const User = require('../models/User');
const { isCurator } = require('../utils/curationRoles');

// Daily suggestion budget per contribution tier (User.contribution.tier).
// Sized so a member filing facts about their own cellar never meets it: a
// budget that bites sends those facts into the member's personal fields, where
// nobody else gains from them. It remains a ceiling for a looping client or a
// stolen token. The tier follows the Cellar Cred score, which a member's
// accepted suggestions raise (services/suggestionCred) — the promise the
// refusal below makes.
const TIER_DAILY = {
  newcomer: 60,
  contributor: 100,
  enthusiast: 200,
  connoisseur: 400,
  ambassador: 600,
};

const fail = (code, message) => ({ ok: false, code, message });

/**
 * Load the user and apply ban + budget. Returns { ok: true, user } or the
 * transport-neutral failure the ops services already speak.
 *
 * `budget: false` applies the ban only. Used when the write AMENDS a row the
 * user already has in a queue (e.g. adding a field to one's own pending wine
 * correction) — nothing new enters the queue, so it
 * must not be refused as "one more suggestion today".
 *
 * The roles are read from the account, not from the caller's token, so every
 * route and MCP tool that files a suggestion gets the same answer.
 */
async function checkContributionGate(userId, { budget = true } = {}) {
  const user = await User.findById(userId).select('contribution.tier discussionBan username roles');
  if (!user) return fail('not_found', 'User not found');
  if (user.isDiscussionBanned && user.isDiscussionBanned()) {
    return fail('banned', 'You are banned from posting content visible to other users');
  }
  if (!budget || isCurator(user.roles)) return { ok: true, user };

  const daily = TIER_DAILY[user.contribution?.tier] || TIER_DAILY.newcomer;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

  // Lazy-require to keep this module cycle-free (both ops services require it).
  const WineCorrectionProposal = require('../models/WineCorrectionProposal');
  const RegistryDataKey = require('../models/RegistryDataKey');
  const RegistryDataValue = require('../models/RegistryDataValue');
  const [corrections, keys, values] = await Promise.all([
    WineCorrectionProposal.countDocuments({ proposer: userId, createdAt: { $gt: since } }),
    RegistryDataKey.countDocuments({ proposedBy: userId, createdAt: { $gt: since } }),
    RegistryDataValue.countDocuments({ suggestedBy: userId, createdAt: { $gt: since } }),
  ]);
  if (corrections + keys + values >= daily) {
    return fail('limit', `You have reached today's suggestion limit (${daily}). Suggestions are reviewed by a human — the limit rises as your accepted contributions grow.`);
  }

  return { ok: true, user };
}

module.exports = { TIER_DAILY, checkContributionGate };
