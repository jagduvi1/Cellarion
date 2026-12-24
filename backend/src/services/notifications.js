const Notification = require('../models/Notification');
const PushSubscription = require('../models/PushSubscription');
const User = require('../models/User');
const { runConcurrent } = require('../utils/concurrency');
const eventBus = require('./eventBus');
const { bumpNotificationsVersion } = require('./dataVersion');

// Max simultaneous web-push HTTPS calls per batch — a popular thread can have
// hundreds of watchers; an uncapped burst stampedes the event loop and the
// push service.
const PUSH_CONCURRENCY = 10;

// A push service refuses a payload over 4 KB, and a device shows a few lines
// at most. The push carries the opening of a long message (a curator's reason
// can run to 2000 characters); the bell keeps the whole text. Counted in code
// points so a character is never cut in half, and small enough that four-byte
// characters still fit.
const PUSH_MESSAGE_MAX = 500;
function pushText(message) {
  const chars = [...String(message ?? '')];
  return chars.length > PUSH_MESSAGE_MAX ? `${chars.slice(0, PUSH_MESSAGE_MAX - 1).join('').trimEnd()}…` : chars.join('');
}

let webpush;
const VAPID_CONFIGURED = !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
if (VAPID_CONFIGURED) {
  webpush = require('web-push');
  webpush.setVapidDetails(
    process.env.VAPID_EMAIL || 'mailto:admin@cellarion.app',
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}

// Map a notification category → which `preferences.notifications.<cat>.push`
// flag gates web-push delivery. These categories read per-category prefs;
// callers that pass no category fall back to a permissive "any push
// enabled" check.
const PUSH_PREF_PATH = {
  drinkWindow: 'drinkWindow',
  communityReply: 'communityReply',
  communityMention: 'communityMention',
  communityFollow: 'communityFollow'
};

/**
 * Creates an in-app notification for a user, and dispatches a web-push
 * notification if the user has opted in and has active subscriptions.
 * Errors are caught and logged so a notification failure never breaks
 * the calling operation.
 *
 * @param {string} userId
 * @param {string} type   — Notification.type enum
 * @param {string} title
 * @param {string} message
 * @param {string} [link]
 * @param {string} [category] — preference category that gates push delivery
 *   ('drinkWindow' | 'communityReply' | 'communityMention' | 'communityFollow').
 *   When omitted, falls back to "any push toggle enabled" — covers callers
 *   (recommendations, restock checker, etc.) whose notifications have no
 *   push preference of their own.
 */
async function createNotification(userId, type, title, message, link = null, category, actor = null) {
  return createNotifications([{ userId, type, title, message, link, category, actor }]);
}

// Categories that stay in the app (the bell): no push preference covers
// them, and the permissive fallback below must not reach for one. Early
// access notices (a feature entered beta, a thank-you) are not something a
// member opted into push for.
const IN_APP_ONLY = new Set(['earlyAccess']);

// Push-preference gate: category-specific when the caller named one,
// otherwise permissive ("any push toggle enabled") so callers that pass no
// category still reach members who turned push on.
function pushAllowedFor(prefs, category) {
  if (IN_APP_ONLY.has(category)) return false;
  if (!prefs) return false;
  const prefKey = category ? PUSH_PREF_PATH[category] : null;
  if (prefKey) return !!prefs[prefKey]?.push;
  return Object.values(PUSH_PREF_PATH).some(k => !!prefs[k]?.push);
}

async function sendToSubscription(sub, payload) {
  try {
    await webpush.sendNotification({ endpoint: sub.endpoint, keys: sub.keys }, payload);
  } catch (err) {
    // 410 Gone = subscription expired; clean it up
    if (err.statusCode === 410 || err.statusCode === 404) {
      await PushSubscription.deleteOne({ _id: sub._id });
    }
  }
}

/**
 * Batch variant for fan-out callers — one forum reply can notify hundreds of
 * watchers. One insertMany for the in-app rows, one prefs query and one
 * subscription query for ALL recipients, and push delivery capped at
 * PUSH_CONCURRENCY instead of an unbounded burst of per-recipient queries
 * and HTTPS calls inside the request handler.
 *
 * @param {Array<{userId, type, title, message, link?, category?}>} items
 * @param {{ onWritten?: () => void }} [options] called once the rows are in the
 *   bell, for a caller that must not wait until every phone is reached
 */
async function createNotifications(items, { onWritten } = {}) {
  if (!items || items.length === 0) return;

  let created = [];
  try {
    created = await Notification.insertMany(
      items.map(i => ({ user: i.userId, type: i.type, title: i.title, message: i.message, link: i.link || null, actor: i.actor || null })),
      { ordered: false }
    );
  } catch (err) {
    // ordered:false rejects AFTER inserting the valid rows — those users must
    // still get their SSE nudge (the bulk-write error carries the inserted docs).
    created = err?.insertedDocs || [];
    console.error('[notifications] Failed to create notifications:', err.message);
  }
  // SSE push nudge (docs/ha-push-events.md §1) — debounced per user in the
  // bus, no-op for users without an open stream. Payload is informational
  // only; clients refresh via REST on any event.
  for (const doc of created) {
    eventBus.emit(doc.user, 'notification', { id: doc._id.toString(), type: doc.type });
  }
  // The recipients' cached notification reads (routes/notifications answers
  // API-token polls from memory) are out of date from this instant.
  for (const userId of new Set(created.map((doc) => String(doc.user)))) bumpNotificationsVersion(userId);
  if (onWritten) onWritten();

  // Web push — fire and forget. The rows created are the answer either way,
  // so a caller can count what really reached the bell.
  if (!VAPID_CONFIGURED) return created;
  try {
    const userIds = [...new Set(items.map(i => String(i.userId)))];
    const users = await User.find({ _id: { $in: userIds } })
      .select('preferences.notifications')
      .lean();
    const prefsById = new Map(users.map(u => [String(u._id), u.preferences?.notifications]));

    const allowed = items.filter(i => pushAllowedFor(prefsById.get(String(i.userId)), i.category));
    if (allowed.length === 0) return created;

    const allowedIds = [...new Set(allowed.map(i => String(i.userId)))];
    const subs = await PushSubscription.find({ user: { $in: allowedIds } }).lean();
    if (subs.length === 0) return created;

    const subsByUser = new Map();
    for (const sub of subs) {
      const key = String(sub.user);
      if (!subsByUser.has(key)) subsByUser.set(key, []);
      subsByUser.get(key).push(sub);
    }

    const tasks = [];
    for (const item of allowed) {
      const userSubs = subsByUser.get(String(item.userId));
      if (!userSubs) continue;
      const payload = JSON.stringify({ title: item.title, message: pushText(item.message), link: item.link || null, tag: item.type });
      for (const sub of userSubs) {
        tasks.push(() => sendToSubscription(sub, payload));
      }
    }
    await runConcurrent(tasks, PUSH_CONCURRENCY);
  } catch (err) {
    console.error('[notifications] Push dispatch error:', err.message);
  }
  return created;
}

module.exports = { createNotification, createNotifications, pushAllowedFor };
