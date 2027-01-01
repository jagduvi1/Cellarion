// Self-service account operations — the ONE implementation behind both the REST
// routes (routes/users.js, routes/support.js, routes/wineRequests.js) and the
// MCP self-service tools (mcp/tools/account.js). Same validation and the same
// writes on both surfaces so the web app and an AI assistant can never drift.
//
// Every function returns a plain result object with an optional `error` shaped
// { status, message } (HTTP-style status), which each caller maps to its own
// response envelope. None of these functions write an audit log — the caller
// owns audit attribution (it has the req), exactly as the extracted bottleOps /
// rackOps services do.
const net = require('net');
const mongoose = require('mongoose');
const User = require('../models/User');
const Cellar = require('../models/Cellar');
const SupportTicket = require('../models/SupportTicket');
const { isPrivateAddress } = require('../utils/safeImageFetch');
const WineRequest = require('../models/WineRequest');
const { originFrom } = require('../utils/contributionOrigin');
const { stripHtml } = require('../utils/sanitize');
const { isValidId } = require('../utils/validation');
const { SUPPORTED_CURRENCIES } = require('../config/currencies');
const featureFlags = require('../config/featureFlags');
const { notifyContactOfTicket } = require('./supportTicketNotice');

// Allow-lists — the single source of truth for the REST routes and the MCP
// tools, so both validate byte-for-byte identically.
const ALLOWED_CURRENCIES = SUPPORTED_CURRENCIES;
// Validated by SHAPE, not by membership: the set of UI languages lives in the
// frontend (one directory per locale, shipped by Weblate) and the backend image
// never sees those files. An allow-list here would silently 400 every new
// community translation until someone remembered to edit this line. A stored
// code the frontend doesn't have is harmless — i18next falls back to English.
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
// The subtag group repeats, so shape alone puts no ceiling on length: a 1.8 MB
// "tag" of repeated subtags satisfies the pattern and would then ride along in
// every /me response, the GDPR export and localStorage. Every other string in
// this validator is capped; this one is no different. 35 is the practical
// BCP-47 maximum.
const LANGUAGE_TAG_MAX = 35;
const ALLOWED_RATING_SCALES = ['5', '20', '100'];
const ALLOWED_TEMPERATURE_UNITS = ['C', 'F'];
const ALLOWED_RACK_NAV = ['auto', 'room', 'rack'];
const ALLOWED_CARD_IMAGE = ['bottle', 'label'];
const ALLOWED_THEMES = ['light', 'dark', 'system'];
const ALLOWED_RESTOCK_SCOPE = ['all', 'cellar'];
const ALLOWED_VISIBILITY = ['public', 'private'];
const { SUPPORT_CATEGORIES, CELLAR_SORTS, COLLAPSIBLE_BLOCKS } = require('../config/constants');
const ALLOWED_CELLAR_SORTS = CELLAR_SORTS;

const err = (status, message) => ({ status, message });

// ── Preferences ──────────────────────────────────────────────────────────────

// More cellars than anyone has; bounds the lookup and the stored list.
const CELLAR_ORDER_MAX = 500;

/**
 * Build the $set update for a preferences PATCH from a raw body, validating
 * every field. Async because defaultCellarId must be confirmed accessible to
 * the user. Returns { update } or { error }.
 */
async function buildPreferencesUpdate(userId, body = {}) {
  const { currency, language, ratingScale, rackNavigation, cardImage, restockScope, cellarSort, defaultCellarId, cellarOrder, notifications, earlyAccess, collapsedBlocks, temperatureUnit, theme, wineTexts } = body;
  const update = {};
  const unset = [];

  if (temperatureUnit !== undefined) {
    if (typeof temperatureUnit !== 'string' || !ALLOWED_TEMPERATURE_UNITS.includes(temperatureUnit.toUpperCase())) {
      return { error: err(400, `Invalid temperature unit. Allowed: ${ALLOWED_TEMPERATURE_UNITS.join(', ')}`) };
    }
    update['preferences.temperatureUnit'] = temperatureUnit.toUpperCase();
  }

  // Notifications: per-category × per-channel booleans, explicitly allow-listed
  // so a caller can't inject arbitrary keys into preferences.notifications.
  if (notifications !== undefined && typeof notifications === 'object' && notifications !== null) {
    const setLeaf = (path, value) => { update[`preferences.notifications.${path}`] = !!value; };
    const dw = notifications.drinkWindow;
    if (dw && typeof dw === 'object') {
      if (dw.enabled !== undefined) setLeaf('drinkWindow.enabled', dw.enabled);
      if (dw.email   !== undefined) setLeaf('drinkWindow.email', dw.email);
      if (dw.push    !== undefined) setLeaf('drinkWindow.push', dw.push);
    }
    const cr = notifications.communityReply;
    if (cr && typeof cr === 'object') {
      if (cr.email !== undefined) setLeaf('communityReply.email', cr.email);
      if (cr.push  !== undefined) setLeaf('communityReply.push', cr.push);
    }
    const cm = notifications.communityMention;
    if (cm && typeof cm === 'object') {
      if (cm.email !== undefined) setLeaf('communityMention.email', cm.email);
      if (cm.push  !== undefined) setLeaf('communityMention.push', cm.push);
    }
    const cf = notifications.communityFollow;
    if (cf && typeof cf === 'object') {
      if (cf.push !== undefined) setLeaf('communityFollow.push', cf.push);
    }
    const sr = notifications.supportReply;
    if (sr && typeof sr === 'object') {
      if (sr.email !== undefined) setLeaf('supportReply.email', sr.email);
    }
    const oi = notifications.ownerInquiry;
    if (oi && typeof oi === 'object') {
      if (oi.email !== undefined) setLeaf('ownerInquiry.email', oi.email);
    }
    // Turning any email back on withdraws the blanket objection the one-click
    // unsubscribe recorded (User.emailOptOutAt): from here on the per-category
    // switches decide. Turning one off never sets it — that is a per-category
    // choice, the unsubscribe link is the objection.
    if (Object.entries(update).some(([k, v]) => k.endsWith('.email') && v === true)) {
      update.emailOptOutAt = null;
    }
  }

  if (currency !== undefined) {
    if (typeof currency !== 'string' || !ALLOWED_CURRENCIES.includes(currency.toUpperCase())) {
      return { error: err(400, `Invalid currency. Allowed: ${ALLOWED_CURRENCIES.join(', ')}`) };
    }
    update['preferences.currency'] = currency.toUpperCase();
  }

  if (language !== undefined) {
    if (typeof language !== 'string' || language.length > LANGUAGE_TAG_MAX || !LANGUAGE_TAG.test(language)) {
      return { error: err(400, 'Invalid language. Expected a language tag such as en, sv or fr.') };
    }
    update['preferences.language'] = language;
  }

  // Display theme, synced to the account so it follows the member across
  // devices. No default: unset means each device keeps its own local choice
  // until the member picks one while signed in.
  if (theme !== undefined) {
    if (theme === null) {
      // Clearing: back to per-device choice (no account theme).
      unset.push('preferences.theme');
    } else if (!ALLOWED_THEMES.includes(theme)) {
      return { error: err(400, `Invalid theme. Allowed: ${ALLOWED_THEMES.join(', ')} (or null to clear)`) };
    } else {
      update['preferences.theme'] = theme;
    }
  }

  if (ratingScale !== undefined) {
    if (!ALLOWED_RATING_SCALES.includes(String(ratingScale))) {
      return { error: err(400, `Invalid rating scale. Allowed: ${ALLOWED_RATING_SCALES.join(', ')}`) };
    }
    update['preferences.ratingScale'] = String(ratingScale);
  }

  if (rackNavigation !== undefined) {
    if (!ALLOWED_RACK_NAV.includes(rackNavigation)) {
      return { error: err(400, `Invalid rack navigation. Allowed: ${ALLOWED_RACK_NAV.join(', ')}`) };
    }
    update['preferences.rackNavigation'] = rackNavigation;
  }

  if (cardImage !== undefined) {
    if (!ALLOWED_CARD_IMAGE.includes(cardImage)) {
      return { error: err(400, `Invalid card image. Allowed: ${ALLOWED_CARD_IMAGE.join(', ')}`) };
    }
    update['preferences.cardImage'] = cardImage;
  }

  if (restockScope !== undefined) {
    if (!ALLOWED_RESTOCK_SCOPE.includes(restockScope)) {
      return { error: err(400, 'Invalid restock scope. Allowed: all, cellar') };
    }
    update['preferences.restockScope'] = restockScope;
  }

  if (cellarSort !== undefined) {
    if (!ALLOWED_CELLAR_SORTS.includes(cellarSort)) {
      return { error: err(400, `Invalid cellar sort. Allowed: ${ALLOWED_CELLAR_SORTS.join(', ')}`) };
    }
    update['preferences.cellarSort'] = cellarSort;
  }

  // The wine and vintage page's folded blocks: the whole list each time
  // (unfolding everything sends []), known block names only, no repeats.
  if (collapsedBlocks !== undefined) {
    if (!Array.isArray(collapsedBlocks) || collapsedBlocks.length > COLLAPSIBLE_BLOCKS.length
      || collapsedBlocks.some((b) => !COLLAPSIBLE_BLOCKS.includes(b))) {
      return { error: err(400, `collapsedBlocks must list blocks from: ${COLLAPSIBLE_BLOCKS.join(', ')}`) };
    }
    update['preferences.collapsedBlocks'] = [...new Set(collapsedBlocks)];
  }

  // "Try new features early": a real boolean, not coerced — a stray string
  // must not switch a user into the beta screens.
  if (earlyAccess !== undefined) {
    if (typeof earlyAccess !== 'boolean') {
      return { error: err(400, 'earlyAccess must be true or false') };
    }
    update['preferences.earlyAccess'] = earlyAccess;
  }

  // The registry's texts about a wine: translated where they can be, or in
  // the original English.
  if (wineTexts !== undefined) {
    if (!['translated', 'original'].includes(wineTexts)) {
      return { error: err(400, "wineTexts must be 'translated' or 'original'") };
    }
    update['preferences.wineTexts'] = wineTexts;
  }

  if (defaultCellarId !== undefined) {
    if (defaultCellarId === null) {
      update['preferences.defaultCellarId'] = null;
    } else {
      if (!mongoose.Types.ObjectId.isValid(defaultCellarId)) {
        return { error: err(400, 'Invalid cellar ID') };
      }
      const cellar = await Cellar.findOne({
        _id: defaultCellarId,
        deletedAt: null,
        $or: [{ user: userId }, { 'members.user': userId }],
      });
      if (!cellar) return { error: err(400, 'Cellar not found or not accessible') };
      update['preferences.defaultCellarId'] = defaultCellarId;
    }
  }

  // The member's own order of their cellars: the whole list each time, [] to
  // go back to newest first. A cellar they no longer reach (deleted or
  // unshared while the page was open) is left out instead of refusing the rest.
  if (cellarOrder !== undefined) {
    if (!Array.isArray(cellarOrder) || cellarOrder.length > CELLAR_ORDER_MAX || !cellarOrder.every(isValidId)) {
      return { error: err(400, `cellarOrder must be a list of at most ${CELLAR_ORDER_MAX} cellar ids`) };
    }
    const wanted = [...new Set(cellarOrder.map((id) => id.toLowerCase()))];
    const reachable = wanted.length
      ? await Cellar.distinct('_id', { _id: { $in: wanted }, deletedAt: null, $or: [{ user: userId }, { 'members.user': userId }] })
      : [];
    const known = new Set(reachable.map(String));
    update['preferences.cellarOrder'] = wanted.filter((id) => known.has(id));
  }

  if (Object.keys(update).length === 0 && unset.length === 0) {
    return { error: err(400, 'No valid preferences provided') };
  }
  return { update, unset };
}

/** Validate + persist a preferences update. Returns { user, changed } or { error }. */
async function updatePreferences(userId, body) {
  const { update, unset = [], error } = await buildPreferencesUpdate(userId, body);
  if (error) return { error };
  // A language or currency the user picks is a choice: the first-sign-in guess
  // (POST /api/users/me/locale-defaults, User.localeDefaultsPending) must never
  // overwrite it later, so choosing either ends that pending guess.
  const choosesLocale = 'preferences.language' in update || 'preferences.currency' in update;
  const mongoUnset = Object.fromEntries(unset.map((k) => [k, 1]));
  if (choosesLocale) mongoUnset.localeDefaultsPending = 1;
  const user = await User.findByIdAndUpdate(
    userId,
    { $set: update, ...(Object.keys(mongoUnset).length ? { $unset: mongoUnset } : {}) },
    { returnDocument: 'after' },
  );
  if (!user) return { error: err(404, 'User not found') };
  return { user, changed: Object.keys(update) };
}

// ── Profile ──────────────────────────────────────────────────────────────────

/** Build the profile $set update, validating each field. Returns { update } or { error }. */
function buildProfileUpdate(body = {}) {
  const { displayName, bio, profileVisibility } = body;
  const update = {};

  if (displayName !== undefined) {
    const cleaned = stripHtml(displayName);
    if (cleaned && cleaned.length > 50) {
      return { error: err(400, 'Display name too long (max 50 characters)') };
    }
    update.displayName = cleaned || null;
  }

  if (bio !== undefined) {
    const cleaned = stripHtml(bio);
    if (cleaned && cleaned.length > 500) {
      return { error: err(400, 'Bio too long (max 500 characters)') };
    }
    update.bio = cleaned || null;
  }

  if (profileVisibility !== undefined) {
    if (!ALLOWED_VISIBILITY.includes(profileVisibility)) {
      return { error: err(400, 'Invalid visibility. Allowed: public, private') };
    }
    update.profileVisibility = profileVisibility;
  }

  if (Object.keys(update).length === 0) {
    return { error: err(400, 'No valid fields provided') };
  }
  return { update };
}

/** Validate + persist a profile update. Returns { user, changed } or { error }. */
async function updateProfile(userId, body) {
  const { update, error } = buildProfileUpdate(body);
  if (error) return { error };
  const user = await User.findByIdAndUpdate(userId, { $set: update }, { returnDocument: 'after' });
  if (!user) return { error: err(404, 'User not found') };
  return { user, changed: Object.keys(update) };
}

// ── Support ticket ───────────────────────────────────────────────────────────

/**
 * Validate + create a support ticket. Returns { ticket } or { error }.
 *
 * Category 'beta' is feedback on a feature in early access (config/
 * featureFlags), sent from the feature's own "Give feedback" button: it names
 * the feature by key, and when it brings no subject the subject is the
 * feature's English title, so the admin queue reads the same whatever
 * language the feedback came in.
 *
 * The site's contact address is told by email (services/supportTicketNotice).
 */
async function createSupportTicket(userId, { category, subject, message, feature } = {}) {
  if (!SUPPORT_CATEGORIES.includes(category)) {
    return { error: err(400, 'Invalid category') };
  }
  let featureKey = null;
  if (feature !== undefined && feature !== null && feature !== '') {
    if (category !== 'beta') return { error: err(400, 'feature is only for beta feedback') };
    const known = featureFlags.get(String(feature));
    if (!known) return { error: err(400, 'Unknown feature') };
    featureKey = known.key;
    if (!subject || !String(subject).trim()) subject = `Early access feedback: ${known.title}`;
  }
  if (category === 'beta' && (!subject || !String(subject).trim())) subject = 'Early access feedback';
  if (!subject || !String(subject).trim()) return { error: err(400, 'Subject is required') };
  if (!message || !String(message).trim()) return { error: err(400, 'Message is required') };
  if (String(subject).trim().length > 200) {
    return { error: err(400, 'Subject must be 200 characters or fewer') };
  }
  if (String(message).trim().length > 5000) {
    return { error: err(400, 'Message must be 5000 characters or fewer') };
  }
  const ticket = await SupportTicket.create({
    user: userId,
    category,
    subject: stripHtml(subject),
    message: stripHtml(message),
    ...(featureKey ? { feature: featureKey } : {}),
  });
  // Not awaited: the email goes out in the background (it logs its own
  // failure), so a slow mail server never holds up the ticket.
  notifyContactOfTicket(ticket, 'created');
  return { ticket };
}

// Max follow-ups per ticket — it's a support conversation, not a chat channel.
const TICKET_REPLY_CAP = 30;

/**
 * Append the USER's follow-up to their own ticket's conversation. The web
 * reply box (POST /api/support/:id/reply) and the MCP reply_to_ticket tool
 * share this. Closed tickets refuse — the path there is a fresh ticket. A
 * user reply flips status back to 'open' so the ticket resurfaces in the
 * admin queue (sorted by status + recency), and the site's contact address is
 * told by email (services/supportTicketNotice).
 */
async function replyToTicket(userId, ticketId, message) {
  if (!mongoose.Types.ObjectId.isValid(String(ticketId))) {
    return { error: err(404, 'Ticket not found') };
  }
  if (!message || !String(message).trim()) return { error: err(400, 'Message is required') };
  if (String(message).trim().length > 5000) {
    return { error: err(400, 'Message must be 5000 characters or fewer') };
  }
  const ticket = await SupportTicket.findOne({ _id: ticketId, user: userId });
  if (!ticket) return { error: err(404, 'Ticket not found') };
  if (ticket.status === 'closed') {
    return { error: err(409, 'This ticket is closed — open a new ticket instead') };
  }
  if ((ticket.replies || []).length >= TICKET_REPLY_CAP) {
    return { error: err(400, `This ticket already has ${TICKET_REPLY_CAP} replies — open a new ticket to continue`) };
  }
  ticket.replies.push({ author: 'user', by: userId, message: stripHtml(message) });
  ticket.status = 'open';
  await ticket.save();
  // Not awaited, like the notice for a new ticket (createSupportTicket).
  notifyContactOfTicket(ticket, 'replied');
  return { ticket };
}

/**
 * The USER closes their own ticket — their question is answered or the issue
 * is gone, so it can leave the admin queue without an admin closing it. The
 * web "Mark as resolved" button (POST /api/support/:id/close) and the MCP
 * close_ticket tool share this. Final for the user: a closed ticket refuses
 * replies (replyToTicket), and the path back is a fresh ticket. Closing one
 * that is already closed changes nothing and says so (alreadyClosed), so a
 * retry is harmless.
 */
async function closeTicket(userId, ticketId) {
  if (!mongoose.Types.ObjectId.isValid(String(ticketId))) {
    return { error: err(404, 'Ticket not found') };
  }
  const ticket = await SupportTicket.findOne({ _id: ticketId, user: userId });
  if (!ticket) return { error: err(404, 'Ticket not found') };
  if (ticket.status === 'closed') return { ticket, alreadyClosed: true };
  ticket.status = 'closed';
  await ticket.save();
  return { ticket, alreadyClosed: false };
}

// ── Wine-addition request (the resolve-dead-end fallback) ─────────────────────

/**
 * Validate a source URL for a new-wine request. Rejects non-http(s) and any URL
 * pointing at a private/internal address — the same SSRF-aware check the REST
 * route has always applied (an admin later opens this link). Returns an error
 * string, or null when valid.
 */
function validateSourceUrl(url) {
  if (!url || typeof url !== 'string') return 'Source URL is required';
  if (url.length > 2048) return 'URL is too long (max 2048 characters)';
  let parsed;
  try { parsed = new URL(url); } catch { return 'Please provide a valid URL'; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'URL must use http or https protocol';
  // Strip the brackets URL keeps on an IPv6 .hostname so net.isIP can classify it.
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  // localhost is a name, not an IP literal — reject it (and its subdomains) by name.
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return 'URLs pointing to private/internal addresses are not allowed';
  }
  // For IP-literal hosts, reuse the structural private/reserved classifier the
  // image-fetch SSRF guard uses. WHATWG `new URL` already canonicalizes
  // decimal/hex/octal IPv4 to dotted-quad; isPrivateAddress adds the IPv6 /
  // ULA / link-local / v4-mapped forms a lexical denylist misses. DNS names
  // are intentionally left as-is: this value is stored and rendered as a
  // link, never fetched by the server, so no DNS resolution here.
  if (net.isIP(host) && isPrivateAddress(host)) {
    return 'URLs pointing to private/internal addresses are not allowed';
  }
  return null;
}

/**
 * Validate an image reference attached to a wine request, or copied from one
 * into the registry when an admin approves it. Exactly three shapes pass:
 *   - an http(s) URL that clears the same public-host check as sourceUrl;
 *   - an inline `data:image/<type>;base64,…` payload (a label photo captured
 *     in the request form);
 *   - one of our own upload paths (`/api/uploads/<file>`, or that path on the
 *     FRONTEND_URL origin — what the request form sends after background
 *     removal).
 * Anything else — a protocol-relative `//host/x`, `javascript:`, a bare word
 * — is refused: on approval it would flow verbatim into
 * WineDefinition.image, where every viewer's AuthImage fetches it with the
 * bearer token attached.
 * Returns an error string, or null when the value is acceptable (empty is fine).
 */
const MAX_IMAGE_REF_LENGTH = 500000;
const UPLOAD_PATH = /^\/api\/uploads\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const DOT_SEGMENT = /\/\.\.?(?:\/|$)/;
const INLINE_IMAGE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function isOwnUploadPath(pathname) {
  return UPLOAD_PATH.test(pathname) && !DOT_SEGMENT.test(pathname);
}

function isOwnUploadUrl(value) {
  const base = process.env.FRONTEND_URL;
  if (!base) return false;
  try {
    const target = new URL(value);
    return target.origin === new URL(base).origin && isOwnUploadPath(target.pathname);
  } catch {
    return false;
  }
}

// A wine record never stores its picture inline (allowInline: false): a
// data: URI of up to half a megabyte would ride along in every list and page
// that shows the wine. A photo attached to a request becomes a file at approval
// (routes/admin/wineRequests.js).
function validateImageRef(image, { allowInline = true } = {}) {
  const shapes = allowInline ? 'an http(s) link or an inline image' : 'an http(s) link or an uploaded file';
  if (image == null || image === '') return null;
  if (typeof image !== 'string') return `Image must be ${shapes}`;
  if (image.length > MAX_IMAGE_REF_LENGTH) return 'Image reference is too large';
  if (INLINE_IMAGE.test(image)) {
    return allowInline ? null : 'A wine picture cannot be stored inline; upload it or use a link';
  }
  if (image.startsWith('/')) {
    return isOwnUploadPath(image) ? null : `Image must be ${shapes}`;
  }
  if (isOwnUploadUrl(image)) return null;
  const urlErr = validateSourceUrl(image);
  if (urlErr) return `Image must be ${shapes} (${urlErr})`;
  return null;
}

/**
 * The links of a request: sourceUrl and sourceUrls merged in that
 * order, trimmed, without repeats, at most MAX_SOURCE_URLS, each a public
 * http(s) URL. The first is required — it is what sourceUrl holds for every
 * reader and older install that knows one link. Returns { links } or { error }.
 */
const MAX_SOURCE_URLS = 3;
function collectSourceUrls(sourceUrl, sourceUrls) {
  if (sourceUrls != null && !Array.isArray(sourceUrls)) return { error: 'sourceUrls must be a list of links' };
  // Refuse the length BEFORE the loop: the route accepts megabytes of JSON,
  // and the repeat check below is quadratic in the list, so a long list of
  // tiny strings pins the event loop for minutes. The form sends sourceUrl
  // inside sourceUrls too, so the list itself is capped at the maximum,
  // repeats included.
  if (sourceUrls && sourceUrls.length > MAX_SOURCE_URLS) return { error: `At most ${MAX_SOURCE_URLS} source links` };
  const links = [];
  for (const raw of [sourceUrl, ...(sourceUrls || [])]) {
    if (raw == null || raw === '') continue;
    if (typeof raw !== 'string') return { error: 'Please provide a valid URL' };
    const link = raw.trim();
    if (!link || links.includes(link)) continue;
    links.push(link);
  }
  if (links.length === 0) return { error: validateSourceUrl(sourceUrl) };
  if (links.length > MAX_SOURCE_URLS) return { error: `At most ${MAX_SOURCE_URLS} source links` };
  for (const link of links) {
    const urlErr = validateSourceUrl(link);
    if (urlErr) return { error: urlErr };
  }
  return { links };
}

/**
 * Validate + create a `new_wine` WineRequest (the fallback when resolve_wine
 * dead-ends and the user can't confirm enough to mint a registry entry). Returns
 * { wineRequest } or { error }. The grape_suggestion request type is deliberately
 * NOT handled here — it stays inline in the REST route (niche, needs a linked
 * wine) and is not exposed over MCP.
 */
async function createWineRequest(userId, { wineName, sourceUrl, sourceUrls, image, backImage } = {}, { via, req } = {}) {
  if (!wineName) return { error: err(400, 'Wine name and source URL are required') };
  const collected = collectSourceUrls(sourceUrl, sourceUrls);
  if (collected.error) return { error: err(400, collected.error) };

  const trimmedName = String(wineName).trim();
  const trimmedImage = image ? String(image).trim() : '';
  const trimmedBack = backImage ? String(backImage).trim() : '';
  if (trimmedName.length > 300) {
    return { error: err(400, 'Wine name must be 300 characters or fewer') };
  }
  const imageErr = validateImageRef(trimmedImage);
  if (imageErr) return { error: err(400, imageErr) };
  const backErr = validateImageRef(trimmedBack);
  if (backErr) return { error: err(400, `Back label: ${backErr}`) };

  const wineRequest = new WineRequest({
    requestType: 'new_wine',
    wineName: trimmedName,
    sourceUrl: collected.links[0],
    sourceUrls: collected.links,
    image: trimmedImage || null,
    backImage: trimmedBack || null,
    user: userId,
    status: 'pending',
    // Which surface and, over the bridge, which install — kept on the record
    // so a contributor's whole output stays findable (utils/contributionOrigin.js).
    ...originFrom(req, via),
  });
  await wineRequest.save();
  return { wineRequest };
}

module.exports = {
  buildPreferencesUpdate,
  updatePreferences,
  buildProfileUpdate,
  updateProfile,
  createSupportTicket,
  replyToTicket,
  closeTicket,
  TICKET_REPLY_CAP,
  createWineRequest,
  validateSourceUrl,
  validateImageRef,
  isOwnUploadPath,
  MAX_SOURCE_URLS,
  // Exposed so the MCP tool descriptions/schemas can enumerate the same options.
  ALLOWED_CURRENCIES,
  LANGUAGE_TAG,
  LANGUAGE_TAG_MAX,
  ALLOWED_RATING_SCALES,
  ALLOWED_RACK_NAV,
  ALLOWED_CARD_IMAGE,
  ALLOWED_THEMES,
  ALLOWED_RESTOCK_SCOPE,
  ALLOWED_CELLAR_SORTS,
  ALLOWED_VISIBILITY,
  SUPPORT_CATEGORIES,
};
