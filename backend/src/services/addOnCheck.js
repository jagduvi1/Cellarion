/**
 * An admin checks an add-on: says yes, says no, or takes the mark back later. REST:
 * /api/admin/add-ons/:clientId/check and /refuse (routes/admin/addOns.js); there is no
 * MCP twin. Our own app has no AddOn row, and nothing here is about it.
 *
 * A yes does two things at once: the add-on gets the mark (services/addOnChecked), so
 * that it may have more members, and a copy of its page is made, which is what
 * everybody sees (services/addOnDirectory). A page that says "coming soon" is only
 * shown, and gets no mark. The builder is told every answer.
 */
const AddOn = require('../models/AddOn');
const OAuthClient = require('../models/OAuthClient');
const User = require('../models/User');
const { API_AUDIENCE } = require('../config/addOnRights');
const { errorBody } = require('../config/errorCodes');
const { RESERVED_SLUGS } = require('../config/builtInAddOn');
const { factsOf, checkView, versionOf } = require('./addOnChecked');
const { deleteUnused, moveAway } = require('./addOnPictures');
const { logAudit, logger } = require('./audit');
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');

const REASON = Object.freeze({ min: 10, max: 300 });
const BUILDER_LINK = '/add-ons/build';
const ADMIN_LINK = '/admin/add-ons';
const SLUG_TRIES = 20;

const refusal = (status, { error, ...rest }) => ({ error: { status, message: error, ...rest } });

/** "Café Menü" becomes "cafe-menu". A name with no Latin letter gets an address from its id. */
function slugOf(addOn) {
  const slug = addOn.name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug.length >= 2 ? slug : `add-on-${String(addOn._id).slice(-6)}`;
}

/** The address it has already, while that still fits its name; else the first free one: menu-match, menu-match-2, … */
function* slugsFor(addOn) {
  const base = slugOf(addOn);
  const old = addOn.shown?.slug;
  if (old && (old === base || new RegExp(`^${base}-\\d+$`).test(old))) yield old;
  if (!RESERVED_SLUGS.includes(base)) yield base;
  for (let i = 2; i < SLUG_TRIES; i += 1) yield `${base}-${i}`;
}

const PAGE_FIELDS = ['about', 'texts', 'languages', 'platforms', 'isFree', 'comingSoon', 'getUrl', 'logo', 'pictures'];
const FACT_FIELDS = ['name', 'purpose', 'operator', 'website', 'privacyUrl', 'cost'];
const pick = (from, fields) => Object.fromEntries(fields.filter((field) => from?.[field] !== undefined).map((field) => [field, from[field]]));
const copyOf = (addOn, slug) => ({ ...pick(addOn.page, PAGE_FIELDS), ...pick(addOn, FACT_FIELDS), slug });

async function findBoth(clientId) {
  const [addOn, client] = await Promise.all([
    AddOn.findOne({ clientId }).lean(),
    OAuthClient.findOne({ clientId, audience: API_AUDIENCE }).select('clientId scopes redirectUris stopped').lean(),
  ]);
  return { addOn, client };
}

const readReason = (raw) => {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  return reason.length >= REASON.min && reason.length <= REASON.max ? reason : null;
};
const reasonInvalid = () => refusal(400, errorBody('addon_check_reason', REASON));

/** Tell people in their own language. No caller waits for it, and it never throws. */
async function tell(userIds, type, text, link, values) {
  try {
    const tOf = await tForUsers(userIds);
    await createNotifications(userIds.map((userId) => {
      const t = tOf(userId);
      return { userId, type, link, title: t(`notifications.addOns.${text}.title`, values), message: t(`notifications.addOns.${text}.message`, values) };
    }));
  } catch (err) {
    logger.warn({ err, type }, 'Somebody was not told about the check of an add-on');
  }
}
const tellBuilder = (addOn, text, values = {}) =>
  tell([String(addOn.owner)], 'addon_check_answered', text, BUILDER_LINK, { name: addOn.name, ...values });

/** Every admin hears that an add-on waits. Called by services/addOnPage. */
async function tellAdminsOfCheck(addOn) {
  try {
    const admins = await User.find({ roles: 'admin' }).select('_id').lean();
    await tell(admins.map((admin) => String(admin._id)), 'addon_check_asked', 'checkAsked', ADMIN_LINK, { name: addOn.name });
  } catch (err) {
    logger.warn({ err }, 'The admins were not told that an add-on waits for its check');
  }
}

/** The admins hear that an add-on with many members is not what was checked any more. Called by services/addOnOps. */
async function tellAdminsOfChange(addOn, members) {
  try {
    const admins = await User.find({ roles: 'admin' }).select('_id').lean();
    await tell(admins.map((admin) => String(admin._id)), 'addon_check_asked', 'checkLost', ADMIN_LINK, { name: addOn.name, members });
  } catch (err) {
    logger.warn({ err }, 'The admins were not told that an add-on has changed since its check');
  }
}

/**
 * Yes: the page as it is now for everybody to see, and the mark, unless the page says
 * that the add-on is coming soon. `version` is that of the add-on the admin has read
 * (services/addOnChecked versionOf); one that changed since is not checked.
 * REST: POST /api/admin/add-ons/:clientId/check { version }. Returns { check } or a refusal.
 */
async function approve({ req }, clientId, { version } = {}) {
  const { addOn, client } = await findBoth(clientId);
  if (!addOn || !client) return refusal(404, errorBody('addon_not_found'));
  if (client.stopped) return refusal(409, errorBody('addon_stopped'));
  if (!addOn.check?.askedAt) return refusal(409, errorBody('addon_check_not_asked'));
  if (version !== versionOf(addOn, client)) return refusal(409, errorBody('addon_changed'));

  const check = { checkedAt: new Date(), facts: factsOf(addOn, client) };
  for (const slug of slugsFor(addOn)) {
    let saved;
    try {
      saved = await AddOn.findOneAndUpdate(
        { _id: addOn._id, updatedAt: addOn.updatedAt }, { $set: { check, shown: copyOf(addOn, slug) } }, { returnDocument: 'after' },
      ).lean();
    } catch (error) {
      // The unique index decides who has an address.
      if (error.code === 11000) continue;
      throw error;
    }
    if (!saved) return refusal(409, errorBody('addon_changed'));
    await deleteUnused(addOn, saved);
    const comingSoon = !!saved.shown.comingSoon;
    logAudit(req, 'addon.checked', { type: 'addOn', id: addOn._id }, { clientId, name: addOn.name, slug, comingSoon });
    tellBuilder(addOn, comingSoon ? 'shownAsComing' : 'checked');
    return { check: checkView(saved, client), slug };
  }
  throw new Error(`No free address for the add-on ${clientId}`);
}

/**
 * No, with a reason the builder reads. A mark and a page from an earlier check stay: the
 * answer is about what waited.
 * REST: POST /api/admin/add-ons/:clientId/refuse { reason }. Returns { check } or a refusal.
 */
async function refuse({ req }, clientId, { reason: raw } = {}) {
  const reason = readReason(raw);
  if (!reason) return reasonInvalid();
  const { addOn, client } = await findBoth(clientId);
  if (!addOn || !client) return refusal(404, errorBody('addon_not_found'));
  const saved = await AddOn.findOneAndUpdate(
    { _id: addOn._id, 'check.askedAt': { $ne: null } },
    { $unset: { 'check.askedAt': 1, 'check.toldAt': 1 }, $set: { 'check.refused': { at: new Date(), reason } } }, { returnDocument: 'after' },
  ).lean();
  if (!saved) return refusal(409, errorBody('addon_check_not_asked'));
  logAudit(req, 'addon.check_refused', { type: 'addOn', id: addOn._id }, { clientId, name: addOn.name, reason });
  tellBuilder(addOn, 'checkRefused', { reason });
  return { check: checkView(saved, client) };
}

/**
 * Take the mark back: nobody sees the page any more, and nobody new can connect the
 * add-on past the limit of members. Whoever is connected stays. To end it for them too,
 * an admin stops it (services/addOnAdmin).
 * REST: DELETE /api/admin/add-ons/:clientId/check { reason }. Returns { check } or a refusal.
 */
async function takeMarkBack({ req }, clientId, { reason: raw } = {}) {
  const reason = readReason(raw);
  if (!reason) return reasonInvalid();
  const { addOn, client } = await findBoth(clientId);
  if (!addOn || !client) return refusal(404, errorBody('addon_not_found'));
  const saved = await AddOn.findOneAndUpdate(
    { _id: addOn._id, 'check.checkedAt': { $ne: null } },
    { $unset: { shown: 1, 'check.checkedAt': 1, 'check.facts': 1 }, $set: { 'check.refused': { at: new Date(), reason } } }, { returnDocument: 'after' },
  ).lean();
  if (!saved) return refusal(409, errorBody('addon_not_checked'));
  await deleteUnused(addOn, saved);
  await moveAway(addOn._id);
  logAudit(req, 'addon.mark_taken_back', { type: 'addOn', id: addOn._id }, { clientId, name: addOn.name, reason });
  tellBuilder(addOn, 'markTakenBack', { reason });
  return { check: checkView(saved, client) };
}

module.exports = { approve, refuse, takeMarkBack, tellAdminsOfCheck, tellAdminsOfChange, slugOf, REASON };
