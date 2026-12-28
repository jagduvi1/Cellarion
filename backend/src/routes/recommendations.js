const express = require('express');
const { requireAuth, requireNonDemo } = require('../middleware/auth');
const Recommendation = require('../models/Recommendation');
const { findVisibleWine } = require('../services/wineVisibility');
const User = require('../models/User');
const Follow = require('../models/Follow');
const { logAudit } = require('../services/audit');
const { createNotification } = require('../services/notifications');
const { tFor } = require('../utils/serverI18n');
const { sendRecommendationEmail, EMAIL_VERIFICATION_ENABLED } = require('../services/mailgun');
const { parsePagination } = require('../utils/pagination');
const { isValidId, coerceStringQuery } = require('../utils/validation');
const { escapeRegex } = require('../utils/sanitize');

const router = express.Router();
router.use(requireAuth);

// Max external-email recommendations one user can send per rolling 24h.
const EMAIL_RECOMMENDATION_DAILY_CAP = 20;

// GET /api/recommendations — list recommendations received by the current user
router.get('/', async (req, res) => {
  try {
    const { limit, offset: skip } = parsePagination(req.query, { limit: 20, maxLimit: 50 });

    const query = { recipient: req.user.id };

    const [items, total] = await Promise.all([
      Recommendation.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('sender', 'username displayName')
        .populate('wine', 'name producer appellation country region image')
        .lean(),
      Recommendation.countDocuments(query)
    ]);

    res.json({ items, total, limit, skip });
  } catch (err) {
    console.error('Get recommendations error:', err);
    res.status(500).json({ error: 'Failed to load recommendations' });
  }
});

// GET /api/recommendations/sent — list recommendations sent by the current user
router.get('/sent', async (req, res) => {
  try {
    const { limit, offset: skip } = parsePagination(req.query, { limit: 20, maxLimit: 50 });

    const query = { sender: req.user.id };

    const [items, total] = await Promise.all([
      Recommendation.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate('recipient', 'username displayName')
        .populate('wine', 'name producer appellation country region image')
        .lean(),
      Recommendation.countDocuments(query)
    ]);

    res.json({ items, total, limit, skip });
  } catch (err) {
    console.error('Get sent recommendations error:', err);
    res.status(500).json({ error: 'Failed to load sent recommendations' });
  }
});

// POST /api/recommendations — send a recommendation
// requireNonDemo: this sends an email to a third-party recipient — an outbound-
// email abuse vector a throwaway demo account must not have.
router.post('/', requireNonDemo, async (req, res) => {
  try {
    const { wineId, recipientId, recipientEmail, note } = req.body;

    if (!wineId || !isValidId(wineId)) {
      return res.status(400).json({ error: 'Valid wine ID is required' });
    }

    // Must provide either a user ID or an email
    if (!recipientId && !recipientEmail) {
      return res.status(400).json({ error: 'Recipient user or email is required' });
    }

    if (recipientId && !isValidId(recipientId)) {
      return res.status(400).json({ error: 'Invalid recipient ID' });
    }

    if (recipientId && recipientId === req.user.id) {
      return res.status(400).json({ error: 'You cannot recommend a wine to yourself' });
    }

    // Validate note length
    const trimmedNote = (note || '').trim().slice(0, 500);

    // Validate wine exists AND is visible. This route EMAILS the wine's name to
    // an arbitrary third-party address, so a pending row reaching it would put
    // a hidden half-identified wine in a stranger's inbox — outside the app
    // entirely, where no later gate can take it back.
    const wine = await findVisibleWine(wineId, {
      userId: req.user.id,
      roles: req.user.roles,
      // A private draft is unshareable — not even its creator may send it on.
      noDrafts: true,
      select: 'name producer appellation country region image',
      lean: true,
    });
    if (!wine) return res.status(404).json({ error: 'Wine not found' });

    let recipientUser = null;

    if (recipientId) {
      recipientUser = await User.findById(recipientId).select('username displayName email preferences.language');
      if (!recipientUser) return res.status(404).json({ error: 'Recipient user not found' });
    } else if (recipientEmail) {
      if (typeof recipientEmail !== 'string') {
        return res.status(400).json({ error: 'Invalid email address' });
      }
      const emailTrimmed = recipientEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(emailTrimmed)) {
        return res.status(400).json({ error: 'Invalid email address' });
      }
      // Per-user daily cap on external-email recommendations — without it any
      // authed user is an open spam relay (arbitrary recipient + free-text
      // note), gated only by the shared per-IP write limiter.
      const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const sentToday = await Recommendation.countDocuments({
        sender: req.user.id,
        recipientEmail: { $ne: null },
        createdAt: { $gte: dayAgo },
      });
      if (sentToday >= EMAIL_RECOMMENDATION_DAILY_CAP) {
        return res.status(429).json({ error: 'Daily limit for emailed recommendations reached. Try again tomorrow.' });
      }
      recipientUser = await User.findOne({ email: emailTrimmed }).select('username displayName email preferences.language');
    }

    const rec = await Recommendation.create({
      sender: req.user.id,
      recipient: recipientUser?._id || null,
      recipientEmail: recipientUser ? null : recipientEmail.trim().toLowerCase(),
      wine: wineId,
      note: trimmedNote
    });

    // Populate for the response
    const populated = await Recommendation.findById(rec._id)
      .populate('sender', 'username displayName')
      .populate('recipient', 'username displayName')
      .populate('wine', 'name producer appellation country region image')
      .lean();

    // Don't turn the response into an email→account oracle: when the caller
    // sent to an email (rather than picking a known user by id), never reveal
    // whether that email matched a user. In-app delivery to a matched user
    // still happens below; the response just doesn't disclose the identity.
    if (!recipientId && recipientEmail) {
      populated.recipient = null;
      populated.recipientEmail = recipientEmail.trim().toLowerCase();
    }

    // Resolve the sender's name once for both delivery channels. req.user
    // only carries JWT claims (id/roles/plan) — the name must come from the DB.
    const senderUser = await User.findById(req.user.id).select('username displayName').lean();

    // Send in-app notification to recipient if they are a user
    if (recipientUser) {
      const t = tFor(recipientUser.preferences?.language);
      const who = senderUser?.displayName || senderUser?.username || t('notifications.sharing.someone');
      const wineName = wine.name || t('notifications.sharing.recommendation.someWine');
      createNotification(
        recipientUser._id,
        'wine_recommendation',
        t('notifications.sharing.recommendation.title'),
        trimmedNote
          ? t('notifications.sharing.recommendation.messageWithNote', { who, wine: wineName, note: trimmedNote })
          : t('notifications.sharing.recommendation.message', { who, wine: wineName }),
        `/recommendations`,
        undefined,
        req.user.id // actor — lets GDPR erasure remove this on the sender's deletion
      );
    }

    // Send email for external (non-user) recipients
    if (!recipientUser && recipientEmail && EMAIL_VERIFICATION_ENABLED) {
      const senderName = senderUser?.displayName || senderUser?.username || 'A Cellarion user';
      sendRecommendationEmail(
        recipientEmail.trim().toLowerCase(),
        senderName,
        wine,
        trimmedNote
      ).catch(err => console.error('[recommendations] Email send failed:', err.message));
    }

    // wineId/recipient go in the detail arg — AuditLog.resource is a strict
    // {type,id,cellarId} subdoc that silently dropped the extra keys. The
    // recipient EMAIL is deliberately not logged (external-party PII with a
    // 90-day audit retention; it already lives on the Recommendation doc).
    logAudit(req, 'recommendation.send',
      { type: 'recommendation', id: rec._id },
      { wineId, recipientId: recipientUser?._id || null, externalEmail: !recipientUser }
    );

    res.status(201).json({ recommendation: populated });
  } catch (err) {
    console.error('Create recommendation error:', err);
    res.status(500).json({ error: 'Failed to send recommendation' });
  }
});

// PUT /api/recommendations/:id/status — update recommendation status (mark as seen, added to wishlist)
router.put('/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidId(id)) return res.status(400).json({ error: 'Invalid recommendation ID' });

    const { status } = req.body;
    if (!['seen', 'added-to-wishlist'].includes(status)) {
      return res.status(400).json({ error: 'Status must be "seen" or "added-to-wishlist"' });
    }

    const rec = await Recommendation.findOneAndUpdate(
      { _id: id, recipient: req.user.id },
      { status },
      { returnDocument: 'after' }
    )
      .populate('sender', 'username displayName')
      .populate('wine', 'name producer appellation country region image')
      .lean();

    if (!rec) return res.status(404).json({ error: 'Recommendation not found' });

    res.json({ recommendation: rec });
  } catch (err) {
    console.error('Update recommendation status error:', err);
    res.status(500).json({ error: 'Failed to update recommendation' });
  }
});

// DELETE /api/recommendations/:id — delete a received recommendation
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!isValidId(id)) return res.status(400).json({ error: 'Invalid recommendation ID' });

    const rec = await Recommendation.findOneAndDelete({
      _id: id,
      recipient: req.user.id
    });

    if (!rec) return res.status(404).json({ error: 'Recommendation not found' });

    logAudit(req, 'recommendation.delete',
      { type: 'recommendation', id: rec._id },
      { wineId: rec.wine }
    );

    res.json({ success: true });
  } catch (err) {
    console.error('Delete recommendation error:', err);
    res.status(500).json({ error: 'Failed to delete recommendation' });
  }
});

// GET /api/recommendations/friends — search following list for friend picker
router.get('/friends', async (req, res) => {
  try {
    const q = coerceStringQuery(req.query.q).trim();
    const { limit } = parsePagination(req.query, { limit: 10, maxLimit: 20 });

    // Get users the current user follows
    const follows = await Follow.find({ follower: req.user.id }).select('following').lean();
    const followingIds = follows.map(f => f.following);

    if (followingIds.length === 0) return res.json({ users: [] });

    const filter = { _id: { $in: followingIds } };
    if (q) {
      const regex = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ username: regex }, { displayName: regex }];
    }

    const users = await User.find(filter)
      .select('username displayName')
      .limit(limit)
      .lean();

    res.json({ users });
  } catch (err) {
    console.error('Friends search error:', err);
    res.status(500).json({ error: 'Failed to search friends' });
  }
});

module.exports = router;
