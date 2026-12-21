const PendingShare = require('../models/PendingShare');
const Cellar = require('../models/Cellar');
const { createNotification } = require('./notifications');
const { tFor } = require('../utils/serverI18n');
// Nothing here is audited (logAudit would bump it), so the data version moves
// by hand: the owner's cached token list carries the members.
const { bumpDataVersion } = require('./dataVersion');

/**
 * Resolve any pending cellar shares for a newly registered / verified / SSO user.
 * Adds the user as a member to each cellar and creates notifications.
 *
 * Extracted from routes/auth.js so the password-signup and SSO-signup paths
 * share one implementation — a user invited to a cellar by email gets the share
 * whether they finish onboarding with a password or with "Sign in with Google".
 */
async function resolvePendingShares(user) {
  try {
    const pending = await PendingShare.find({ email: user.email }).populate('invitedBy', 'username').populate('cellar', 'name');
    if (!pending.length) return;
    const t = tFor(user.preferences?.language);

    for (const invite of pending) {
      // Skip if cellar was deleted or user is already a member
      if (!invite.cellar) continue;
      const cellar = await Cellar.findById(invite.cellar._id);
      if (!cellar || cellar.deletedAt) continue;

      const alreadyMember = cellar.members.some(m => m.user.toString() === user._id.toString());
      if (alreadyMember) continue;

      cellar.members.push({ user: user._id, role: invite.role });
      await cellar.save();
      bumpDataVersion(cellar.user);

      createNotification(
        user._id,
        'cellar_shared',
        t('notifications.sharing.cellarShared.title'),
        t('notifications.sharing.cellarShared.message', {
          who: invite.invitedBy?.username ?? t('notifications.sharing.someone'),
          cellar: invite.cellar.name,
          role: t(`notifications.sharing.roles.${invite.role}`),
        }),
        '/cellars'
      );
    }

    await PendingShare.deleteMany({ email: user.email });
  } catch (err) {
    console.error('Failed to resolve pending shares:', err.message);
  }
}

module.exports = { resolvePendingShares };
