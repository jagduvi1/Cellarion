/**
 * Light controllers — the ONE implementation behind REST /api/lights/controllers
 * (routes/lights.js). A controller is a device that shows light in a cellar
 * (models/LightController); adding one mints its lights-scoped API token, and
 * removing it ends that token. What a controller shows, and whether it is
 * connected, lives in memory (services/lightBus).
 *
 * Returns { error: { status, message, code?, …fields } } | { …result } like
 * wishlistOps. `code` is set where the REST answer carries an error code.
 */
const LightController = require('../models/LightController');
const ApiToken = require('../models/ApiToken');
const Cellar = require('../models/Cellar');
const User = require('../models/User');
const { getCellarRole } = require('../utils/cellarAccess');
const { isValidId } = require('../utils/validation');
const { stripHtml } = require('../utils/sanitize');
const { noPasswordError } = require('../utils/staffAccount');
const { errorBody } = require('../config/errorCodes');
const { logAudit, logger } = require('./audit');
const eventBus = require('./eventBus');
const lightBus = require('./lightBus');
const { removeMapsOfController, removeMapsOfMember } = require('./lightMapOps');

const { MAX_CONTROLLERS_PER_USER, NAME_MAX } = LightController;

// The test pattern: the first LEDs of each strip pulse green for half a
// minute, long enough to walk to the rack and look.
const TEST_PATTERN = Object.freeze({ color: '00FF40', leds: 3, ttlS: 30 });

const err = (status, message, extra = {}) => ({ error: { status, message, ...extra } });
// A refusal with a listed code (config/errorCodes.js), so the app can show it
// in the person's language.
const coded = (status, body) => {
  const { error, ...rest } = body;
  return err(status, error, rest);
};
const nameInvalid = () => coded(400, errorBody('lights_controller_name_invalid', { max: NAME_MAX }));
const cellarNotFound = () => coded(400, errorBody('lights_cellar_not_found'));
const notFound = () => coded(404, errorBody('lights_controller_not_found'));
const limitReached = () => coded(400, errorBody('lights_controller_limit', { max: MAX_CONTROLLERS_PER_USER }));

function parseName(raw) {
  const name = typeof raw === 'string' ? stripHtml(raw).trim() : '';
  return name && name.length <= NAME_MAX ? name : null;
}

// A populated cellar that was soft-deleted reads as "not placed": nothing
// else treats a deleted cellar as live, so the list must not either.
function cellarRef(cellar) {
  if (!cellar) return null;
  if (cellar.name !== undefined) return cellar.deletedAt ? null : { id: cellar._id, name: cellar.name };
  return { id: cellar }; // an id that was not populated
}

function controllerView(controller, cellar = controller.cellar) {
  return {
    id: controller._id,
    name: controller.name,
    cellar: cellarRef(cellar),
    firmware: controller.firmware || '',
    outputs: (controller.outputs || []).map((o) => ({ leds: o.leds, kind: o.kind })),
    budgetMa: controller.budgetMa ?? null,
    lastSeenAt: controller.lastSeenAt ?? null,
    lastRssi: controller.lastRssi ?? null,
    // A stream is open right now (services/lightBus).
    connected: lightBus.isConnected(controller._id),
    createdAt: controller.createdAt,
  };
}

// A controller may be placed in a live cellar its owner owns or edits.
async function assignableCellar(cellarId, userId) {
  if (!isValidId(cellarId)) return null;
  const cellar = await Cellar.findOne({ _id: cellarId, deletedAt: null });
  const role = cellar && getCellarRole(cellar, userId);
  return role === 'owner' || role === 'editor' ? cellar : null;
}

const findOwn = (userId, id) => (isValidId(id)
  ? LightController.findOne({ _id: id, user: userId }).populate('cellar', 'name deletedAt')
  : null);

const viaDetail = (via) => (via ? { via } : {});

// A controller left a cellar: the scene light of that cellar goes out with it
// (services/lightSceneOps); a set-up step or the test pattern runs out by
// itself.
function endSceneLight(controllerId) {
  lightBus.clearSource(controllerId, 'base');
  lightBus.clearSource(controllerId, 'highlight');
}

/**
 * The user's light controllers, newest first, with the cap.
 * REST: GET /api/lights/controllers. Returns { controllers, maxControllers }.
 */
async function listControllers(userId) {
  const controllers = await LightController.find({ user: userId })
    .sort({ createdAt: -1 })
    .populate('cellar', 'name deletedAt');
  return { controllers: controllers.map((c) => controllerView(c)), maxControllers: MAX_CONTROLLERS_PER_USER };
}

/**
 * Add a controller and mint its lights-scoped token. The account password is
 * confirmed first, as for any durable credential (routes/tokens.js).
 * REST: POST /api/lights/controllers. Returns { controller, token }: the raw
 * token, which is never readable again.
 */
async function createController({ req, via }, userId, { name, cellarId, password } = {}) {
  const controllerName = parseName(name);
  if (!controllerName) return nameInvalid();
  if (!password || typeof password !== 'string') return coded(400, errorBody('password_confirmation_required'));

  const user = await User.findById(userId);
  if (!user) return err(404, 'User not found');
  // An account without a password has nothing to confirm with, and is told
  // what holds for it (noPasswordError), as in routes/tokens.js.
  if (!user.password) {
    logAudit(req, 'lights.controller.create_failed', { type: 'user', id: user._id }, { ...viaDetail(via), reason: 'no_password' });
    return err(403, noPasswordError(user, 'This account signs in with Google and has no password yet. Set one first (Settings → Set a password), then add the controller.'), { code: 'no_password' });
  }
  if (!(await user.comparePassword(password))) {
    logAudit(req, 'lights.controller.create_failed', { type: 'user', id: user._id }, { ...viaDetail(via), reason: 'incorrect_password' });
    // 403, never 401: the session is fine, and the app answers a 401 by
    // refreshing the session and sending the request again.
    return coded(403, errorBody('password_incorrect'));
  }

  if (await LightController.countDocuments({ user: userId }) >= MAX_CONTROLLERS_PER_USER) return limitReached();

  let cellar = null;
  if (cellarId) {
    cellar = await assignableCellar(cellarId, userId);
    if (!cellar) return cellarNotFound();
  }

  const rawToken = ApiToken.generateToken();
  const token = await ApiToken.create({
    user: userId,
    name: `Light controller: ${controllerName}`.slice(0, 100),
    tokenHash: ApiToken.hashToken(rawToken),
    scopes: ['lights'],
  });

  let controller;
  try {
    controller = await LightController.create({
      user: userId,
      cellar: cellar ? cellar._id : null,
      name: controllerName,
      token: token._id,
    });
  } catch (error) {
    // A token whose controller was never saved would be a live credential
    // that belongs to nothing.
    await ApiToken.deleteOne({ _id: token._id })
      .catch((cleanupError) => logger.warn({ err: cleanupError, tokenId: token._id }, 'Could not remove the token of a light controller that was not saved'));
    throw error;
  }

  // Requests sent at once all counted before any was saved (the password
  // check is slow), so count again now that this one is. Past the cap it
  // goes again, its token first (a credential that belongs to nothing is the
  // worse leftover), and the cap is answered. Two that race exactly may both
  // go; none is ever kept past the cap.
  if (await LightController.countDocuments({ user: userId }) > MAX_CONTROLLERS_PER_USER) {
    await ApiToken.deleteOne({ _id: token._id });
    await LightController.deleteOne({ _id: controller._id });
    return limitReached();
  }

  logAudit(req, 'lights.controller.created', { type: 'lightController', id: controller._id },
    { ...viaDetail(via), name: controller.name, cellar: cellar ? cellar._id : null, tokenId: token._id });

  return { controller: controllerView(controller, cellar), token: rawToken };
}

/**
 * Rename a controller, place it in a cellar or take it out of one
 * (cellarId null or '').
 * REST: PUT /api/lights/controllers/:id. Returns { controller }.
 */
async function updateController({ req, via }, userId, id, { name, cellarId } = {}) {
  const controller = await findOwn(userId, id);
  if (!controller) return notFound();
  let cellar = controller.cellar;

  if (name !== undefined) {
    const controllerName = parseName(name);
    if (!controllerName) return nameInvalid();
    controller.name = controllerName;
  }
  const placedIn = controller.cellar ? String(controller.cellar._id || controller.cellar) : null;
  if (cellarId !== undefined) {
    if (cellarId === null || cellarId === '') {
      cellar = null;
    } else {
      cellar = await assignableCellar(cellarId, userId);
      if (!cellar) return cellarNotFound();
    }
    controller.cellar = cellar ? cellar._id : null;
  }

  await controller.save();
  if (placedIn !== (cellar ? String(cellar._id) : null)) endSceneLight(controller._id);
  const view = controllerView(controller, cellar);
  logAudit(req, 'lights.controller.updated', { type: 'lightController', id: controller._id },
    { ...viaDetail(via), name: controller.name, cellar: view.cellar ? view.cellar.id : null });
  return { controller: view };
}

/**
 * Remove a controller: its token stops working at once, any open stream that
 * token holds is closed, and the light maps it lit go with it
 * (lightMapOps.removeMapsOfController, which audits each).
 * REST: DELETE /api/lights/controllers/:id. Returns { message }.
 */
async function removeController({ req, via }, userId, id) {
  const controller = await findOwn(userId, id);
  if (!controller) return notFound();

  await ApiToken.updateOne({ _id: controller.token }, { $set: { revokedAt: new Date() } });
  eventBus.dropToken(controller.token);
  lightBus.dropController(controller._id);
  await removeMapsOfController({ req, via }, controller._id);
  await controller.deleteOne();

  logAudit(req, 'lights.controller.deleted', { type: 'lightController', id: controller._id }, { ...viaDetail(via), name: controller.name });
  return { message: 'Light controller removed' };
}

/**
 * A member may no longer place controllers in a cellar: their controllers
 * placed there leave it and go dark, each with its audit row. Nothing of
 * their devices stays visible or lit in the cellar. `removed` (they left the
 * cellar) also removes the light maps they made there
 * (lightMapOps.removeMapsOfMember, which audits each); a member made a viewer
 * keeps theirs, unlit (lightMapOps.placedHere), for when they edit again.
 * REST: PUT (made a viewer) and DELETE (removed)
 * /api/cellars/:id/members/:userId (routes/cellarMembers.js); there is no
 * MCP twin. Returns { controllers, maps }: how many of each.
 */
async function detachFromCellar({ req, via }, cellarId, userId, { removed = true } = {}) {
  const theirs = { cellar: cellarId, user: userId };
  const placed = await LightController.find(theirs).select('_id').lean();
  if (placed.length) {
    await LightController.updateMany({ ...theirs, _id: { $in: placed.map((c) => c._id) } }, { $set: { cellar: null } });
    for (const controller of placed) {
      endSceneLight(controller._id);
      // No name: the row's actor is usually the cellar's owner, and the
      // device is the member's.
      logAudit(req, 'lights.controller.updated', { type: 'lightController', id: controller._id },
        { ...viaDetail(via), cellar: null, reason: removed ? 'member_removed' : 'member_made_viewer' });
    }
  }
  const maps = removed ? await removeMapsOfMember({ req, via }, cellarId, userId) : 0;
  return { controllers: placed.length, maps };
}

// Every strip the controller reported; the first one when it has reported
// none yet (a device may connect before it sends its status). A strip shorter
// than the pattern lights what it has.
function testPatternLayers(outputs) {
  const strips = outputs && outputs.length ? outputs : [{ leds: TEST_PATTERN.leds }];
  return [{
    color: TEST_PATTERN.color,
    effect: 'pulse',
    level: 100,
    leds: strips.map((strip, output) => [output, 0, Math.min(TEST_PATTERN.leds, strip.leds || TEST_PATTERN.leds)]),
  }];
}

/**
 * Show the test pattern on a connected controller: the first three LEDs of
 * each strip pulse green for 30 seconds. A frame is not stored data, so
 * there is no audit row.
 * REST: POST /api/lights/controllers/:id/test. Returns { frame }: what was sent.
 */
async function testController(_ctx, userId, id) {
  const controller = await findOwn(userId, id);
  if (!controller) return notFound();
  if (!lightBus.isConnected(controller._id)) return coded(409, errorBody('lights_controller_not_connected'));
  const { frame, problems } = lightBus.setFrame(controller._id, { layers: testPatternLayers(controller.outputs), ttlS: TEST_PATTERN.ttlS });
  // The pattern keeps to the protocol by construction; a problem here is a bug.
  if (problems) throw new Error(`The test pattern broke the lights protocol: ${problems.join('; ')}`);
  return { frame };
}

module.exports = { listControllers, createController, updateController, removeController, detachFromCellar, testController };
