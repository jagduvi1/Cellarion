/**
 * The add-ons as an admin sees them, and stopping one. REST: /api/admin/add-ons
 * (routes/admin/addOns.js); there is no MCP twin.
 *
 * A stopped add-on reaches nobody's account and nobody can connect it, from the next
 * request on: `stopped` is on the client row that every request, the approve screen
 * and /token are judged by (middleware/apiTokenAuth, services/addOnConnections
 * whyBlocked, routes/mcpOAuth). Nothing else is touched, so an add-on that is started
 * again works for everybody who had connected it.
 */
const AddOn = require('../models/AddOn');
const AddOnUsageDay = require('../models/AddOnUsageDay');
const ApiToken = require('../models/ApiToken');
const OAuthClient = require('../models/OAuthClient');
const RegistryReadDay = require('../models/RegistryReadDay');
const { API_AUDIENCE } = require('../config/addOnRights');
const { DEJA_BU } = require('../config/builtInAddOn');
const { errorBody } = require('../config/errorCodes');
const { utcDayKey } = require('../utils/utcDay');
const { CLIENT_FIELDS, addOnView, endAddOn } = require('./addOnOps');
const { versionOf } = require('./addOnChecked');
const { moveAway } = require('./addOnPictures');
const { logAudit, logger } = require('./audit');
const { connectionFilter } = require('./mcpOAuth');
const { createNotifications } = require('./notifications');
const { tForUsers } = require('./recipientLanguage');

const DAY_MS = 24 * 60 * 60 * 1000;
const REASON = Object.freeze({ min: 10, max: 300 });
// A popular add-on has many members, and each insert is one write.
const NOTIFY_AT_ONCE = 500;
// Where each of them finds the add-on: its builder among their own, a member among the connected ones.
const LINKS = Object.freeze({ builder: '/add-ons/build', member: '/settings#add-ons' });

const refusal = (status, { error, ...rest }) => ({ error: { status, message: error, ...rest } });
const liveKeys = (filter) => ({ ...filter, ...connectionFilter(API_AUDIENCE), revokedAt: null });

/** One figure for each add-on, by client id. */
const byClient = (rows) => new Map(rows.map(({ _id, ...figures }) => [_id, figures]));

/** How many members have each add-on connected, and when it last asked for one of them. */
const connections = async () => byClient(await ApiToken.aggregate([
  { $match: liveKeys({}) },
  { $group: { _id: { clientId: '$oauthClientId', user: '$user' }, lastUsedAt: { $max: '$lastUsedAt' } } },
  { $group: { _id: '$_id.clientId', members: { $sum: 1 }, lastUsedAt: { $max: '$lastUsedAt' } } },
]));

const usageSince = async (day) => byClient(await AddOnUsageDay.aggregate([
  { $match: { day: { $gte: day } } },
  { $group: { _id: '$clientId', checks: { $sum: '$checks' }, adds: { $sum: '$adds' }, newWines: { $sum: '$newWines' }, drinks: { $sum: '$drinks' }, changes: { $sum: '$changes' } } },
]));

/** The most different registry wines each add-on was shown in one day, as far back as that is kept. */
async function mostWinesInADay() {
  const rows = await RegistryReadDay.aggregate([
    { $match: { kind: 'addon' } },
    { $project: { readerKey: 1, wines: { $size: '$wines' } } },
    { $group: { _id: '$readerKey', wines: { $max: '$wines' } } },
  ]);
  return new Map(rows.map((row) => [row._id.replace(/^addon:/, ''), row.wines]));
}

/**
 * Every add-on, our own first and then the newest: what its builder registered, whose
 * it is, whether it is stopped, and how much it is used.
 * REST: GET /api/admin/add-ons?days=. Returns { days, addOns }.
 */
async function listForAdmin({ days }) {
  const [rows, clients, connected, usage, wines] = await Promise.all([
    AddOn.find().sort({ createdAt: -1 }).populate('owner', 'username email').lean(),
    OAuthClient.find({ audience: API_AUDIENCE }).select(CLIENT_FIELDS).lean(),
    connections(),
    usageSince(utcDayKey(new Date(Date.now() - (days - 1) * DAY_MS))),
    mostWinesInADay(),
  ]);
  const clientOf = new Map(clients.map((client) => [client.clientId, client]));
  const figures = ({ clientId }) => ({
    members: 0, lastUsedAt: null, ...connected.get(clientId),
    usage: { checks: 0, adds: 0, newWines: 0, drinks: 0, changes: 0, ...usage.get(clientId) },
    mostWinesInADay: wines.get(clientId) ?? null,
  });
  const own = clientOf.get(DEJA_BU.clientId);
  return {
    days,
    addOns: [
      ...(own ? [{ ...addOnView({ ...DEJA_BU, _id: null }, own), owner: null, builtIn: true, ...figures(DEJA_BU) }] : []),
      ...rows.map((addOn) => ({
        ...addOnView(addOn, clientOf.get(addOn.clientId)),
        version: versionOf(addOn, clientOf.get(addOn.clientId)), // what a yes is for (services/addOnCheck)
        owner: addOn.owner ? { username: addOn.owner.username, email: addOn.owner.email } : null,
        builtIn: false,
        ...figures(addOn),
      })),
    ],
  };
}

/**
 * Tell its builder, and everybody who has it connected. No caller waits for it, and it
 * never throws. `text` names the words in the server's locale file.
 */
async function tell(client, addOn, type, text, reason) {
  try {
    const members = (await ApiToken.distinct('user', liveKeys({ oauthClientId: client.clientId }))).map(String);
    const owner = addOn ? String(addOn.owner) : null;
    const people = [...new Set([...(owner ? [owner] : []), ...members])];
    for (let i = 0; i < people.length; i += NOTIFY_AT_ONCE) {
      const some = people.slice(i, i + NOTIFY_AT_ONCE);
      const tOf = await tForUsers(some);
      await createNotifications(some.map((userId) => {
        const t = tOf(userId);
        const who = userId === owner ? 'builder' : 'member';
        return {
          userId, type, link: LINKS[who],
          title: t(`notifications.addOns.${text}.title`),
          message: t(`notifications.addOns.${text}.${who}`, { name: client.clientName, reason }),
        };
      }));
    }
  } catch (err) {
    logger.warn({ err, clientId: client.clientId }, 'Not everybody was told that an add-on was stopped or started');
  }
}

/** The two rows of an add-on, or a 404. Our own has no AddOn row. */
async function findAddOn(clientId) {
  const [client, addOn] = await Promise.all([
    OAuthClient.findOne({ clientId, audience: API_AUDIENCE }).select(CLIENT_FIELDS).lean(),
    AddOn.findOne({ clientId }).lean(),
  ]);
  return { client, addOn };
}

// Our own has no AddOn row to name: its client row stands in, because an audit row
// without an ObjectId is lost.
const audited = ({ client, addOn }) => ({ type: 'addOn', id: addOn?._id || client._id });

/**
 * Stop an add-on. Its builder and the members who have it connected read the reason.
 * REST: POST /api/admin/add-ons/:clientId/stop { reason }. Returns { stopped } or a
 * refusal.
 */
async function stopAddOn({ req }, clientId, { reason: raw } = {}) {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason.length < REASON.min || reason.length > REASON.max) return refusal(400, errorBody('addon_stop_reason', REASON));
  const found = await findAddOn(clientId);
  if (!found.client) return refusal(404, errorBody('addon_not_found'));
  const stopped = { at: new Date(), reason };
  const { modifiedCount } = await OAuthClient.updateOne({ clientId, audience: API_AUDIENCE, stopped: null }, { $set: { stopped } });
  if (!modifiedCount) return refusal(409, errorBody('addon_stopped'));
  if (found.addOn) await moveAway(found.addOn._id);
  logAudit(req, 'addon.stopped', audited(found), { clientId, name: found.client.clientName, reason });
  tell(found.client, found.addOn, 'addon_stopped', 'stopped', reason);
  return { stopped };
}

/**
 * Let a stopped add-on work again, for everybody who still has it connected.
 * REST: POST /api/admin/add-ons/:clientId/start. Returns { stopped: null } or a refusal.
 */
async function startAddOn({ req }, clientId) {
  const found = await findAddOn(clientId);
  if (!found.client) return refusal(404, errorBody('addon_not_found'));
  const { modifiedCount } = await OAuthClient.updateOne({ clientId, audience: API_AUDIENCE, stopped: { $ne: null } }, { $unset: { stopped: 1 } });
  if (!modifiedCount) return refusal(409, errorBody('addon_not_stopped'));
  logAudit(req, 'addon.started', audited(found), { clientId, name: found.client.clientName });
  tell(found.client, found.addOn, 'addon_started', 'started');
  return { stopped: null };
}

/**
 * Remove an add-on for good, which frees its name. Only one that is stopped, so that
 * everybody has been told why, and one that was not removed completely; never our own.
 * REST: DELETE /api/admin/add-ons/:clientId. Returns { message } or a refusal.
 */
async function removeForGood({ req }, clientId) {
  const { client, addOn } = await findAddOn(clientId);
  if (!addOn) return refusal(404, errorBody('addon_not_found'));
  if (client && !client.stopped) return refusal(409, errorBody('addon_not_stopped'));
  const keysEnded = await endAddOn(addOn);
  logAudit(req, 'addon.removed', { type: 'addOn', id: addOn._id }, { name: addOn.name, clientId, keysEnded, byAdmin: true });
  return { message: 'Add-on removed' };
}

module.exports = { listForAdmin, stopAddOn, startAddOn, removeForGood, REASON };
