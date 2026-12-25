const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  // The user who triggered this notification (follower, replier, mentioner, …),
  // when there is one. The title/message denormalize their display name, so this
  // ref lets GDPR erasure remove notifications delivered to OTHERS that name a
  // departing user. Null for system notifications (drink-window, admin, etc.).
  actor: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    index: true,
    sparse: true
  },
  type: {
    type: String,
    enum: [
      'wine_request_resolved',
      'wine_request_rejected',
      'wine_report_resolved',
      'wine_report_dismissed',
      'image_approved',
      'image_rejected',
      'cellar_shared',
      'cellar_ownership_received',
      'support_ticket_response',
      'new_follower',
      'discussion_reply',
      'discussion_mention',
      'drink_window_peak',
      'drink_window_ending',
      'drink_window_past',
      'open_bottle_expiring',
      'reservation_due',
      // A bottle on order is past its expected month (services/drinkWindowNotifier
      // processArrivals): has it arrived?
      'order_arrival_due',
      'wine_recommendation',
      'journal_mention',
      'restock_alert',
      // A drink a member holds was moved to Other by another holder
      // (services/nonWineOps).
      'wine_moved_to_other',
      'price_tracked',
      'price_tracking_declined',
      'ai_budget_request',
      'ai_budget_approved',
      'ai_budget_denied',
      'climate_alert',
      'climate_recovered',
      'climate_offline',
      'registry_health',
      'owner_inquiry',
      'owner_inquiry_response',
      'owner_inquiry_resolved',
      // Registry-data contributions. Like every other submitter-facing queue
      // (wine requests, wine reports, images, price requests), these tell the
      // submitter what happened — otherwise a decided proposal's rejectReason
      // would reach them only through a GDPR export.
      'registry_key_decided',
      'registry_value_decided',
      // The third of that family: a user's suggested fix to a wine's identity,
      // type or grapes was applied or not (services/wineCorrectionNotify).
      'wine_correction_decided',
      // A member asked for a forum language section; same principle as the
      // two above — whoever asked gets told what was decided.
      'forum_language_decided',
      // Registry lockdown: the daily readers report found a reader past the
      // alert level — admins only.
      'registry_read_alert',
      // Private draft wines (services/wineDraftExpiryJob): an EMPTY draft is
      // about to be deleted; a draft holding bottles was auto-published as it
      // stood; or auto-publish found the wine already in the registry and
      // attached the bottles to it instead.
      'wine_draft_expiring',
      'wine_draft_published',
      'wine_draft_merged',
      // A wine the member told Cellarion about is in the registry now
      // (services/wineTips settleTips).
      'told_wine_known',
      // An add-on was stopped or works again: to its builder and to whoever has it
      // connected (services/addOnAdmin).
      'addon_stopped',
      'addon_started',
      // An add-on waits for its check: to every admin. And the answer: to its builder
      // (services/addOnCheck).
      'addon_check_asked',
      'addon_check_answered',
      // Early access (config/featureFlags, services/earlyAccess): a feature
      // went into beta (to every user who tries new features early), and a
      // beta feature went out to everyone (a thank-you to whoever sent
      // feedback on it). Once per feature each.
      'early_access_new',
      'early_access_released',
      // One of the member's API tokens still calls routes that stop answering
      // tokens at a sunset (services/apiDeprecationNotices): once on its first
      // such call, then reminders before the date while it still calls them.
      'api_deprecation',
      // Tastings (services/tastingNotify): a host invited the member to a
      // tasting, and the results of a tasting the member took part in are out;
      // the organiser of a tasting group invited them to it.
      'tasting_invitation',
      'tasting_results',
      // A seat came free for a member on the waiting list, and, to the host,
      // somebody with a seat left.
      'tasting_seat',
      'tasting_dropout',
      'tasting_group_invitation'
    ],
    required: true
  },
  title:   { type: String, required: true },
  message: { type: String, required: true },
  link:    { type: String, default: null },
  read:    { type: Boolean, default: false },
  // On the last invitation to a tasting by which its host rang this member: the
  // tastings of that host's the member has said no to, given their seat back in,
  // or was taken out of by the host since, and has not come to after all. While
  // there is one, that host's next invitations to them stay quiet for longer
  // (services/tastingNotify). Kept here, because the tasting that would tell it
  // may be deleted.
  cameToNothing: { type: [mongoose.Schema.Types.ObjectId], default: undefined },
  createdAt: { type: Date, default: Date.now }
});

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 }); // 90-day TTL

module.exports = mongoose.model('Notification', notificationSchema);
