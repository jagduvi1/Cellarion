/**
 * Light maps — the ONE implementation behind REST /api/racks/:id/light-map
 * (routes/rackLightMap.js): which LEDs of a light controller sit behind which
 * place of a rack (models/RackLightMap), and the set-up steps that make one:
 * guess the rows from a few marked ones, and light one LED or one place of a
 * draft for a minute so it can be checked at the rack.
 *
 * Who may: every member of the rack's cellar reads its map. Only the owner of
 * a light controller sets up or removes a map with it, from a cellar they own
 * or edit, with the controller placed in that cellar. A map whose controller
 * has left the cellar, or whose maker may no longer edit it (placedHere),
 * lights nothing, and any owner or editor may remove or replace it. The maps
 * of a member who is removed go at once (removeMapsOfMember); a member made
 * a viewer keeps theirs, unlit.
 *
 * The browser never works out a place or an LED: the server builds the runs
 * from the rack's numbering (utils/rackLightRows) and lights a place of a
 * draft with the same sums a saved map uses (utils/lightMapping).
 *
 * Returns { error: { status, message, code?, …fields } } | { …result } like
 * lightControllerOps. `code` is set where the REST answer carries an error
 * code.
 */
const Rack = require('../models/Rack');
const Cellar = require('../models/Cellar');
const LightController = require('../models/LightController');
const RackLightMap = require('../models/RackLightMap');
const { getCellarRole } = require('../utils/cellarAccess');
const { isValidId } = require('../utils/validation');
const { getMaxPosition } = require('../utils/rackGeometry');
const { LIMITS } = require('../utils/lightFrames');
const { validateMap, suggestRows, ledsForPlace, indexPlaces, runExtent, isLedsPerPlace, MAX_NUDGE, MAX_SIZE_NUDGE } = require('../utils/lightMapping');
const { lightRows, rackShape, sameShape } = require('../utils/rackLightRows');
const { errorBody } = require('../config/errorCodes');
const { logAudit } = require('./audit');
const lightBus = require('./lightBus');

// A set-up step lights for a minute: long enough to walk to the rack, short
// enough that a forgotten one goes dark by itself.
const PROBE_TTL_S = 60;
// The slider's LED, and a place of the draft during the walk-through.
const PROBE_LED = Object.freeze({ color: 'FFFFFF', level: 60 });
const PROBE_PLACE = Object.freeze({ color: '00FF40', level: 60 });
const MAX_PROBE_COUNT = 10;
// The set-up asks "LEDs for each bottle" and starts at one.
const DEFAULT_LEDS_PER_PLACE = 1;
const COLOR_RE = /^[0-9a-fA-F]{6}$/;

const err = (status, message, extra = {}) => ({ error: { status, message, ...extra } });
// A refusal with a listed code (config/errorCodes.js), so the app can show it
// in the person's language.
const coded = (status, body) => {
  const { error, ...rest } = body;
  return err(status, error, rest);
};
const rackNotFound = () => coded(404, errorBody('rack_not_found'));
const notSupported = () => coded(409, errorBody('lights_rack_not_supported'));
const invalid = (problems) => coded(400, errorBody('lights_map_invalid', { problems }));
const notConnected = () => coded(409, errorBody('lights_controller_not_connected'));

const viaDetail = (via) => (via ? { via } : {});
const sameId = (a, b) => a != null && b != null && String(a) === String(b);
const isLed = (v) => Number.isInteger(v) && v >= 0 && v < LIMITS.leds;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const mayEdit = (role) => role === 'owner' || role === 'editor';

// What the screens show of each placed bottle: its wine's name and producer
// and its vintage, never the whole bottle.
const SLOT_WINES = {
  path: 'slots.bottle',
  select: 'wineDefinition pendingWineRequest vintage',
  options: { lean: true },
  populate: [
    { path: 'wineDefinition', select: 'name producer' },
    { path: 'pendingWineRequest', select: 'wineName producer' },
  ],
};

/**
 * The rack and the caller's role on its cellar. A rack in the trash, a
 * cellar in the trash and a cellar the caller is no member of read alike:
 * "rack not found", as on the other rack routes. `need: 'edit'` refuses a
 * member who only views.
 */
async function loadRack(userId, rackId, need) {
  if (!isValidId(rackId)) return rackNotFound();
  const rack = await Rack.findOne({ _id: rackId, deletedAt: null });
  if (!rack) return rackNotFound();
  const cellar = await Cellar.findOne({ _id: rack.cellar, deletedAt: null });
  const role = cellar ? getCellarRole(cellar, userId) : null;
  if (!role) return rackNotFound();
  if (need === 'edit' && !mayEdit(role)) return coded(403, errorBody('lights_map_edit_denied'));
  return { rack, cellar, role };
}

// The caller's own controller, placed in the rack's cellar.
async function ownControllerHere(userId, controllerId, rack) {
  const controller = isValidId(controllerId) ? await LightController.findOne({ _id: controllerId, user: userId }) : null;
  if (!controller) return coded(404, errorBody('lights_controller_not_found'));
  if (!sameId(controller.cellar, rack.cellar)) return coded(409, errorBody('lights_controller_not_here'));
  return { controller };
}

// Each strip's length as the device reported it, or null when it has
// reported none (then nothing is checked against a length).
function ledCountsOf(controller) {
  const outputs = controller.outputs || [];
  return outputs.length ? outputs.map((o) => o.leds) : null;
}

/**
 * The LEDs behind the places of a map on its controller's strips: a function
 * place → { output, first, count, behind }, or null for a place the map does
 * not name or one off the strip. The walk-through lights a draft's place with
 * it and a scene the places of a saved map (services/lightSceneOps), so a
 * place lights the same LEDs in both.
 */
function ledsOfMap(map, controller) {
  const index = indexPlaces(map);
  const counts = ledCountsOf(controller);
  return (place) => ledsForPlace(map, place, counts, index);
}

/**
 * A controller lights a cellar, and the cellar sees its name, only while it
 * is placed there by someone who may still set up lights in it. Losing the
 * cellar or edit rights detaches a member's controllers
 * (lightControllerOps.detachFromCellar); this holds where that did not run
 * too, so a leftover neither lights, nor blocks a map, nor names the device.
 * A map's controller is always its maker's own (ownControllerHere).
 * Callers: this file and services/lightSceneOps. Returns a boolean.
 */
function placedHere(controller, cellar) {
  return !!controller && !!cellar && sameId(controller.cellar, cellar._id)
    && mayEdit(getCellarRole(cellar, controller.user));
}

// A map made by someone else whose controller still lights this rack's
// cellar. A map whose controller has left the cellar lights nothing.
async function heldByAnother(map, rack, userId, cellar) {
  if (sameId(map.user, userId)) return false;
  const controller = await LightController.findById(map.controller).select('cellar user').lean();
  return placedHere(controller, cellar);
}

/**
 * What a draft says, checked for shape: { draft, problems }. The draft is
 * { controllerId, output, ledsPerPlace, rows: [{ row, ledFirst, ledLast }],
 * nudges: [{ place, by, size? }] }; rows not given are left out of the map, a
 * nudge that moves and widens nothing is dropped.
 */
function parseDraft(body, layout) {
  if (!isObject(body)) return { draft: null, problems: ['The map must be a JSON object'] };
  const problems = [];
  const rowCount = layout.rows.length;

  const output = body.output === undefined ? 0 : body.output;
  if (!(Number.isInteger(output) && output >= 0 && output < LIMITS.outputs)) problems.push(`output must be 0 to ${LIMITS.outputs - 1}`);

  const ledsPerPlace = body.ledsPerPlace === undefined ? DEFAULT_LEDS_PER_PLACE : body.ledsPerPlace;
  if (!isLedsPerPlace(ledsPerPlace)) problems.push('ledsPerPlace must be 1, 2, 3, 4 or null');

  const rows = [];
  if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > rowCount) {
    problems.push(`rows must list 1 to ${rowCount} rows`);
  } else {
    const seen = new Set();
    for (const r of body.rows) {
      if (!isObject(r) || !Number.isInteger(r.row) || r.row < 1 || r.row > rowCount || !isLed(r.ledFirst) || !isLed(r.ledLast)) {
        problems.push(`Each row is { row: 1 to ${rowCount}, ledFirst and ledLast: LED numbers 0 to ${LIMITS.leds - 1} }`);
        break;
      }
      if (seen.has(r.row)) { problems.push(`Row ${r.row} is given twice`); break; }
      seen.add(r.row);
      rows.push({ row: r.row, ledFirst: r.ledFirst, ledLast: r.ledLast });
    }
  }

  const nudges = [];
  const given = body.nudges === undefined ? [] : body.nudges;
  const placeCount = layout.rows.reduce((n, r) => n + r.places.length, 0);
  if (!Array.isArray(given) || given.length > placeCount) {
    problems.push(`nudges must be a list of at most ${placeCount}`);
  } else {
    const seen = new Set();
    for (const n of given) {
      const sizeOk = n && (n.size === undefined || (Number.isInteger(n.size) && Math.abs(n.size) <= MAX_SIZE_NUDGE));
      if (!isObject(n) || !Number.isInteger(n.place) || n.place < 1 || !Number.isInteger(n.by) || Math.abs(n.by) > MAX_NUDGE || !sizeOk) {
        problems.push(`Each nudge is { place, by: a whole number within ±${MAX_NUDGE}, size?: a whole number within ±${MAX_SIZE_NUDGE} }`);
        break;
      }
      if (seen.has(n.place)) { problems.push(`Place ${n.place} is nudged twice`); break; }
      seen.add(n.place);
      if (n.by !== 0 || n.size) nudges.push({ place: n.place, by: n.by, ...(n.size ? { size: n.size } : {}) });
    }
  }
  return { draft: { controllerId: body.controllerId, output, ledsPerPlace, rows, nudges }, problems };
}

/**
 * The map a draft makes on this rack: one run for each given row, its places
 * from the rack's numbering. Returns { map, rowOfRun }: the rack row each run
 * was built from, to word a refusal in rows.
 */
function buildMap(draft, layout) {
  const placesOf = new Map(layout.rows.map((r) => [r.row, r.places]));
  const rows = [...draft.rows].sort((a, b) => a.row - b.row);
  return {
    rowOfRun: rows.map((r) => r.row),
    map: {
      runs: rows.map((r) => ({
        output: draft.output,
        ledFirst: r.ledFirst,
        ledLast: r.ledLast,
        places: placesOf.get(r.row).map((place) => [place]),
      })),
      ledsPerPlace: draft.ledsPerPlace,
      nudges: draft.nudges,
    },
  };
}

/**
 * The refusal for a built map that does not fit the strip or the rack, worded
 * in the rack's rows for the problems a person can fix at the rack, or null
 * when it fits.
 */
function checkMap({ map, rowOfRun }, controller, rack) {
  const counts = ledCountsOf(controller);
  const output = map.runs[0] ? map.runs[0].output : 0;
  if (counts && output >= counts.length) {
    return invalid([`The controller has reported ${counts.length} strip(s), numbered from 0`]);
  }
  const problems = validateMap(map, { ledCounts: counts, maxPlace: getMaxPosition(rack) });
  if (!problems.length) return null;
  for (const p of problems) {
    const row = rowOfRun[p.run];
    switch (p.code) {
      case 'past_strip': return coded(400, errorBody('lights_map_past_strip', { row, count: p.leds }));
      case 'same_led':
      case 'too_dense': return coded(400, errorBody('lights_map_row_too_short', { row }));
      case 'overlap': return coded(400, errorBody('lights_map_rows_overlap', { row, otherRow: rowOfRun[p.other] }));
      default: break;
    }
  }
  return invalid(problems.map((p) => p.text));
}

/**
 * The refusal for a built map that uses LEDs another rack's map already uses
 * on the same controller and strip, or null. One controller may light
 * several racks (a strip that goes on from one rack into the next, or a strip
 * for each on one board), and a scene lights them all in one frame: a shared
 * LED would show two bottles as one. Only the maps the controller can light
 * count: those of live racks in the cellar it is placed in (the rack's, as
 * ownControllerHere checked). A map it left behind in another cellar lights
 * nothing, and the rack it names is not this cellar's to know.
 */
async function overlapsAnotherRack({ map, rowOfRun }, controller, rack) {
  const others = await RackLightMap.find({ controller: controller._id, cellar: controller.cellar, rack: { $ne: rack._id } })
    .select('rack runs ledsPerPlace').lean();
  if (!others.length) return null;
  const liveRacks = await Rack.find({ _id: { $in: others.map((m) => m.rack) }, cellar: controller.cellar, deletedAt: null }).select('name').lean();
  const nameOf = new Map(liveRacks.map((r) => [String(r._id), r.name]));
  for (const other of others) {
    if (!nameOf.has(String(other.rack))) continue;
    for (const [i, run] of map.runs.entries()) {
      const mine = runExtent(run);
      for (const theirs of other.runs) {
        if (theirs.output !== run.output) continue;
        const them = runExtent(theirs);
        if (mine.low <= them.high && them.low <= mine.high) {
          return coded(400, errorBody('lights_map_overlaps_rack', { row: rowOfRun[i], rack: nameOf.get(String(other.rack)) }));
        }
      }
    }
  }
  return null;
}

// A stored shape as the rack it describes, to read a saved map's runs in the
// rows they were saved in (rackLightRows.numberingConfig wrote its config).
function layoutOfShape(shape) {
  let typeConfig = {};
  try { typeConfig = shape.config ? JSON.parse(shape.config) : {}; } catch { return null; }
  return lightRows({ type: shape.type, rows: shape.rows, cols: shape.cols, isModular: shape.isModular, typeConfig });
}

/**
 * Whether a stored map may light its rack now: 'usable', or why not —
 * 'none' (no map), 'rack_gone' (the rack is in the trash or another one),
 * 'controller_away' (the controller is gone, or no longer placed in the
 * rack's cellar), 'stale' (the rack changed shape since the map was saved).
 * `controller` is the map's controller as read, or null. Callers: the
 * answer of getLightMap and saveLightMap, and services/lightSceneOps (only a
 * usable map lights a scene). Returns the state as a string.
 */
function mapState(map, rack, controller, cellar) {
  if (!map) return 'none';
  if (!rack || rack.deletedAt || !sameId(map.rack, rack._id)) return 'rack_gone';
  if (!sameId(cellar && cellar._id, rack.cellar) || !placedHere(controller, cellar) || !sameId(map.cellar, rack.cellar)) return 'controller_away';
  if (!sameShape(map.shape, rack)) return 'stale';
  return 'usable';
}

function bottleView(slot) {
  const b = slot.bottle;
  const wine = b.wineDefinition || null;
  const pending = b.pendingWineRequest || null;
  return {
    place: slot.position,
    id: b._id,
    name: (wine && wine.name) || (pending && pending.wineName) || '',
    producer: (wine && wine.producer) || (pending && pending.producer) || '',
    vintage: b.vintage || '',
  };
}

// The map's controller as the members of the rack's cellar see it. Its name
// and whether it is connected are the cellar's to see only while it is
// placed there (placedHere): a controller that left (its owner moved it, or
// lost the cellar or edit rights) is someone's device elsewhere, and reads
// as "away", nothing more.
function controllerView(controller, cellar, userId) {
  if (!controller) return null;
  const mine = sameId(controller.user, userId);
  if (!placedHere(controller, cellar)) return { id: controller._id, mine, here: false };
  return { id: controller._id, name: controller.name, connected: lightBus.isConnected(controller._id), mine, here: true };
}

// The answer of GET and PUT: the rack's rows of places with what Cellarion has
// in each, and the map as the set-up screen fills its table from it.
function answer(rack, cellar, map, controller, userId) {
  const layout = lightRows(rack);
  const state = mapState(map, rack, controller, cellar);
  let mapView = null;
  if (map) {
    const saved = layoutOfShape(map.shape);
    const rowOfPlace = new Map();
    for (const r of (saved ? saved.rows : [])) for (const p of r.places) rowOfPlace.set(p, r.row);
    mapView = {
      controller: controllerView(controller, cellar, userId),
      output: map.runs.length ? map.runs[0].output : 0,
      ledsPerPlace: map.ledsPerPlace ?? null,
      rows: map.runs
        .map((run) => ({ row: rowOfPlace.get(run.places[0] && run.places[0][0]), ledFirst: run.ledFirst, ledLast: run.ledLast }))
        .filter((r) => r.row !== undefined),
      nudges: (map.nudges || []).map((n) => ({ place: n.place, by: n.by, ...(n.size ? { size: n.size } : {}) })),
      updatedAt: map.updatedAt || null,
    };
  }
  return {
    rack: { id: rack._id, name: rack.name, type: rack.type || 'grid', rows: rack.rows, cols: rack.cols },
    supported: !!layout,
    layout,
    bottles: (rack.slots || []).filter((s) => s.bottle && s.bottle._id).map(bottleView),
    disabled: [...(rack.disabledPositions || [])],
    map: mapView,
    stale: !!map && !sameShape(map.shape, rack),
    usable: state === 'usable',
  };
}

/**
 * A rack's light map with what the set-up screen needs: the rack's rows of
 * places, the bottles in them, the map (or null), whether it is stale and
 * whether it lights anything. Any member of the rack's cellar; the map's
 * controller is named only while it is placed in that cellar.
 * REST: GET /api/racks/:id/light-map.
 */
async function getLightMap(_ctx, userId, rackId) {
  const at = await loadRack(userId, rackId, 'read');
  if (at.error) return at;
  const { rack, cellar } = at;
  await rack.populate(SLOT_WINES);
  const map = await RackLightMap.findOne({ rack: rack._id }).lean();
  const controller = map ? await LightController.findById(map.controller).select('name cellar user').lean() : null;
  return answer(rack, cellar, map, controller, userId);
}

/**
 * Save a rack's light map from a draft: { controllerId, output, rows:
 * [{ row, ledFirst, ledLast }], ledsPerPlace, nudges }. The server builds the
 * runs and their places from the rack's numbering, checks them against the
 * strips the controller reported and the rack's places, and stores them with
 * the rack's shape. Replaces the rack's map, unless another member's
 * controller still lights it.
 * REST: PUT /api/racks/:id/light-map. Returns what getLightMap returns.
 */
async function saveLightMap({ req, via }, userId, rackId, body) {
  const at = await loadRack(userId, rackId, 'edit');
  if (at.error) return at;
  const { rack, cellar } = at;
  const layout = lightRows(rack);
  if (!layout) return notSupported();
  const { draft, problems } = parseDraft(body, layout);
  if (problems.length) return invalid(problems);
  const own = await ownControllerHere(userId, draft.controllerId, rack);
  if (own.error) return own;
  const { controller } = own;

  const existing = await RackLightMap.findOne({ rack: rack._id }).select('user controller').lean();
  if (existing && await heldByAnother(existing, rack, userId, cellar)) return coded(403, errorBody('lights_map_not_yours'));

  const built = buildMap(draft, layout);
  const refused = checkMap(built, controller, rack) || await overlapsAnotherRack(built, controller, rack);
  if (refused) return refused;

  const saved = await RackLightMap.findOneAndUpdate(
    { rack: rack._id },
    {
      $set: {
        cellar: rack.cellar,
        controller: controller._id,
        user: controller.user,
        shape: rackShape(rack),
        runs: built.map.runs,
        ledsPerPlace: built.map.ledsPerPlace,
        nudges: built.map.nudges,
      },
    },
    { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true },
  );

  logAudit(req, 'lights.map.saved', { type: 'rack', id: rack._id, cellarId: rack.cellar }, {
    ...viaDetail(via),
    controller: controller._id,
    rows: built.rowOfRun.length,
    ledsPerPlace: built.map.ledsPerPlace,
    nudges: built.map.nudges.length,
    replaced: !!existing,
  });

  await rack.populate(SLOT_WINES);
  const view = typeof controller.toObject === 'function' ? controller.toObject() : controller;
  return answer(rack, cellar, saved.toObject(), view, userId);
}

/**
 * Remove a rack's light map: the owner of its controller, or any owner or
 * editor once that controller has left the cellar.
 * REST: DELETE /api/racks/:id/light-map. Returns { message }.
 */
async function removeLightMap({ req, via }, userId, rackId) {
  const at = await loadRack(userId, rackId, 'edit');
  if (at.error) return at;
  const { rack, cellar } = at;
  const map = await RackLightMap.findOne({ rack: rack._id }).select('user controller').lean();
  if (!map) return coded(404, errorBody('lights_map_not_found'));
  if (await heldByAnother(map, rack, userId, cellar)) return coded(403, errorBody('lights_map_not_yours'));
  await RackLightMap.deleteOne({ _id: map._id });
  logAudit(req, 'lights.map.removed', { type: 'rack', id: rack._id, cellarId: rack.cellar },
    { ...viaDetail(via), controller: map.controller });
  return { message: 'Light map removed' };
}

/**
 * Guess every row from a few marked ones: { controllerId, output?, marked:
 * [{ row, ledFirst, ledLast }] } with rows 1 and 2 marked, better also the
 * last. Changes nothing.
 * REST: POST /api/racks/:id/light-map/suggest. Returns { rows: [{ row,
 * ledFirst, ledLast, marked }], alternates, warnings: [{ code, text, … }] }.
 */
async function suggestLightRows(_ctx, userId, rackId, body) {
  const at = await loadRack(userId, rackId, 'edit');
  if (at.error) return at;
  const { rack } = at;
  const layout = lightRows(rack);
  if (!layout) return notSupported();
  const rowCount = layout.rows.length;

  const input = isObject(body) ? body : {};
  const output = input.output === undefined ? 0 : input.output;
  const problems = [];
  if (!(Number.isInteger(output) && output >= 0 && output < LIMITS.outputs)) problems.push(`output must be 0 to ${LIMITS.outputs - 1}`);
  const marked = [];
  if (!Array.isArray(input.marked) || input.marked.length > rowCount) {
    problems.push(`marked must list at most ${rowCount} rows`);
  } else {
    const seen = new Set();
    for (const m of input.marked) {
      if (!isObject(m) || !Number.isInteger(m.row) || m.row < 1 || m.row > rowCount || !isLed(m.ledFirst) || !isLed(m.ledLast) || seen.has(m.row)) {
        problems.push(`Each marked row is { row: 1 to ${rowCount}, once, ledFirst and ledLast: LED numbers }`);
        break;
      }
      seen.add(m.row);
      marked.push({ row: m.row, ledFirst: m.ledFirst, ledLast: m.ledLast });
    }
  }
  if (problems.length) return invalid(problems);

  const own = await ownControllerHere(userId, input.controllerId, rack);
  if (own.error) return own;
  const rows = new Set(marked.map((m) => m.row));
  if (!rows.has(1) || !rows.has(2)) return coded(400, errorBody('lights_suggest_needs_rows'));

  const result = suggestRows(marked, rowCount);
  const counts = ledCountsOf(own.controller);
  const length = counts && Number.isInteger(counts[output]) ? counts[output] : null;
  if (length !== null && result.rows.some((r) => Math.max(r.ledFirst, r.ledLast) >= length)) {
    result.warnings.push({ code: 'past_last_led', count: length, text: `Some rows would end past the last LED of the strip, which has ${length}` });
  }
  return result;
}

function show(controller, { color, level }, range) {
  const { frame, problems } = lightBus.setFrame(controller._id, {
    layers: [{ color, effect: 'steady', level, leds: [range] }],
    ttlS: PROBE_TTL_S,
  });
  // The ranges are checked above; a problem here is a bug.
  if (problems) throw new Error(`A set-up step broke the lights protocol: ${problems.join('; ')}`);
  return frame;
}

async function probeLed(rack, userId, body) {
  const output = body.output === undefined ? 0 : body.output;
  const count = body.count === undefined ? 1 : body.count;
  const color = body.color === undefined ? PROBE_LED.color : body.color;
  const problems = [];
  if (!(Number.isInteger(output) && output >= 0 && output < LIMITS.outputs)) problems.push(`output must be 0 to ${LIMITS.outputs - 1}`);
  if (!Number.isInteger(body.led) || body.led < 0) problems.push('led must be an LED number');
  if (!(Number.isInteger(count) && count >= 1 && count <= MAX_PROBE_COUNT)) problems.push(`count must be 1 to ${MAX_PROBE_COUNT}`);
  if (typeof color !== 'string' || !COLOR_RE.test(color)) problems.push('color must be six hex digits');
  if (problems.length) return invalid(problems);

  const own = await ownControllerHere(userId, body.controllerId, rack);
  if (own.error) return own;
  const { controller } = own;
  if (!lightBus.isConnected(controller._id)) return notConnected();
  const counts = ledCountsOf(controller);
  if (counts && output >= counts.length) return invalid([`The controller has reported ${counts.length} strip(s), numbered from 0`]);
  const length = counts ? counts[output] : LIMITS.leds;
  if (body.led >= length) return coded(400, errorBody('lights_probe_led_invalid', { max: length - 1 }));
  return { frame: show(controller, { ...PROBE_LED, color: color.toUpperCase() }, [output, body.led, Math.min(count, length - body.led)]) };
}

async function probePlace(rack, layout, userId, body) {
  const { draft, problems } = parseDraft(body.draft, layout);
  if (!Number.isInteger(body.place) || body.place < 1) problems.push('place must be a place number');
  if (problems.length) return invalid(problems);

  const own = await ownControllerHere(userId, draft.controllerId, rack);
  if (own.error) return own;
  const { controller } = own;
  if (!lightBus.isConnected(controller._id)) return notConnected();
  const built = buildMap(draft, layout);
  const refused = checkMap(built, controller, rack);
  if (refused) return refused;
  const leds = ledsOfMap(built.map, controller)(body.place);
  if (!leds) return coded(400, errorBody('lights_probe_place_not_mapped', { place: body.place }));
  const frame = show(controller, PROBE_PLACE, [leds.output, leds.first, leds.count]);
  return { frame, leds: { output: leds.output, first: leds.first, count: leds.count } };
}

/**
 * One set-up step, lit for a minute on a connected controller: one LED (the
 * slider: { controllerId, output?, led, count?, color? }) or one place of a
 * draft map (the walk-through: { draft: <the body of PUT>, place }). The
 * frame replaces what the controller showed; nothing is stored, so there is
 * no audit row.
 * REST: POST /api/racks/:id/light-map/probe. Returns { frame }, and for a
 * place { frame, leds: { output, first, count } }.
 */
async function probeLights(_ctx, userId, rackId, body) {
  const at = await loadRack(userId, rackId, 'edit');
  if (at.error) return at;
  const { rack } = at;
  const layout = lightRows(rack);
  if (!layout) return notSupported();
  if (!isObject(body)) return invalid(['The body must be a JSON object']);
  return body.draft !== undefined ? probePlace(rack, layout, userId, body) : probeLed(rack, userId, body);
}

/**
 * The maps lit by a controller that is being removed go with it, each with
 * its audit row. Caller: lightControllerOps.removeController. Returns how
 * many there were.
 */
async function removeMapsOfController({ req, via }, controllerId) {
  const maps = await RackLightMap.find({ controller: controllerId }).select('rack cellar').lean();
  await RackLightMap.deleteMany({ controller: controllerId });
  for (const map of maps) {
    logAudit(req, 'lights.map.removed', { type: 'rack', id: map.rack, cellarId: map.cellar },
      { ...viaDetail(via), controller: controllerId, reason: 'controller_removed' });
  }
  return maps.length;
}

/**
 * A member removed from a cellar: the light maps they made there go, each
 * with its audit row. A member made a viewer keeps theirs: they light nothing
 * and block no one while the member cannot edit (placedHere), and light
 * again if the member is made an editor and places the controller back.
 * Caller: lightControllerOps.detachFromCellar (REST DELETE
 * /api/cellars/:id/members/:userId). Returns how many there were.
 */
async function removeMapsOfMember({ req, via }, cellarId, userId) {
  const theirs = { cellar: cellarId, user: userId };
  const maps = await RackLightMap.find(theirs).select('rack cellar controller').lean();
  if (!maps.length) return 0;
  await RackLightMap.deleteMany({ _id: { $in: maps.map((m) => m._id) } });
  for (const map of maps) {
    logAudit(req, 'lights.map.removed', { type: 'rack', id: map.rack, cellarId: map.cellar },
      { ...viaDetail(via), controller: map.controller, reason: 'member_removed' });
  }
  return maps.length;
}

module.exports = {
  getLightMap,
  saveLightMap,
  removeLightMap,
  suggestLightRows,
  probeLights,
  removeMapsOfController,
  removeMapsOfMember,
  mapState,
  placedHere,
  ledsOfMap,
  PROBE_TTL_S,
};
