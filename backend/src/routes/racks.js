const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { idempotency, keepStatusOnly } = require('../middleware/idempotency');
const { requireCellarAccess } = require('../middleware/cellarAccess');
const { ROLE_LEVELS } = require('../middleware/bottleAccess');
const Rack = require('../models/Rack');
const { RACK_TYPES } = require('../models/Rack');
const Cellar = require('../models/Cellar');
const CellarLayout = require('../models/CellarLayout');
const { getCellarRole } = require('../utils/cellarAccess');
const {
  getMaxPosition, validateDoubleHeightRows, validateCabinetConfig, shelfOriginsProblem, modularTotalSlots,
  validateShelfOneAt, hasNumberedShelves,
} = require('../utils/rackGeometry');
const { validateWallConfig, wallNumbering, wallFillOrder } = require('../utils/wallGeometry');
const { rowWidths } = require('../utils/rackRows');
const { planWallRenumber, planCabinetRenumber, planRowsRenumber, renumberRack, renumberOpenedFromSlots } = require('../services/rackShapeEdit');
const { errorBody } = require('../config/errorCodes');
const {
  createGridRack, placeBottleInRack, clearRackSlot,
  ARRANGE_SLOT_POPULATE, usablePositionCount,
  buildAnnotatedEntries, validateArrangementTarget, applyArrangement,
  normalizeRackGroup, moveRackBottles,
} = require('../services/rackOps');
const { ARRANGE_STRATEGIES, ARRANGE_CORNERS, buildArrangePlan } = require('../utils/rackArrange');
const { isValidId, parseSlotPosition } = require('../utils/validation');
const { logAudit } = require('../services/audit');
const { classifyMaturity, buildProfileMap } = require('../utils/maturityUtils');
const { drunkRatingsForDisplay } = require('../services/drunkRatings');
const { WINE_LIST_SELECT } = require('../config/constants');

const router = express.Router();

// What a rack view needs of each placed bottle: the bottle, and its wine as
// the cellar list sends it (WINE_LIST_SELECT — never the AI profile, internal
// keys, the wine's creator or another user's label-scan evidence) with only the
// NAMES of its country, region and grapes. Whole populated documents would
// make a large cellar's rack response megabytes, most of it taxonomy
// descriptions, with every shared wine's scan evidence riding along.
// Lean: thousands of bottles as plain objects, while the rack itself stays a
// document, so schema defaults (zones, disabledPositions, …) still fill racks
// saved before those fields existed.
const SLOT_BOTTLES = {
  path: 'slots.bottle',
  options: { lean: true },
  populate: [
    {
      path: 'wineDefinition',
      select: WINE_LIST_SELECT,
      populate: [
        { path: 'country', select: 'name' },
        { path: 'region', select: 'name' },
        { path: 'grapes', select: 'name' },
      ],
    },
    { path: 'pendingWineRequest', select: 'wineName producer' },
  ],
};

const MAX_MODULES = 50;
// A modular rack's slots in total. Within the per-module bounds alone, 50
// modules of a 20×20 cube with 10×10 cells is two million slots — which the
// racks page, the print map and the room then draw, one by one, for every
// member of the cellar. The largest real cabinets are a
// few thousand.
const MAX_RACK_SLOTS = 10000;
// Mirrors the Rack schema's rows/cols bounds (models/Rack.js). Checked at the
// request boundary because geometry runs on the values BEFORE save() would
// reject them.
const MAX_RACK_DIM = 20;
const isRackDim = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_RACK_DIM;

// What is wrong with a modules list, as the 400's message, or null. One check
// for create and for every update that sends a list: an update of a rack that
// is already modular sends `modules` without `isModular`.
function modulesProblem(modules) {
  if (!Array.isArray(modules) || modules.length === 0) return 'Modular racks must have at least one module';
  if (modules.length > MAX_MODULES) return `Maximum ${MAX_MODULES} modules allowed per rack`;
  for (const m of modules) {
    if (!m || !m.type || !RACK_TYPES.includes(m.type)) return `Invalid module type: ${m?.type}`;
    // A wall is a rack of its own (its boxes are its modules); as a module it
    // would have no boxes and hold nothing.
    if (m.type === 'wall') return 'A wall cannot be a module of a modular rack';
    if ((m.rows !== undefined && !isRackDim(m.rows)) || (m.cols !== undefined && !isRackDim(m.cols))) {
      return `Module rows and cols must be whole numbers between 1 and ${MAX_RACK_DIM}`;
    }
  }
  if (modularTotalSlots(modules) > MAX_RACK_SLOTS) return `A rack can hold at most ${MAX_RACK_SLOTS} slots in total`;
  return null;
}

/**
 * Serialize rack doc(s) with what the rack views color by attached to every
 * populated slot bottle: its maturityStatus (same classification the cellar
 * list attaches per bottle) and, for a bottle the viewer has not rated, its
 * drunkRating (services/drunkRatings — only in a cellar the viewer owns), as
 * the cellar list's cards show them. Accepts a single rack or an array;
 * returns plain objects ready for res.json.
 */
async function withSlotDetails(rackOrRacks, viewerId) {
  const rackDocs = Array.isArray(rackOrRacks) ? rackOrRacks : [rackOrRacks];
  const bottles = rackDocs.flatMap(r => (r.slots || []).map(s => s.bottle).filter(Boolean));
  const [profileMap, drunkRatings] = await Promise.all([
    buildProfileMap(bottles),
    drunkRatingsForDisplay(viewerId, bottles, 'racks'),
  ]);
  const out = rackDocs.map(r => {
    const obj = typeof r.toObject === 'function' ? r.toObject() : r;
    for (const s of obj.slots || []) {
      if (s.bottle && s.bottle._id) {
        s.bottle.maturityStatus = classifyMaturity(s.bottle, profileMap) || null;
        const drunk = drunkRatings.get(String(s.bottle._id));
        if (drunk) s.bottle.drunkRating = drunk;
      }
    }
    return obj;
  });
  return Array.isArray(rackOrRacks) ? out : out[0];
}

// typeConfig.doubleHeightRows request validation lives in utils/rackGeometry
// (validateDoubleHeightRows) — shared with services/rackOps.createGridRack so
// the create path and the update route below can't drift.

// The stamp for a rack whose slots get new numbers now: always later than the
// one it carries, also inside the same millisecond, so a request that states
// the old stamp (expectRenumberedAt) can never match the new one.
const nextRenumberStamp = (rack) => new Date(Math.max(Date.now(), (rack.renumberedAt ? new Date(rack.renumberedAt).getTime() : 0) + 1));

// The routes under /:id reach the cellar through the rack, so they answer the
// way requireCellarAccess does: a missing or soft-deleted cellar, and a caller
// with no role on it, read exactly like a rack that does not exist (no
// existence oracle for rack ids; a deleted cellar's racks stay frozen until
// restore or purge). Only a member below minRole gets the 403, with the
// route's own message. Sends the refusal itself and returns null; otherwise
// returns the caller's role.
async function rackAccess(req, res, rack, minRole, deniedMessage) {
  const cellarDoc = await Cellar.findById(rack.cellar);
  const role = cellarDoc && !cellarDoc.deletedAt ? getCellarRole(cellarDoc, req.user.id) : null;
  if (!role) {
    res.status(404).json({ error: 'Rack not found' });
    return null;
  }
  if ((ROLE_LEVELS[role] || 0) < (ROLE_LEVELS[minRole] || 0)) {
    res.status(403).json({ error: deniedMessage });
    return null;
  }
  return role;
}

// The rack as the racks page draws it: every placed bottle with its wine and
// maturity. Every write the offline queue can send (place, move, clear —
// frontend utils/offlineOps queueableKind) answers a session through here, so
// the retry ledger keeps the status of such a write and never the drawing.
async function drawnRack(req, rack) {
  await rack.populate(SLOT_BOTTLES);
  keepStatusOnly(req);
  return { rack: await withSlotDetails(rack, req.user.id) };
}

// What a slot write answers. A session gets the drawn rack. An API token gets
// the summary form of GET /api/racks?summary=1 (slot bottle ids) and what the
// write did to the other bottle involved — the public contract
// (openapi/document.js PlaceResponse, UnplaceResponse), which the retry ledger
// keeps whole.
async function slotAnswer(req, rack, change) {
  if (req.apiToken) return { rack: rack.toObject(), ...change };
  return drawnRack(req, rack);
}

// GET /api/racks/nfc/:id  — resolve a rack ID to its cellar (for NFC tag redirect)
// Requires auth so only logged-in users can follow NFC links.
router.get('/nfc/:id', requireAuth, async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null }).select('cellar');
    if (!rack) return res.status(404).json({ error: 'Rack not found' });
    // Only members of the rack's cellar may resolve the tag — anyone else gets
    // the same 404 as a nonexistent rack, so this endpoint is not an existence
    // oracle for rack IDs or a rack→cellar linkage leak.
    const cellar = await Cellar.findById(rack.cellar).select('user members deletedAt');
    if (!cellar || cellar.deletedAt || !getCellarRole(cellar, req.user.id)) {
      return res.status(404).json({ error: 'Rack not found' });
    }
    // Check if rack is placed in the 3D room layout
    const layout = await CellarLayout.findOne({ cellar: rack.cellar }).lean();
    const inRoom = layout?.rackPlacements?.some(
      rp => rp.rack.toString() === rack._id.toString()
    ) || false;
    res.json({ cellarId: rack.cellar, rackId: rack._id, inRoom });
  } catch (err) {
    console.error('NFC rack lookup error:', err);
    res.status(500).json({ error: 'Failed to look up rack' });
  }
});

router.use(requireAuth);
// Writes sent with an Idempotency-Key (the offline queue) apply at most once;
// without the header nothing changes.
router.use(idempotency);

// GET /api/racks?cellar=:id  — list racks for a cellar (owner, editor, viewer)
// ?summary=1: each slot carries only its bottle id — the racks' names, shapes
// and what sits where, which is all the cellar page, the add-bottle "place
// them now?" offer and the import picker read. No bottles, wines or maturity.
router.get('/', requireCellarAccess('viewer'), async (req, res) => {
  try {
    // API tokens (Home Assistant and other integrations) read the summary
    // form only: an integration may poll, and the populated form loads every
    // placed bottle with its wine and drink window. The bottle details are one
    // GET /api/bottles/:id away, and the event stream says when to refetch.
    if (req.apiToken && req.query.summary !== '1') {
      return res.status(400).json({ error: 'API tokens read racks in summary form: add summary=1 (slot bottle ids; GET /api/bottles/:id has the details)' });
    }
    if (req.query.summary === '1') {
      const racks = await Rack.find({ cellar: req.cellar._id, deletedAt: null });
      return res.json({ racks: racks.map((r) => r.toObject()) });
    }

    const racks = await Rack.find({ cellar: req.cellar._id, deletedAt: null }).populate(SLOT_BOTTLES);

    res.json({ racks: await withSlotDetails(racks, req.user.id) });
  } catch (err) {
    console.error('Get racks error:', err);
    res.status(500).json({ error: 'Failed to get racks' });
  }
});

// POST /api/racks  — create a rack (owner or editor)
router.post('/', requireCellarAccess('editor'), async (req, res) => {
  try {
    const { name, rows, cols, type, typeConfig, isModular, modules, group, shelfOneAt } = req.body;
    if (!name) return res.status(400).json({ error: 'Rack name is required' });

    // Modular racks are a REST-only route path (no MCP twin to drift against;
    // the read tools treat them specially).
    if (isModular && modules) {
      const problem = modulesProblem(modules) || validateShelfOneAt(shelfOneAt, type, true);
      if (problem) return res.status(400).json({ error: problem });
      // Racks are owned by the cellar owner
      const rack = new Rack({
        cellar: req.cellar._id,
        user: req.cellar.user,
        name,
        group: normalizeRackGroup(group) ?? null,
        isModular: true,
        modules,
      });
      await rack.save();
      // cellarId so this rack appears in the cellar's audit page (which
      // filters on resource.cellarId).
      logAudit(req, 'rack.create', { type: 'rack', id: rack._id, cellarId: rack.cellar }, { name: rack.name });
      return res.status(201).json({ rack });
    }

    // Grid family: ONE shared implementation with the MCP create_rack tool —
    // type/typeConfig validation, ownership, duplicate-name 409 and the
    // rack.create audit all live in rackOps.createGridRack.
    const result = await createGridRack(req.cellar, { name, type, rows, cols, typeConfig, group, shelfOneAt }, req);
    if (result.error) return res.status(result.error.status).json({ error: result.error.message });
    res.status(201).json({ rack: result.rack });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ error: 'A rack with that name already exists in this cellar' });
    if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
    console.error('Create rack error:', err);
    res.status(500).json({ error: 'Failed to create rack' });
  }
});

// PUT /api/racks/:id  — update rack name, type, dimensions (owner or editor)
router.put('/:id', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify this rack'))) return;

    const { name, type, rows, cols, typeConfig, isModular, modules, rfidTag, zones, group, shelfOrigins, expectRenumberedAt, shelfOneAt } = req.body;

    // What the client based its request on, like the slot routes'
    // expectOccupant: the rack's renumberedAt as it read it (null when the
    // rack had none). A request that states it is held to it, before anything
    // else is looked at: a change made on a copy whose slot numbers have moved
    // since is refused, never applied to the new numbering. Not sent
    // (undefined) → not checked.
    if (expectRenumberedAt !== undefined) {
      const seen = expectRenumberedAt === null ? null : (typeof expectRenumberedAt === 'string' ? new Date(expectRenumberedAt).getTime() : NaN);
      if (Number.isNaN(seen)) return res.status(400).json({ error: 'expectRenumberedAt must be the renumberedAt of the rack as you read it (an ISO date), or null when it had none' });
      const stored = rack.renumberedAt ? new Date(rack.renumberedAt).getTime() : null;
      if (seen !== stored) return res.status(409).json(errorBody('rack_renumbered_since_read'));
    }

    // The checks below read it as sent and Mongoose stores it cast: only a
    // real boolean means the same to both.
    if (isModular !== undefined && typeof isModular !== 'boolean') {
      return res.status(400).json({ error: 'isModular must be true or false' });
    }

    // Validate zones if provided: bounded count, named, valid hex color,
    // integer positions, and no position in more than one zone.
    if (zones !== undefined) {
      if (!Array.isArray(zones) || zones.length > 12) {
        return res.status(400).json({ error: 'zones must be an array of at most 12 zones' });
      }
      const seenPositions = new Set();
      for (const z of zones) {
        if (!z || typeof z.name !== 'string' || !z.name.trim() || z.name.trim().length > 40) {
          return res.status(400).json({ error: 'Each zone needs a name (max 40 characters)' });
        }
        if (z.color != null && !/^#[0-9a-fA-F]{6}$/.test(z.color)) {
          return res.status(400).json({ error: 'Zone color must be a #rrggbb hex value' });
        }
        if (!Array.isArray(z.positions)) {
          return res.status(400).json({ error: 'Each zone needs a positions array' });
        }
        for (const p of z.positions) {
          if (!Number.isInteger(p) || p < 1) {
            return res.status(400).json({ error: 'Zone positions must be whole numbers ≥ 1' });
          }
          if (seenPositions.has(p)) {
            return res.status(400).json({ error: `Position ${p} is in more than one zone` });
          }
          seenPositions.add(p);
        }
      }
    }

    // A modules list is checked whenever one is sent for a rack that is, or is
    // becoming, modular: `isModular` need not be in the request. A list sent
    // for a rack that is not modular is checked too (only an empty one needs
    // none), and so is the stored list when `isModular` alone switches it on:
    // no list is ever stored or used unchecked.
    const willBeModular = isModular !== undefined ? !!isModular : !!rack.isModular;
    let modulesToCheck;
    if (modules !== undefined) {
      if (willBeModular || !Array.isArray(modules) || modules.length > 0) modulesToCheck = modules;
    } else if (willBeModular && !rack.isModular) {
      modulesToCheck = rack.modules;
    }
    if (modulesToCheck !== undefined) {
      const problem = modulesProblem(modulesToCheck);
      if (problem) return res.status(400).json({ error: problem });
    }
    if (!(modules !== undefined && willBeModular) && type && !RACK_TYPES.includes(type)) {
      return res.status(400).json({ error: `Invalid rack type. Must be one of: ${RACK_TYPES.join(', ')}` });
    }

    // Which shelf the app calls shelf 1: a label, no part of the shape, so it
    // is not in `shapeSent` below and gives no slot a new number.
    const shelfOneError = validateShelfOneAt(shelfOneAt, type !== undefined ? type : rack.type, willBeModular);
    if (shelfOneError) return res.status(400).json({ error: shelfOneError });

    // Dimensions are validated HERE, before any geometry runs on them. The
    // schema's min/max only fires at save(), but getMaxPosition() below runs
    // on the request's values first, and a rows of "1e308" in a per-row loop
    // would park the event loop for every tenant. The hex count is closed-form
    // (utils/rackGeometry); this keeps nonsense out of every other formula too.
    if ((rows !== undefined && !isRackDim(rows)) || (cols !== undefined && !isRackDim(cols))) {
      return res.status(400).json({ error: `rows and cols must be whole numbers between 1 and ${MAX_RACK_DIM}` });
    }

    // Validate double-height rows against the rack's effective (post-update)
    // type/rows — the request may change any subset of the three fields.
    if (typeConfig !== undefined && typeConfig !== null) {
      const dhrError = validateDoubleHeightRows(
        typeConfig,
        type !== undefined ? type : rack.type,
        rows !== undefined ? rows : rack.rows,
        isModular !== undefined ? isModular : rack.isModular
      );
      if (dhrError) return res.status(400).json({ error: dhrError });
      const cabError = validateCabinetConfig(
        typeConfig,
        type !== undefined ? type : rack.type,
        rows !== undefined ? rows : rack.rows,
        isModular !== undefined ? isModular : rack.isModular,
        cols !== undefined ? cols : rack.cols
      );
      if (cabError) return res.status(400).json({ error: cabError });
    }
    // A cabinet's shelf lists must keep matching its shape: changing rows or
    // switching to cabinet without a fresh shelfRows is rejected, and so is a
    // cols narrower than a stored per-shelf width (a cols-only PUT must not
    // leave a cabinet no later edit could save). Only when the SHAPE is in the
    // request — a rename, group, zone or NFC edit must never trip over a
    // stored list. `isModular` is part of the shape: switched on or off, the
    // stored type and typeConfig start or stop counting.
    if (type !== undefined || rows !== undefined || cols !== undefined || typeConfig !== undefined || isModular !== undefined) {
      const effType = type !== undefined ? type : rack.type;
      const effRows = rows !== undefined ? rows : rack.rows;
      const effModular = isModular !== undefined ? isModular : rack.isModular;
      const effConfig = typeConfig !== undefined ? typeConfig : rack.typeConfig;
      const effCols = cols !== undefined ? cols : rack.cols;
      if (!effModular && effType === 'cabinet') {
        const cabError = validateCabinetConfig(effConfig || {}, effType, effRows, false, effCols)
          || (Array.isArray(effConfig?.shelfRows) ? null : 'shelfRows is required for a cabinet rack');
        if (cabError) return res.status(400).json({ error: cabError });
      }
      // A wall's boxes must fit the wall it will be, and no other type keeps
      // a boxes list: switching away from a wall needs the new type's own
      // typeConfig.
      const wallError = validateWallConfig(effConfig || {}, effType, effRows, effCols, effModular);
      if (wallError) return res.status(400).json({ error: wallError });
    }

    const numbered = (rack.slots || []).length > 0 || (rack.disabledPositions || []).length > 0
      || (rack.zones || []).some((z) => (z.positions || []).length > 0);

    // A wall is numbered box after box (utils/wallGeometry). An edit of a wall
    // in use is planned here, before the shape changes, so that every bottle
    // keeps its box; and a rack in use cannot become a wall or stop being
    // one, because its numbers would mean other places.
    const shapeSent = type !== undefined || rows !== undefined || cols !== undefined || typeConfig !== undefined;
    const wasWall = !rack.isModular && rack.type === 'wall';
    const willBeWall = !willBeModular && (type !== undefined ? type : rack.type) === 'wall';
    let wallPlan = null;
    // Whatever in the request makes it so: the type, or the modular switch.
    if (wasWall !== willBeWall && numbered) {
      return res.status(400).json({ error: 'A rack that holds bottles, zones or switched-off slots cannot change to or from a wall. Empty it first.' });
    }
    const numberingBefore = wasWall ? wallNumbering(rack.rows, rack.cols, rack.typeConfig) : null;
    if (shapeSent && wasWall && willBeWall) {
      const after = {
        rows: rows !== undefined ? rows : rack.rows,
        cols: cols !== undefined ? cols : rack.cols,
        typeConfig: typeConfig !== undefined ? typeConfig : rack.typeConfig,
      };
      wallPlan = await planWallRenumber(rack, after);
      if (wallPlan.error) return res.status(400).json({ error: wallPlan.error });
      // Zones sent along would be in the old numbering or in the new, and
      // nothing in the request says which.
      const renumbers = wallNumbering(after.rows, after.cols, after.typeConfig) !== numberingBefore;
      if (zones !== undefined && renumbers) {
        return res.status(400).json({ error: 'This change gives slots of the wall new numbers. Send the zones in a request of their own, before or after it.' });
      }
    }

    // A cabinet is numbered shelf after shelf, row after row (utils
    // /rackGeometry cabinetPosition), so a change to one shelf renumbers
    // every slot after it. An edit of a cabinet that stays a cabinet is
    // planned here, before the shape changes: every bottle, switched-off slot
    // and zone member keeps its shelf, its row and its place in the row, and
    // an edit that would leave a bottle without a place is refused.
    // `shelfOrigins` says which shelf each new shelf was, for an edit that
    // adds, removes or reorders shelves.
    const wasCabinet = !rack.isModular && rack.type === 'cabinet';
    const willBeCabinet = !willBeModular && (type !== undefined ? type : rack.type) === 'cabinet';
    let cabinetPlan = null;
    // Any other rack with plain rows takes the same list for a change of its
    // rows alone: which row each new row was. Without the list, rows come and
    // go at the bottom, where no slot gets a new number.
    const rowsAlone = rows !== undefined && typeConfig === undefined && !willBeModular
      && (type === undefined || type === rack.type) && (cols === undefined || cols === rack.cols);
    const isRowsEdit = Array.isArray(shelfOrigins) && rowsAlone && rowWidths(rack) !== null;
    let rowsPlan = null;
    if (shelfOrigins !== undefined && shelfOrigins !== null && !(shapeSent && wasCabinet && willBeCabinet) && !isRowsEdit) {
      return res.status(400).json({ error: 'shelfOrigins goes with a change of the shelves of a cabinet rack (rows, cols or typeConfig), or of the rows alone of a grid, shelf, hex or stack rack' });
    }
    // shelfOrigins counts the shelves as the rack is NOW, so the same request
    // sent twice (a retry after a lost answer) would move the shelves twice.
    // The precondition above is what makes the second one a 409.
    if (shelfOrigins !== undefined && shelfOrigins !== null && expectRenumberedAt === undefined) {
      return res.status(400).json({ error: 'shelfOrigins needs expectRenumberedAt: the renumberedAt of the rack as you read it (null when it had none)' });
    }
    if (shapeSent && wasCabinet && willBeCabinet) {
      const after = {
        rows: rows !== undefined ? rows : rack.rows,
        cols: cols !== undefined ? cols : rack.cols,
        typeConfig: typeConfig !== undefined ? typeConfig : rack.typeConfig,
      };
      const originsError = shelfOriginsProblem(shelfOrigins, rack.rows, after.rows);
      if (originsError) return res.status(400).json({ error: originsError });
      const origins = Array.isArray(shelfOrigins) ? shelfOrigins.map((n) => (n === null ? null : n - 1)) : undefined;
      cabinetPlan = await planCabinetRenumber(rack, after, origins);
      if (cabinetPlan.lost) {
        const { count, shelves, outside } = cabinetPlan.lost;
        // A bottle at a position the cabinet does not have is on no shelf to name.
        if (count === 0) {
          return res.status(400).json({ error: `Cannot change the shelves: ${outside} bottle(s) sit in a position this cabinet does not have. Take them out of the rack first.` });
        }
        return res.status(400).json(errorBody('cabinet_edit_bottles_without_place', { count, shelves: shelves.join(', ') }));
      }
      // New numbers are only given on the word of a client that says which
      // numbering it read. A page that sends the whole shape with every save,
      // a rename included, would otherwise put the shape it once read back
      // over a newer one, and the bottles would be renumbered to it.
      if (cabinetPlan.renumbers && expectRenumberedAt === undefined) {
        return res.status(400).json({ error: 'This change gives slots of the cabinet new numbers, so it needs expectRenumberedAt: the renumberedAt of the rack as you read it (null when it had none). In the app: reload the page, then make the change again.' });
      }
      // As for a wall: zones sent along could be in either numbering.
      if (zones !== undefined && cabinetPlan.renumbers) {
        return res.status(400).json({ error: 'This change gives slots of the cabinet new numbers. Send the zones in a request of their own, before or after it.' });
      }
    }

    if (isRowsEdit) {
      const originsError = shelfOriginsProblem(shelfOrigins, rack.rows, rows);
      if (originsError) return res.status(400).json({ error: originsError });
      rowsPlan = await planRowsRenumber(rack, rows, shelfOrigins.map((n) => (n === null ? null : n - 1)));
      if (rowsPlan.widths) return res.status(400).json({ error: 'The rows of this rack are wide and narrow in turn. Add or remove rows at the end where the others keep their width.' });
      if (rowsPlan.lost) return res.status(400).json(errorBody('rack_rows_hold_bottles', { count: rowsPlan.lost }));
      if (zones !== undefined && rowsPlan.renumbers) {
        return res.status(400).json({ error: 'This change gives slots of the rack new numbers. Send the zones in a request of their own, before or after it.' });
      }
    }

    // A shape edit renumbers slots; keep both sides for the audit row below.
    const shapeOf = (r) => ({ type: r.type, rows: r.rows, cols: r.cols, typeConfig: r.typeConfig ? JSON.parse(JSON.stringify(r.typeConfig)) : null });
    const shapeBefore = shapeOf(rack);
    const shelfOneBefore = rack.shelfOneAt;

    if (name !== undefined) rack.name = name;
    // '' or null clears the group (ungrouped); absent leaves it alone.
    if (group !== undefined) {
      // A non-string group is a client bug, not a request to un-group.
      if (group !== null && typeof group !== 'string') return res.status(400).json({ error: 'group must be a string' });
      rack.group = normalizeRackGroup(group);
    }
    if (isModular !== undefined) rack.isModular = isModular;
    if (modules !== undefined) rack.modules = modules;
    if (type !== undefined) rack.type = type;
    if (rows !== undefined) rack.rows = rows;
    if (cols !== undefined) rack.cols = cols;
    if (typeConfig !== undefined) rack.typeConfig = typeConfig;
    if (shelfOneAt !== undefined) rack.shelfOneAt = shelfOneAt;
    // A rack that becomes another type has no numbered shelves to keep it for.
    else if (rack.shelfOneAt && !hasNumberedShelves(rack)) rack.shelfOneAt = undefined;
    // Unlink must $unset the field, not store null: the unique sparse index on
    // rfidTag still indexes explicit nulls, so two unlinked racks anywhere in
    // the DB would collide with E11000.
    if (rfidTag !== undefined) rack.rfidTag = rfidTag || undefined;
    if (zones !== undefined) {
      rack.zones = zones.map(z => ({
        name: z.name.trim(),
        color: z.color || undefined,
        positions: [...new Set(z.positions)].sort((a, b) => a - b),
      }));
    }

    if (wallPlan) {
      renumberRack(rack, wallPlan, { zonesSent: zones !== undefined });
      if (wallNumbering(rack.rows, rack.cols, rack.typeConfig) !== numberingBefore) rack.renumberedAt = nextRenumberStamp(rack);
    }
    if (cabinetPlan) {
      renumberRack(rack, cabinetPlan, { zonesSent: zones !== undefined });
      if (cabinetPlan.renumbers) rack.renumberedAt = nextRenumberStamp(rack);
    }

    if (rowsPlan) {
      renumberRack(rack, rowsPlan, { zonesSent: zones !== undefined });
      if (rowsPlan.renumbers) rack.renumberedAt = nextRenumberStamp(rack);
    }

    // Validate that existing slots still fit within new dimensions
    const newMax = getMaxPosition(rack);
    const outOfBounds = rack.slots.filter(s => s.position > newMax);
    if (outOfBounds.length > 0) {
      return res.status(400).json({
        error: `Cannot resize: ${outOfBounds.length} bottle(s) are in positions that would be removed. Clear them first.`
      });
    }

    // Silently drop disabled positions beyond the new maximum — they address
    // cells that no longer exist after the resize.
    if ((rack.disabledPositions || []).some(p => p > newMax)) {
      rack.disabledPositions = rack.disabledPositions.filter(p => p <= newMax);
    }

    // Same for zone positions — a resize just shrinks the zones.
    for (const z of rack.zones || []) {
      if (z.positions.some(p => p > newMax)) {
        z.positions = z.positions.filter(p => p <= newMax);
      }
    }

    await rack.save();
    const plan = wallPlan || cabinetPlan || rowsPlan;
    if (plan) await renumberOpenedFromSlots(rack, plan);

    // The audit row is written before the answer is built: the change is
    // stored, whatever happens to the answer.
    // cellarId so the update shows on the cellar's audit page like rack.create.
    const shapeAfter = shapeOf(rack);
    // Only a change of shape is recorded as one. The two hex flags have a
    // schema default that a loaded rack carries and a typeConfig set from a
    // request does not (until the rack is loaded again), and the order of an
    // object's keys says nothing: neither makes a rename a change of shape.
    const sorted = (v) => {
      if (Array.isArray(v)) return v.map(sorted);
      if (!v || typeof v !== 'object') return v;
      return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
    };
    const shapeKey = (s) => JSON.stringify(sorted({
      ...s,
      typeConfig: s.typeConfig && { ...s.typeConfig, hexFlip: !!s.typeConfig.hexFlip, hexEqualRows: !!s.typeConfig.hexEqualRows },
    }));
    const shapeChanged = shapeKey(shapeBefore) !== shapeKey(shapeAfter);
    logAudit(req, 'rack.update', { type: 'rack', id: rack._id, cellarId: rack.cellar }, {
      name: rack.name,
      group: rack.group || null,
      ...(shapeChanged ? { shape: { from: shapeBefore, to: shapeAfter } } : {}),
      ...(rack.shelfOneAt !== shelfOneBefore ? { shelfOneAt: { from: shelfOneBefore || null, to: rack.shelfOneAt || null } } : {}),
      // Which shelf or row each one was: where two are alike,
      // the only trace that they changed places.
      ...((cabinetPlan || rowsPlan) && Array.isArray(shelfOrigins) ? { shelfOrigins } : {}),
    });
    await rack.populate(SLOT_BOTTLES);
    res.json({ rack: await withSlotDetails(rack, req.user.id) });
  } catch (err) {
    if (err.code === 11000) {
      // Two unique indexes can throw here — report the right conflict.
      const isTagConflict = err.keyPattern?.rfidTag || /rfidTag/.test(err.message || '');
      return res.status(409).json({
        error: isTagConflict
          ? 'That NFC tag is already linked to another rack. Unlink it there first.'
          : 'A rack with that name already exists in this cellar'
      });
    }
    if (err.name === 'VersionError') {
      return res.status(409).json({ error: 'This rack was modified by another request. Please refresh and try again.' });
    }
    if (err.name === 'ValidationError') return res.status(400).json({ error: err.message });
    console.error('Update rack error:', err);
    res.status(500).json({ error: 'Failed to update rack' });
  }
});

// DELETE /api/racks/:id  — soft-delete a rack (owner only); data retained 30 days
router.delete('/:id', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'owner', 'Only the cellar owner can delete racks'))) return;

    // Clear all bottle slot assignments before soft-deleting
    if (rack.slots.length > 0) {
      rack.slots = [];
    }

    // Free the NFC tag: the unique rfidTag index has no deletedAt filter, so
    // a tag left on a soft-deleted rack would block linking it to any new
    // rack until the retention purge. (Restoring the cellar therefore brings
    // the rack back without its tag — re-link via NFC settings.)
    rack.rfidTag = undefined;

    rack.deletedAt = new Date();
    await rack.save();

    // Remove this rack from the cellar room layout (if present)
    await CellarLayout.updateOne(
      { cellar: rack.cellar },
      { $pull: { rackPlacements: { rack: rack._id } } }
    );

    logAudit(req, 'rack.delete', { type: 'rack', id: rack._id, cellarId: rack.cellar });
    res.json({ message: 'Rack deleted' });
  } catch (err) {
    console.error('Delete rack error:', err);
    res.status(500).json({ error: 'Failed to delete rack' });
  }
});

// Offline-queue preconditions: a write queued offline carries what the
// user saw when they made it — the occupant of each slot it touches (a bottle
// id, or null for an empty slot). If the rack has changed since (a partner
// placed a bottle there meanwhile), the write is refused with 409 instead of
// silently displacing that bottle. Not sent (undefined) → not checked: every
// live client is unaffected.
const SLOT_CHANGED = { error: 'This slot has changed since — check the rack and try again.', code: 'slot_changed' };
function slotChanged(rack, position, expected) {
  if (expected === undefined) return false;
  const slot = rack.slots.find((s) => s.position === position);
  const actual = slot && slot.bottle ? String(slot.bottle) : null;
  // Ids compare as text; a stored id prints in lower case.
  return actual !== (expected ? String(expected).toLowerCase() : null);
}

// PUT /api/racks/:id/slots/:position  — assign a bottle to a slot (owner or editor)
router.put('/:id/slots/:position', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const position = parseSlotPosition(req.params.position);
    if (position === null) return res.status(400).json({ error: 'Invalid position' });
    const { bottleId } = req.body;
    if (!isValidId(bottleId)) return res.status(400).json({ error: 'Valid bottleId required' });

    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify rack slots'))) return;
    if (slotChanged(rack, position, req.body.expectOccupant)) return res.status(409).json(SLOT_CHANGED);

    // Placement invariants + slot write are shared with the MCP place tool.
    const result = await placeBottleInRack(rack, position, bottleId, req);
    if (result.error) return res.status(result.error.status).json({ error: result.error.message });

    res.json(await slotAnswer(req, rack, { displaced: result.displaced }));
  } catch (err) {
    console.error('Assign slot error:', err);
    res.status(500).json({ error: 'Failed to assign slot' });
  }
});

// POST /api/racks/:id/slots/:position/move  — move a bottle to another slot
// in the same rack (owner or editor). Body: { toPosition }. If the target
// slot is occupied the two bottles swap. One save() under the rack's
// optimistic-concurrency guard, so the move/swap is atomic.
router.post('/:id/slots/:position/move', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const from = parseInt(req.params.position, 10);
    const to = parseInt(req.body?.toPosition, 10);
    if (isNaN(from) || isNaN(to)) return res.status(400).json({ error: 'Invalid position' });
    if (from === to) return res.status(400).json({ error: 'Source and target are the same slot' });

    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify rack slots'))) return;

    const maxPos = getMaxPosition(rack);
    if (from < 1 || from > maxPos || to < 1 || to > maxPos) {
      return res.status(400).json({ error: `Position must be 1–${maxPos}` });
    }
    // Only the target needs the disabled check — an occupied source slot
    // that was later disabled must still be allowed to move its bottle out.
    if ((rack.disabledPositions || []).includes(to)) {
      return res.status(400).json({ error: 'This slot is disabled' });
    }

    if (slotChanged(rack, from, req.body?.expectFrom) || slotChanged(rack, to, req.body?.expectTo)) {
      return res.status(409).json(SLOT_CHANGED);
    }
    const fromSlot = rack.slots.find(s => s.position === from);
    if (!fromSlot) return res.status(400).json({ error: 'Source slot is empty' });
    const toSlot = rack.slots.find(s => s.position === to);

    fromSlot.position = to;
    if (toSlot) toSlot.position = from; // occupied target → swap
    await rack.save();

    logAudit(req, 'rack.slot_move', { type: 'rack', id: rack._id, cellarId: rack.cellar }, { from, to, swapped: !!toSlot });
    res.json(await drawnRack(req, rack));
  } catch (err) {
    if (err.name === 'VersionError') {
      return res.status(409).json({ error: 'This rack was modified by another request. Please refresh and try again.' });
    }
    console.error('Move slot error:', err);
    res.status(500).json({ error: 'Failed to move bottle' });
  }
});

// POST /api/racks/:id/move-bottles — move this rack's bottles into another
// rack of the same cellar, keeping their order (services/rackOps.
// moveRackBottles): they fill the other rack's free slots from the first one
// on; when it has less room, the first ones by position move and the rest
// stay. Owner or editor. Body: { toRackId }.
// Response: { moved, left, moves: [{ bottleId, from, to }] }
router.post('/:id/move-bottles', async (req, res) => {
  try {
    const { toRackId } = req.body || {};
    if (!isValidId(req.params.id) || !isValidId(toRackId)) return res.status(400).json({ error: 'Invalid ID' });
    const source = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    // The target is looked up IN the source's cellar: a rack elsewhere reads
    // exactly like one that does not exist, so the answer cannot be used to
    // probe for other people's rack ids.
    const target = source ? await Rack.findOne({ _id: toRackId, cellar: source.cellar, deletedAt: null }) : null;
    if (!source || !target) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, source, 'editor', 'Not authorized to modify rack slots'))) return;

    const result = await moveRackBottles(source, target, req);
    if (result.error) {
      const { status, message, code, unplaced } = result.error;
      return res.status(status).json({ error: message, ...(code ? { code } : {}), ...(unplaced ? { unplaced } : {}) });
    }
    res.json(result);
  } catch (err) {
    console.error('Move rack bottles error:', err);
    res.status(500).json({ error: 'Failed to move the bottles' });
  }
});

// ── Auto-arrange (one engine, two surfaces) ─────────────────────────────────
// The SAME decision engine + atomic apply the MCP auto_arrange tool uses
// (utils/rackArrange + rackOps.buildAnnotatedEntries/applyArrangement), so the
// web Arrange modal and an AI caller can never drift. The web contract is
// stateless: preview returns the full plan; apply takes it back and re-checks
// EVERYTHING server-side — `before` must equal the rack's current occupancy
// (staleness guard) and `target` must be a pure permutation of the current
// bottles (validateArrangementTarget), so a hand-crafted request can reorder
// but never inject, clone, or drop a bottle. Undo is the same apply endpoint
// with target/before swapped — restoring the previous layout IS an arrangement.

// POST /api/racks/:id/arrange/preview — body { strategy, positionOrder?, corner? }.
// positionOrder is the client's geometric fill order (corner picker); the
// server treats it as a priority list of positions, defaulting to ascending.
// A wall is the exception: bottles in a pile lie on one another, so its
// order is worked out here from `corner` (wallGeometry.wallFillOrder, the
// same as MCP auto_arrange) and a positionOrder sent for it is not used.
router.post('/:id/arrange/preview', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const strategy = req.body?.strategy || 'maturity';
    if (!ARRANGE_STRATEGIES.includes(strategy)) {
      return res.status(400).json({ error: `Invalid strategy. Must be one of: ${ARRANGE_STRATEGIES.join(', ')}` });
    }

    // The same load as MCP auto_arrange, so both surfaces plan alike.
    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null }).populate(ARRANGE_SLOT_POPULATE);
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify rack slots'))) return;

    const maxPos = getMaxPosition(rack);
    const isWall = !rack.isModular && rack.type === 'wall';
    const corner = req.body?.corner === undefined ? 'top-left' : req.body.corner;
    if (!ARRANGE_CORNERS.includes(corner)) {
      return res.status(400).json({ error: `Invalid corner. Must be one of: ${ARRANGE_CORNERS.join(', ')}` });
    }
    let positionOrder;
    if (!isWall && req.body?.positionOrder !== undefined) {
      const order = req.body.positionOrder;
      const valid = Array.isArray(order) && order.length <= maxPos * 2 &&
        order.every((p) => Number.isInteger(p) && p >= 1 && p <= maxPos) &&
        new Set(order).size === order.length;
      if (!valid) return res.status(400).json({ error: 'positionOrder must be unique integer positions within the rack' });
      positionOrder = order;
    }

    const entries = await buildAnnotatedEntries(rack);
    if (entries.length === 0) {
      return res.json({ strategy, bottlesTotal: 0, changes: [], target: [], before: [] });
    }
    if (isWall) {
      positionOrder = wallFillOrder(rack.rows, rack.cols, rack.typeConfig, {
        count: entries.length, disabled: rack.disabledPositions || [], corner,
      });
    }
    const usableCount = usablePositionCount(rack, positionOrder);
    if (entries.length > usableCount) {
      return res.status(409).json({ error: `This rack holds ${entries.length} bottles but only ${usableCount} usable positions — free up or re-enable slots first.` });
    }

    const { target, changes } = buildArrangePlan(entries, maxPos, rack.disabledPositions || [], strategy, positionOrder);
    const before = entries
      .map((e) => ({ position: e.position, bottleId: String(e.bottle._id) }))
      .sort((a, b) => a.position - b.position);
    res.json({
      strategy,
      bottlesTotal: entries.length,
      changes: changes.map((c) => ({
        from: c.from,
        to: c.to,
        bottleId: String(c.bottle._id),
        name: c.bottle?.wineDefinition?.name || '',
        vintage: c.bottle?.vintage || '',
      })),
      target,
      before,
    });
  } catch (err) {
    console.error('Arrange preview error:', err);
    res.status(500).json({ error: 'Failed to compute the arrangement' });
  }
});

// POST /api/racks/:id/arrange/apply — body { target, before } (from preview,
// or swapped for undo). One atomic save; 409 when the rack changed since.
router.post('/:id/arrange/apply', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const { target, before } = req.body || {};
    const MAX_ENTRIES = MAX_RACK_SLOTS; // one entry per bottle; bounds the body work
    if (!Array.isArray(target) || !Array.isArray(before) || target.length > MAX_ENTRIES || before.length > MAX_ENTRIES) {
      return res.status(400).json({ error: 'target and before arrays are required' });
    }

    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify rack slots'))) return;

    // Staleness guard: the rack must hold EXACTLY the occupancy the plan was
    // computed from — any placement, removal or move since = recompute.
    const current = (rack.slots || [])
      .filter((s) => s.bottle)
      .map((s) => ({ position: s.position, bottleId: String(s.bottle) }))
      .sort((a, b) => a.position - b.position);
    const sortedBefore = [...before]
      .map((t) => ({ position: t?.position, bottleId: String(t?.bottleId || '') }))
      .sort((a, b) => a.position - b.position);
    const unchanged = current.length === sortedBefore.length &&
      current.every((s, i) => s.position === sortedBefore[i].position && s.bottleId === sortedBefore[i].bottleId);
    if (!unchanged) {
      return res.status(409).json({ error: 'The rack has changed since this plan was computed — reopen the organizer.' });
    }

    const valid = validateArrangementTarget(rack, target);
    if (valid.error) return res.status(valid.error.status).json({ error: valid.error.message });

    const applied = await applyArrangement(rack, target, req, { via: 'web', moved: target.length });
    if (applied.error) return res.status(applied.error.status).json({ error: applied.error.message });

    await rack.populate(SLOT_BOTTLES);
    res.json({ rack: await withSlotDetails(rack, req.user.id) });
  } catch (err) {
    console.error('Arrange apply error:', err);
    res.status(500).json({ error: 'Failed to apply the arrangement' });
  }
});

// DELETE /api/racks/:id/slots/:position  — clear a slot (owner or editor)
router.delete('/:id/slots/:position', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const position = parseSlotPosition(req.params.position);
    if (position === null) return res.status(400).json({ error: 'Invalid position' });

    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify rack slots'))) return;

    // ?expect=<bottleId> — the bottle the user saw in the slot (offline queue).
    if (req.query.expect !== undefined && slotChanged(rack, position, String(req.query.expect))) {
      return res.status(409).json(SLOT_CHANGED);
    }
    const result = await clearRackSlot(rack, position, req);
    if (result.error) return res.status(result.error.status).json({ error: result.error.message });

    res.json(await slotAnswer(req, rack, { removed: result.cleared }));
  } catch (err) {
    console.error('Clear slot error:', err);
    res.status(500).json({ error: 'Failed to clear slot' });
  }
});

// POST /api/racks/:id/slots/:position/disable  — mark a slot as unusable (owner or editor)
router.post('/:id/slots/:position/disable', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const position = parseInt(req.params.position, 10);
    if (isNaN(position)) return res.status(400).json({ error: 'Invalid position' });

    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify rack slots'))) return;

    const maxPos = getMaxPosition(rack);
    if (position < 1 || position > maxPos) {
      return res.status(400).json({ error: `Position must be 1–${maxPos}` });
    }

    if (rack.slots.some(s => s.position === position)) {
      return res.status(409).json({ error: 'This slot is occupied. Clear the slot first.' });
    }

    // $addToSet semantics — no duplicates
    if (!rack.disabledPositions.includes(position)) {
      rack.disabledPositions.push(position);
      await rack.save();
    }

    await rack.populate(SLOT_BOTTLES);

    logAudit(req, 'rack.slot_disable', { type: 'rack', id: rack._id, cellarId: rack.cellar });
    res.json({ rack: await withSlotDetails(rack, req.user.id) });
  } catch (err) {
    if (err.name === 'VersionError') {
      return res.status(409).json({ error: 'This rack was modified by another request. Please refresh and try again.' });
    }
    console.error('Disable slot error:', err);
    res.status(500).json({ error: 'Failed to disable slot' });
  }
});

// DELETE /api/racks/:id/slots/:position/disable  — make a disabled slot usable again (owner or editor)
router.delete('/:id/slots/:position/disable', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ error: 'Invalid ID' });
    const position = parseInt(req.params.position, 10);
    if (isNaN(position)) return res.status(400).json({ error: 'Invalid position' });

    const rack = await Rack.findOne({ _id: req.params.id, deletedAt: null });
    if (!rack) return res.status(404).json({ error: 'Rack not found' });

    if (!(await rackAccess(req, res, rack, 'editor', 'Not authorized to modify rack slots'))) return;

    if (rack.disabledPositions.includes(position)) {
      rack.disabledPositions = rack.disabledPositions.filter(p => p !== position);
      await rack.save();
    }

    await rack.populate(SLOT_BOTTLES);

    logAudit(req, 'rack.slot_enable', { type: 'rack', id: rack._id, cellarId: rack.cellar });
    res.json({ rack: await withSlotDetails(rack, req.user.id) });
  } catch (err) {
    if (err.name === 'VersionError') {
      return res.status(409).json({ error: 'This rack was modified by another request. Please refresh and try again.' });
    }
    console.error('Enable slot error:', err);
    res.status(500).json({ error: 'Failed to enable slot' });
  }
});

module.exports = router;
