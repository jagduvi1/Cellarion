// Self-service account tools: the settings, profile, support and
// wine-request surfaces the web app's Settings page exposes — so a user running
// their cellar entirely through an AI never has to open the site for the small
// stuff. All validation and writes delegate to services/accountOps, the same
// implementation the REST routes use (no drift between UI and MCP).
//
// The two update_* tools and the two create_* tools are `write`-scoped and ride
// the per-user mutation budget (readOnlyHint:false). Settings/profile changes
// are cosmetic and idempotent — deliberately ledger-less, like
// mark_notification_read: nothing about the CELLAR changes, and each response
// echoes the resulting state so the user (or the AI) can set it back. The two
// creates (support ticket, wine request) are one-way submissions to a human
// queue, so there is nothing to undo — the tools say so.
const { z } = require('zod');
const User = require('../../models/User');
const { registerTool } = require('../registry');
const { ok, fail, pageParams } = require('../toolUtil');
const { logAudit } = require('../../services/audit');
const featureFlags = require('../../config/featureFlags');
// The human-queue writes (ticket, reply, wine request) cannot be unsent, so a
// retry after an ambiguous transport failure must be safe: idempotency_key
// claims/replays through the ledger.
const { logAction, replay } = require('../actionLedger');
// The replayable body stored on the ledger row: what ok() serialises.
const envelopeOf = (summary, data) => ({ summary, data });
const IDEMPOTENCY_KEY = z.string().max(100).optional()
  .describe('Unique key: a retry with the same key returns the original result instead of filing again');
const RETRY_NOTE = (readBack) =>
  `Cannot be unsent. Pass an idempotency_key (any unique string) so a retry after a transport error replays the ` +
  `original result instead of filing twice; on a transport error WITHOUT a key, read back with ${readBack} before retrying.`;
const {
  updatePreferences, updateProfile, createSupportTicket, replyToTicket, closeTicket, createWineRequest,
  ALLOWED_CURRENCIES, LANGUAGE_TAG, LANGUAGE_TAG_MAX, ALLOWED_RATING_SCALES,
  ALLOWED_RACK_NAV, ALLOWED_CARD_IMAGE, ALLOWED_RESTOCK_SCOPE, ALLOWED_CELLAR_SORTS, ALLOWED_VISIBILITY, SUPPORT_CATEGORIES, ALLOWED_THEMES,
  TICKET_REPLY_CAP,
} = require('../../services/accountOps');

/** Compact, PII-safe view of the caller's preferences. */
function prefsView(user) {
  const p = user.preferences || {};
  const n = p.notifications || {};
  return {
    currency: p.currency || 'USD',
    language: p.language || 'en',
    theme: ALLOWED_THEMES.includes(p.theme) ? p.theme : null,
    rating_scale: p.ratingScale || '5',
    // How the user reads temperatures; every temperature this server answers
    // is in °C, so convert the sentence when this says F.
    temperature_unit: p.temperatureUnit === 'F' ? 'F' : 'C',
    rack_navigation: p.rackNavigation || 'auto',
    card_image: p.cardImage === 'label' ? 'label' : 'bottle',
    restock_scope: p.restockScope || 'all',
    // Whether a wine's tasting note and drink-window note open in the user's
    // language in the app; the tools here answer them in English either way.
    wine_texts: p.wineTexts === 'original' ? 'original' : 'translated',
    cellar_sort: ALLOWED_CELLAR_SORTS.includes(p.cellarSort) ? p.cellarSort : '-createdAt',
    default_cellar_id: p.defaultCellarId || null,
    cellar_order: (p.cellarOrder || []).map(String),
    notifications: {
      drink_window: { enabled: n.drinkWindow?.enabled ?? true, email: !!n.drinkWindow?.email, push: !!n.drinkWindow?.push },
      community_reply: { email: !!n.communityReply?.email, push: n.communityReply?.push ?? true },
      community_mention: { email: !!n.communityMention?.email, push: n.communityMention?.push ?? true },
      community_follow: { push: n.communityFollow?.push ?? true },
      support_reply: { email: n.supportReply?.email ?? true },
      owner_inquiry: { email: n.ownerInquiry?.email ?? true },
    },
  };
}

/** Compact view of the caller's own profile. */
function profileView(user) {
  return {
    username: user.username,
    display_name: user.displayName || null,
    bio: user.bio || null,
    profile_visibility: user.profileVisibility || 'public',
    followers: user.followersCount || 0,
    following: user.followingCount || 0,
    // Boolean only, never the tier or billing details. Lets a well-behaved AI
    // THANK an existing supporter instead of suggesting they become one (see
    // the supporter line in mcp/instructions.js). All tiers are functionally
    // identical (config/plans.js) — this flag gates a courtesy, not a feature.
    supporter: !!(user.plan && user.plan !== 'free'),
  };
}

const NOTIFICATION_SHAPE = z.object({
  drinkWindow: z.object({
    enabled: z.boolean().optional(),
    email: z.boolean().optional(),
    push: z.boolean().optional(),
  }).optional(),
  communityReply: z.object({ email: z.boolean().optional(), push: z.boolean().optional() }).optional(),
  communityMention: z.object({ email: z.boolean().optional(), push: z.boolean().optional() }).optional(),
  communityFollow: z.object({ push: z.boolean().optional() }).optional(),
  supportReply: z.object({ email: z.boolean().optional() }).optional(),
  ownerInquiry: z.object({ email: z.boolean().optional() }).optional(),
}).optional();

registerTool({
  name: 'get_preferences',
  title: 'Get account preferences',
  description:
    'The user\'s display and notification settings: preferred currency, interface language, rating scale ' +
    '(5 / 20 / 100), rack-navigation mode, what bottle cards show (whole bottle or label), restock-alert scope, the order a cellar\'s bottle list opens in, ' +
    'default cellar, and per-category email/push ' +
    'notification toggles. Call this EARLY so you format money in their currency and ratings on their scale, and ' +
    'before changing any setting so you know the current value.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {},
  handler: async (_args, ctx) => {
    const user = await User.findById(ctx.user.id).lean();
    if (!user) return fail('not_found', 'Account not found.');
    return ok('Account preferences', prefsView(user));
  },
});

registerTool({
  name: 'update_preferences',
  title: 'Update account preferences',
  description:
    `Changes one or more settings; send only the fields to change. currency (a 3-letter code from ${ALLOWED_CURRENCIES.slice(0, 6).join('/')}…), ` +
    `theme (light/dark/system — the display theme synced to the account, applied at sign-in; null means each device keeps its own), ` +
    `language (a language tag such as en/sv/fr — the interface falls back to English wherever that language ` +
    `is not translated yet), rating_scale (${ALLOWED_RATING_SCALES.join('/')}), rack_navigation ` +
    `(${ALLOWED_RACK_NAV.join('/')}), card_image (${ALLOWED_CARD_IMAGE.join('/')}: what bottle cards show — the whole ` +
    `bottle, or the label cut from the photo where one was found), restock_scope (${ALLOWED_RESTOCK_SCOPE.join('/')}), cellar_sort (the order a ` +
    `cellar's bottle list opens in: ${ALLOWED_CELLAR_SORTS.join('/')}; a leading "-" is descending), default_cellar_id (a cellar the ` +
    'user owns, or null to clear), cellar_order (every cellar id in the order to show them; the default cellar always ' +
    'comes first; [] = newest first), and notification email/push toggles. Confirm the change with the user first. ' +
    'Cosmetic and reversible — the response echoes the new settings, so set a value back to undo.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    currency: z.string().length(3).optional(),
    theme: z.enum(ALLOWED_THEMES).nullable().optional()
      .describe('Display theme synced to the account: light, dark, or system (follows the OS). null = per-device choice.'),
    language: z.string().max(LANGUAGE_TAG_MAX).regex(LANGUAGE_TAG).optional(),
    rating_scale: z.enum(['5', '20', '100']).optional(),
    temperature_unit: z.enum(['C', 'F']).optional()
      .describe('How temperatures are shown to the user (serving line, climate cards); stored values stay °C.'),
    rack_navigation: z.enum(['auto', 'room', 'rack']).optional(),
    card_image: z.enum(['bottle', 'label']).optional(),
    restock_scope: z.enum(['all', 'cellar']).optional(),
    wine_texts: z.enum(['translated', 'original']).optional()
      .describe('How the app opens a wine\'s texts where a translation exists: in the user\'s language, or in the original English.'),
    cellar_sort: z.enum(ALLOWED_CELLAR_SORTS).optional(),
    default_cellar_id: z.string().regex(/^[a-f0-9]{24}$/i).nullable().optional(),
    cellar_order: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(500).optional(),
    notifications: NOTIFICATION_SHAPE,
  },
  handler: async (args, ctx) => {
    // Map snake_case tool params to the camelCase body accountOps expects (the
    // shared REST contract). Only forward keys the caller actually sent.
    const body = {};
    if (args.currency !== undefined) body.currency = args.currency;
    if (args.theme !== undefined) body.theme = args.theme;
    if (args.language !== undefined) body.language = args.language;
    if (args.rating_scale !== undefined) body.ratingScale = args.rating_scale;
    if (args.temperature_unit !== undefined) body.temperatureUnit = args.temperature_unit;
    if (args.rack_navigation !== undefined) body.rackNavigation = args.rack_navigation;
    if (args.card_image !== undefined) body.cardImage = args.card_image;
    if (args.restock_scope !== undefined) body.restockScope = args.restock_scope;
    if (args.wine_texts !== undefined) body.wineTexts = args.wine_texts;
    if (args.cellar_sort !== undefined) body.cellarSort = args.cellar_sort;
    if (args.default_cellar_id !== undefined) body.defaultCellarId = args.default_cellar_id;
    if (args.cellar_order !== undefined) body.cellarOrder = args.cellar_order;
    if (args.notifications !== undefined) body.notifications = args.notifications;

    const { user, error } = await updatePreferences(ctx.user.id, body);
    if (error) return fail(error.status === 404 ? 'not_found' : 'invalid_input', error.message);
    return ok('Preferences updated', prefsView(user));
  },
});

registerTool({
  name: 'get_profile',
  title: 'Get your public profile',
  description:
    'The user\'s own community profile: username, display name, bio, visibility (public / private) and follower ' +
    'counts. Call before updating the profile, or when asked "what does my profile say?".',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {},
  handler: async (_args, ctx) => {
    const user = await User.findById(ctx.user.id).lean();
    if (!user) return fail('not_found', 'Account not found.');
    return ok('Your profile', profileView(user));
  },
});

registerTool({
  name: 'update_profile',
  title: 'Update your public profile',
  description:
    'Changes the community profile: display_name (max 50 chars), bio (max 500), and profile_visibility ' +
    `(${ALLOWED_VISIBILITY.join(' / ')}). Send only what changes; confirm with the user first. Reversible — the ` +
    'response echoes the new profile, so set a field back to undo. HTML is stripped from text.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    display_name: z.string().max(500).nullable().optional().describe('Public display name (max 50 chars after HTML strip)'),
    bio: z.string().max(2000).nullable().optional().describe('Short bio (max 500 chars after HTML strip)'),
    profile_visibility: z.enum(['public', 'private']).optional(),
  },
  handler: async (args, ctx) => {
    const body = {};
    if (args.display_name !== undefined) body.displayName = args.display_name;
    if (args.bio !== undefined) body.bio = args.bio;
    if (args.profile_visibility !== undefined) body.profileVisibility = args.profile_visibility;

    const { user, error } = await updateProfile(ctx.user.id, body);
    if (error) return fail(error.status === 404 ? 'not_found' : 'invalid_input', error.message);
    logAudit(ctx.req, 'user.profile.update', { type: 'user', id: user._id }, { via: 'mcp' });
    return ok('Profile updated', profileView(user));
  },
});

// The early-access features the user can send beta feedback on, named so the
// assistant can pick the key from what the user says ("the new vintage page"):
// each only while its flag is on, or the tool would tell of what is not out.
const BETA_FEATURE_TEXTS = Object.fromEntries(featureFlags.FEATURES.map((f) => [f.key, `Early-access feature for category beta: ${f.key} = ${f.title}.`]));

registerTool({
  name: 'create_support_ticket',
  title: 'Contact Cellarion support',
  description:
    'Files a support ticket to the Cellarion admins (a bug report, a question, a feature request). category is one ' +
    `of ${SUPPORT_CATEGORIES.join(' / ')}; subject ≤200 chars, message ≤5000. category beta is feedback on a feature the user tries in early access ` +
    '(Settings → Early access): pass its key as feature. Use only for issues WITH the app itself — ' +
    'not for cellar actions you can do with other tools. Confirm the wording with the user first; this reaches a ' +
    'human and cannot be unsent. Track replies with list_my_tickets (or in the web app under Settings → Support). ' +
    RETRY_NOTE('list_my_tickets'),
  featureText: BETA_FEATURE_TEXTS,
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    category: z.enum(SUPPORT_CATEGORIES),
    subject: z.string().min(1).max(200),
    message: z.string().min(1).max(5000),
    // Text, not the list of the keys: that would name what is not out. The service refuses an unknown one.
    feature: z.string().max(64).optional()
      .describe('Only with category beta: the key of the early-access feature the feedback is about'),
    idempotency_key: IDEMPOTENCY_KEY,
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'create_support_ticket');
    if (replayed) return replayed;

    const { ticket, error } = await createSupportTicket(ctx.user.id, {
      category: args.category, subject: args.subject, message: args.message,
      ...(args.feature ? { feature: args.feature } : {}),
    });
    if (error) return fail('invalid_input', error.message);
    logAudit(ctx.req, 'support.ticket.created', { type: 'SupportTicket', id: ticket._id }, {
      via: 'mcp', category: ticket.category,
      ...(ticket.feature ? { feature: ticket.feature } : {}),
    });
    const envelope = envelopeOf(`Support ticket submitted (${ticket.category})`, {
      ticket_id: ticket._id,
      category: ticket.category,
      status: ticket.status,
      note: 'A Cellarion admin will respond — check back with list_my_tickets (replies also arrive as a notification, by email unless the user turned support-reply emails off, and in the web app under Settings → Support).',
    });
    await logAction(ctx, {
      tool: 'create_support_ticket', action: 'support_ticket',
      detail: { ticketId: String(ticket._id), category: ticket.category },
      idempotencyKey: args.idempotency_key || null, result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});

registerTool({
  name: 'list_my_tickets',
  title: 'List your support tickets',
  description:
    'The user\'s own support tickets with the full conversation (admin responses + follow-ups), newest first — ' +
    'the read side of create_support_ticket. Call when the user asks whether support has replied, what the answer ' +
    'was, or what they have filed. Continue an open conversation with reply_to_ticket, or close_ticket once the ' +
    'user says it is resolved. Optional status filter: ' +
    'open / in_progress / closed.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    status: z.enum(['open', 'in_progress', 'closed']).optional(),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  },
  handler: async (args, ctx) => {
    // Lazy model require keeps the registry load path lean (file convention —
    // see the alerts resource).
    const SupportTicket = require('../../models/SupportTicket');
    const { limit, offset } = pageParams(args, 20, 50);
    const filter = { user: ctx.user.id, ...(args.status ? { status: args.status } : {}) };
    const [total, tickets] = await Promise.all([
      SupportTicket.countDocuments(filter),
      SupportTicket.find(filter)
        .sort({ createdAt: -1 }).skip(offset).limit(limit)
        // Same field set the GDPR export ships for tickets — nothing extra.
        .select('category subject message status adminResponse respondedAt replies createdAt')
        .lean(),
    ]);
    const data = tickets.map((t) => ({
      ticket_id: t._id,
      category: t.category,
      subject: t.subject,
      message: t.message,
      status: t.status,
      // Latest response for a quick answer; the full exchange in replies[].
      // Pre-thread tickets have an empty replies array and just this field.
      admin_response: t.adminResponse || null,
      responded_at: t.respondedAt || null,
      replies: (t.replies || []).map((r) => ({ author: r.author, message: r.message, created_at: r.createdAt })),
      // Mirror BOTH bounds reply_to_ticket enforces: not closed
      // AND under the reply cap (which counts admin replies too), so the model
      // isn't told it can reply and then refused.
      can_reply: t.status !== 'closed' && (t.replies || []).length < TICKET_REPLY_CAP,
      created_at: t.createdAt,
    }));
    const answered = data.filter((t) => t.admin_response).length;
    return ok(
      `${total} support ticket(s)${args.status ? ` (${args.status})` : ''}${answered ? `, ${answered} shown with a response` : ''}`,
      data,
      { page: { limit, offset, total } }
    );
  },
});

registerTool({
  name: 'reply_to_ticket',
  title: 'Reply on a support ticket',
  description:
    'Adds the user\'s follow-up to one of their support tickets — continuing the conversation after an admin ' +
    'response (get the ticket_id and the current thread from list_my_tickets). Reopens the ticket for the admins. ' +
    'Message ≤5000 chars. Confirm the wording with the user first; this reaches a human and cannot be unsent. ' +
    'Closed tickets refuse — file a new ticket with create_support_ticket instead. ' + RETRY_NOTE('list_my_tickets'),
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    ticket_id: z.string().regex(/^[a-f0-9]{24}$/i).describe('From list_my_tickets'),
    message: z.string().min(1).max(5000),
    idempotency_key: IDEMPOTENCY_KEY,
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'reply_to_ticket');
    if (replayed) return replayed;

    const { ticket, error } = await replyToTicket(ctx.user.id, args.ticket_id, args.message);
    if (error) {
      const code = error.status === 404 ? 'not_found' : error.status === 409 ? 'conflict' : 'invalid_input';
      return fail(code, error.message);
    }
    logAudit(ctx.req, 'support.ticket.replied', { type: 'SupportTicket', id: ticket._id }, {
      via: 'mcp', replies: ticket.replies.length,
    });
    const envelope = envelopeOf(`Reply added to "${ticket.subject}" — ticket reopened for the support team`, {
      ticket_id: ticket._id,
      status: ticket.status,
      replies: ticket.replies.length,
      note: 'The support team will see the follow-up; check back with list_my_tickets.',
    });
    await logAction(ctx, {
      tool: 'reply_to_ticket', action: 'support_reply',
      detail: { ticketId: String(ticket._id), replies: ticket.replies.length },
      idempotencyKey: args.idempotency_key || null, result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});

// Ledger-less like the settings tools: closing is idempotent (a second close
// changes nothing and says so), so a retry after a transport error is safe
// without an idempotency_key.
registerTool({
  name: 'close_ticket',
  title: 'Close a support ticket',
  description:
    'Marks one of the user\'s own support tickets as resolved and closes it, so it leaves the support team\'s queue ' +
    '— for when the answer arrived or the problem went away (get the ticket_id from list_my_tickets). Confirm with ' +
    'the user first, naming the ticket: a closed ticket takes no more replies, and further help means a new ticket ' +
    'with create_support_ticket. Closing an already closed ticket changes nothing.',
  scope: 'write',
  // Destructive for the user: nothing reopens a ticket from their side, so
  // clients should ask before running it (like consume_bottle).
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    ticket_id: z.string().regex(/^[a-f0-9]{24}$/i).describe('From list_my_tickets'),
  },
  handler: async (args, ctx) => {
    const { ticket, alreadyClosed, error } = await closeTicket(ctx.user.id, args.ticket_id);
    if (error) return fail(error.status === 404 ? 'not_found' : 'invalid_input', error.message);
    if (!alreadyClosed) {
      logAudit(ctx.req, 'support.ticket.closed_by_user', { type: 'SupportTicket', id: ticket._id }, { via: 'mcp' });
    }
    return ok(alreadyClosed ? `"${ticket.subject}" was already closed` : `Closed "${ticket.subject}"`, {
      ticket_id: ticket._id,
      status: ticket.status,
      already_closed: alreadyClosed,
    });
  },
});

registerTool({
  name: 'request_wine_addition',
  title: 'Request a wine be added to the registry',
  description:
    'Submits a wine for the Cellarion team to add to the shared registry — the fallback when resolve_wine finds no ' +
    'match AND you can\'t confirm enough detail (producer, country, type) to add it yourself with add_bottle/new_wine. ' +
    'Requires a source_url (a Systembolaget / Vivino / winery page an admin can verify) and the wine_name as printed. ' +
    'This is a request to a human queue, not an instant add — tell the user it may take a while and that add_bottle ' +
    'with new_wine is the immediate route when the details are known. Cannot be unsent, and no tool lists your ' +
    'requests, so ALWAYS pass an idempotency_key (any unique string): a retry with the same key replays the ' +
    'original result instead of filing twice.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    wine_name: z.string().min(1).max(300).describe('The wine name as printed on the label / source'),
    source_url: z.string().min(1).max(2048).describe('An http(s) link to a page describing the wine (required)'),
    source_urls: z.array(z.string().min(1).max(2048)).max(2).optional().describe('Up to two FURTHER http(s) links beyond source_url — a winery page and a review each help the reviewer (three links in all)'),
    image_url: z.string().max(500000).optional().describe('Optional picture of the wine: an http(s) link or an inline data:image. An admin reviews it; on approval it may become the picture of the wine in the shared registry, visible to all Cellarion users'),
    back_image_url: z.string().max(500000).optional().describe('Optional photo of the BACK label (an http(s) link or an inline data:image): often the producer, appellation and importer the front leaves out. An admin reviews it; on approval it may be published among the wine\'s public photos in the shared registry, visible to all Cellarion users — never as the wine\'s main picture. Tell the user that before sending one'),
    idempotency_key: IDEMPOTENCY_KEY,
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'request_wine_addition');
    if (replayed) return replayed;

    const { wineRequest, error } = await createWineRequest(ctx.user.id, {
      wineName: args.wine_name, sourceUrl: args.source_url, sourceUrls: args.source_urls,
      image: args.image_url, backImage: args.back_image_url,
    }, { via: 'mcp', req: ctx.req });
    if (error) return fail('invalid_input', error.message);
    logAudit(ctx.req, 'wineRequest.create', { type: 'wineRequest', id: wineRequest._id }, { via: 'mcp' });
    const envelope = envelopeOf(`Wine addition requested: ${wineRequest.wineName}`, {
      request_id: wineRequest._id,
      wine_name: wineRequest.wineName,
      status: wineRequest.status,
      note: 'A Cellarion admin will review this. To add it to YOUR cellar right now instead, use resolve_wine → add_bottle once you have the producer, country and type.',
    });
    await logAction(ctx, {
      tool: 'request_wine_addition', action: 'wine_request',
      detail: { requestId: String(wineRequest._id), wineName: wineRequest.wineName },
      idempotencyKey: args.idempotency_key || null, result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});

module.exports = {};
