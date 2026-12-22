/**
 * Cellar lights: scenes — the ONE implementation behind REST
 * GET /api/cellars/:id/lights and POST /api/cellars/:id/lights/scene
 * (routes/cellarLights.js) and the MCP tools get_cellar_lights,
 * light_bottles, light_cellar, light_places and turn_off_lights
 * (mcp/tools/lights.js).
 *
 * A scene is what someone asked a cellar's lights to show:
 *   locate — these bottles pulse, bright: the HIGHLIGHT layer, 3 minutes;
 *   lens   — every placed bottle of the cellar, or only the ones named (what
 *            the rack search found), in its colour in one of the four
 *            "Color by" views, dim: the BASE layer, 5 minutes;
 *   place  — places, not bottles: where a bottle is about to go (an empty
 *            slot, a white pulse; up to twelve, a full case) or up to six
 *            moves, each the place a bottle leaves (steady) and the place it
 *            goes to (pulsing) in one hue, so the two ends can be told from
 *            the other moves'. A place is
 *            named by its rack and position, so it lights whatever the
 *            database holds there (the screen may have moved on before the
 *            shelf did): the HIGHLIGHT layer, 3 minutes;
 *   zone   — every place of one zone of a rack, filled or empty, in the
 *            zone's own colour, dim: the BASE layer (it takes the rack
 *            view's place), 5 minutes;
 *   off    — ends one layer, or both.
 * Each layer of a cellar holds one scene, and the newest request wins. The
 * server works out every colour and LED: the light maps say where a bottle's
 * place is (services/lightMapOps; only a usable map lights), the palette
 * what colour it is (config/lightPalette), and each light controller of the
 * cellar gets its own frame (services/lightBus sources `base` and
 * `highlight`, under a set-up step).
 *
 * A scene lives in this process's memory only, for each cellar, and ends
 * with its time. It is not stored data: nothing of it is in the data export,
 * and it writes no audit row (a rack view is sent again on every change of
 * the rack search, which would flood the log). A scene follows the cellar:
 * when a bottle, a rack or a light map of the cellar changes
 * (services/audit onCellarChange), the scene is worked out again within
 * about a second, with the time it had left, so a bottle taken out of its
 * rack goes dark.
 *
 * Who may: every member of the cellar, viewers too. Owners and editors set
 * up controllers and maps; everyone may light.
 *
 * Returns { error: { status, message, code?, …fields } } | { …result } like
 * lightMapOps.
 */
const mongoose = require('mongoose');
const Cellar = require('../models/Cellar');
const Rack = require('../models/Rack');
const Bottle = require('../models/Bottle');
const LightController = require('../models/LightController');
const RackLightMap = require('../models/RackLightMap');
const { getCellarRole } = require('../utils/cellarAccess');
const { isValidId } = require('../utils/validation');
const { toNormalized } = require('../utils/ratingUtils');
const { drunkRatingsFor } = require('./drunkRatings');
const { classifyMaturity, buildProfileMap } = require('../utils/maturityUtils');
const { mergeRanges } = require('../utils/lightFrames');
const { NOT_IN_CELLAR_STATUSES } = require('../config/constants');
const { LENSES, MAX_MOVES, MAX_PAIRED_MOVES, moveStyle, typeTone, maturityTone, ageTone, ratingTone, ledStyle, zoneStyle } = require('../config/lightPalette');
const { errorBody } = require('../config/errorCodes');
const { mapState, ledsOfMap, placedHere } = require('./lightMapOps');
const { logger, onCellarChange } = require('./audit');
const lightBus = require('./lightBus');

// How long a scene lights: finding a bottle three minutes, a rack view or a
// zone five.
const SCENE_TTL_S = Object.freeze({ locate: 180, place: 180, lens: 300, zone: 300 });
const LAYER_OF = Object.freeze({ locate: 'highlight', place: 'highlight', lens: 'base', zone: 'base' });
const LAYERS = Object.freeze(['base', 'highlight']);
const MAX_SCENE_BOTTLES = 500;
// The cellars one lightBottles call may light: each is a scene worked out on
// its own, so a call over every cellar of a member of many stays bounded.
const MAX_SCENE_CELLARS = 20;
// A zone is named by its name (models/Rack zoneSchema, at most 40 characters).
const ZONE_NAME_MAX = 40;
// A change in the cellar lights its scene again after this long, once for
// all the changes in between (a racking session is many).
const FOLLOW_DELAY_MS = 1000;
// The LED ranges each layer may take of a frame's 1,024 (utils/lightFrames
// LIMITS.ranges), so a rack view, a found bottle and a set-up step always fit
// together. A place is at most one range.
const MAX_PLACES = Object.freeze({ base: 768, highlight: 192 });

// Why a bottle named in a scene is not lit.
const REASON = Object.freeze({
  notInCellar: 'not_in_cellar', // no such bottle here, or drunk, gone or still on order
  notInRack: 'not_in_rack',
  rackWithoutLights: 'rack_without_lights', // no map, or its controller left the cellar
  mapStale: 'map_stale', // the rack changed since its lights were set up
  placeWithoutLight: 'place_without_light', // a place the map holds no LED for
  controllerAway: 'controller_away', // the controller is not connected now
  frameFull: 'frame_full', // more places than one frame may light
  failed: 'failed', // lightBottles only: lighting its cellar failed (logged)
});

const err = (status, message, extra = {}) => ({ error: { status, message, ...extra } });
const coded = (status, body) => {
  const { error, ...rest } = body;
  return err(status, error, rest);
};
const cellarNotFound = () => coded(404, errorBody('cellar_not_found'));
const invalid = (problems) => coded(400, errorBody('lights_scene_invalid', { problems }));

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sameId = (a, b) => a != null && b != null && String(a) === String(b);
// One spelling for an id, whatever form it came in (isValidId also takes a
// 12-character string).
const idKey = (id) => String(new mongoose.Types.ObjectId(String(id)));
const secondsLeft = (scene, now = Date.now()) => Math.max(0, Math.ceil((scene.until - now) / 1000));

// ── The scenes in memory ─────────────────────────────────────────────────
// cellarId → { base, highlight: scene | null, seq: { base, highlight },
// follow: { timer, running, again } }. A scene is { scene, lens, bottles
// (ids, or null for every placed bottle), rack and zone (a zone's), until,
// controllers: the ids it lit, timer }. `seq` counts the requests for each
// layer, so an answer a
// newer request overtook is not shown.
const cellars = new Map();

function stateOf(cellarId) {
  let state = cellars.get(cellarId);
  if (!state) {
    state = { base: null, highlight: null, seq: { base: 0, highlight: 0 }, follow: { timer: null, running: false, again: false } };
    cellars.set(cellarId, state);
  }
  return state;
}

function liveScene(state, layer, now = Date.now()) {
  const scene = state && state[layer];
  return scene && scene.until > now ? scene : null;
}

function forgetIfIdle(cellarId) {
  const state = cellars.get(cellarId);
  if (state && !state.base && !state.highlight && !state.follow.timer && !state.follow.running) cellars.delete(cellarId);
}

// The scene's own end: the lights end by themselves (their frame has the
// same time); this forgets the scene.
function scheduleEnd(cellarId, state, layer, scene) {
  clearTimeout(scene.timer);
  scene.timer = setTimeout(() => {
    if (state[layer] === scene) state[layer] = null;
    forgetIfIdle(cellarId);
  }, Math.max(0, scene.until - Date.now()));
  scene.timer.unref?.();
}

// ── What a request says ──────────────────────────────────────────────────

// A place is { rack, position }, the position a whole number from 1.
const parseSpot = (v) => (isObject(v) && isValidId(v.rack) && Number.isInteger(v.position) && v.position >= 1
  ? { rack: idKey(v.rack), position: v.position }
  : null);

/**
 * A place scene's moves, checked: [{ from: spot | null, to: spot }]. A slot is
 * one LED and so one colour: it may be named once in all.
 */
function parsePlace(body) {
  const { moves } = body;
  const shape = `moves must be a list of 1 to ${MAX_MOVES} { to: { rack, position }, from?: { rack, position } }: a rack id and a position from 1`;
  if (!Array.isArray(moves) || !moves.length || moves.length > MAX_MOVES) return { spec: null, problems: [shape] };
  if (moves.filter((m) => isObject(m) && m.from !== undefined).length > MAX_PAIRED_MOVES) {
    return { spec: null, problems: [`at most ${MAX_PAIRED_MOVES} moves may name a from: each has a colour of its own`] };
  }
  const seen = new Set();
  const out = [];
  for (const m of moves) {
    const to = isObject(m) ? parseSpot(m.to) : null;
    const from = isObject(m) && m.from !== undefined ? parseSpot(m.from) : null;
    if (!to || (isObject(m) && m.from !== undefined && !from)) return { spec: null, problems: [shape] };
    for (const spot of [from, to]) {
      if (!spot) continue;
      const key = `${spot.rack}:${spot.position}`;
      if (seen.has(key)) {
        return { spec: null, problems: ['a place may be named once: it is one LED, one colour (light a move that needs it in a step of its own)'] };
      }
      seen.add(key);
    }
    out.push({ from, to });
  }
  return { spec: { scene: 'place', lens: null, bottles: null, moves: out }, problems: [] };
}

/** The scene a request asks for, checked: { spec, problems }. */
function parseScene(body) {
  if (!isObject(body)) return { spec: null, problems: ['The scene must be a JSON object'] };
  const { scene } = body;
  if (scene === 'off') {
    if (body.layer !== undefined && !LAYERS.includes(body.layer)) return { spec: null, problems: ['layer must be highlight or base'] };
    return { spec: { scene, layers: body.layer ? [body.layer] : [...LAYERS] }, problems: [] };
  }
  if (scene === 'zone') {
    const problems = [];
    if (!isValidId(body.rack)) problems.push('rack must be a rack id');
    const name = typeof body.zone === 'string' ? body.zone.trim() : '';
    if (!name || name.length > ZONE_NAME_MAX) problems.push(`zone must be the name of a zone of the rack, at most ${ZONE_NAME_MAX} characters`);
    if (problems.length) return { spec: null, problems };
    return { spec: { scene, lens: null, bottles: null, rack: idKey(body.rack), zone: name }, problems };
  }
  if (scene === 'place') return parsePlace(body);
  if (scene !== 'locate' && scene !== 'lens') return { spec: null, problems: ['scene must be locate, place, lens, zone or off'] };

  const problems = [];
  let bottles = null;
  if (body.bottles !== undefined) {
    if (!Array.isArray(body.bottles) || body.bottles.length > MAX_SCENE_BOTTLES) {
      problems.push(`bottles must be a list of at most ${MAX_SCENE_BOTTLES} bottle ids`);
    } else if (!body.bottles.every(isValidId)) {
      problems.push('bottles must be bottle ids');
    } else {
      bottles = [...new Set(body.bottles.map(idKey))];
    }
  }
  if (scene === 'locate' && !(bottles && bottles.length) && !problems.length) problems.push('locate needs at least one bottle');
  if (scene === 'lens' && !LENSES.includes(body.lens)) problems.push(`lens must be one of ${LENSES.join(', ')}`);
  return { spec: { scene, lens: scene === 'lens' ? body.lens : null, bottles }, problems };
}

// The cellar, for any member. A cellar in the trash and one the caller is
// no member of read alike: not found.
async function loadCellar(userId, cellarId) {
  if (!isValidId(cellarId)) return cellarNotFound();
  const cellar = await Cellar.findOne({ _id: cellarId, deletedAt: null }).select('user members').lean();
  if (!cellar || !getCellarRole(cellar, userId)) return cellarNotFound();
  return { cellar };
}

// ── The cellar's lights ──────────────────────────────────────────────────

// What the lights read of a rack: where its bottles are, its name, and what a
// map's stored shape is compared with (utils/rackLightRows sameShape).
const RACK_FIELDS = 'cellar name type rows cols isModular renumberedAt typeConfig deletedAt slots.position slots.bottle';

/**
 * The cellar's racks, each with its light map, the map's controller and
 * whether the map may light (lightMapOps.mapState), and the controllers
 * placed in the cellar or named in `alsoControllers` (the ones a scene lit
 * before), by id, with `cellar` (its owner and members: whose controllers
 * count as placed here, lightMapOps.placedHere). `mapped` is false for a
 * cellar with no light map at all: then no rack is read (rackLights is
 * empty), as most cellars have none and anyone who views one may ask.
 */
async function loadLights(cellarId, alsoControllers = []) {
  const cellar = await Cellar.findOne({ _id: cellarId }).select('user members').lean();
  const mapped = !!(await RackLightMap.exists({ cellar: cellarId }));
  const racks = mapped ? await Rack.find({ cellar: cellarId, deletedAt: null }).select(RACK_FIELDS).lean() : [];
  const maps = racks.length ? await RackLightMap.find({ rack: { $in: racks.map((r) => r._id) } }).lean() : [];
  const named = [...new Set([...maps.map((m) => String(m.controller)), ...[...alsoControllers].map(String)])];
  const controllers = await LightController.find({ $or: [{ cellar: cellarId }, { _id: { $in: named } }] })
    .select('name cellar user outputs').lean();
  const controllerById = new Map(controllers.map((c) => [String(c._id), c]));
  const mapByRack = new Map(maps.map((m) => [String(m.rack), m]));

  const rackLights = racks.map((rack) => {
    const map = mapByRack.get(String(rack._id)) || null;
    const controller = map ? controllerById.get(String(map.controller)) || null : null;
    const state = mapState(map, rack, controller, cellar);
    return { rack, map, controller, state, ledsOf: state === 'usable' ? ledsOfMap(map, controller) : null };
  });
  return { rackLights, controllerById, mapped, cellar };
}

// Where each placed bottle is: bottleId → { rackLight, place }.
function placesOf(rackLights) {
  const placed = new Map();
  for (const rackLight of rackLights) {
    for (const slot of rackLight.rack.slots || []) {
      if (slot.bottle) placed.set(String(slot.bottle._id || slot.bottle), { rackLight, place: slot.position });
    }
  }
  return placed;
}

// Why a named bottle that is in no rack with a light map is not lit: in a
// rack all the same (`inRack`: the cellar has no light map, so its racks were
// not read), in no rack of this cellar, or not in the cellar.
async function whyNotPlaced(cellarId, ids, inRack = new Set()) {
  if (!ids.length) return new Map();
  const found = await Bottle.find({ _id: { $in: ids }, cellar: cellarId }).select('status').lean();
  const here = new Set(found.filter((b) => !NOT_IN_CELLAR_STATUSES.includes(b.status)).map((b) => String(b._id)));
  const reason = (id) => {
    if (inRack.has(id)) return REASON.rackWithoutLights;
    return here.has(id) ? REASON.notInRack : REASON.notInCellar;
  };
  return new Map(ids.map((id) => [id, reason(id)]));
}

// Which of the named bottles a rack of the cellar holds, read through the
// index on slots.bottle instead of every rack: for a cellar without a light
// map, to say why each is not lit.
async function inSomeRack(cellarId, ids) {
  if (!ids.length) return new Set();
  const racks = await Rack.find({ cellar: cellarId, deletedAt: null, 'slots.bottle': { $in: ids } }).select('slots.bottle').lean();
  return new Set(racks.flatMap((r) => (r.slots || []).map((s) => String(s.bottle))));
}

// The tone of each bottle in a lens view: bottleId → tone. The rating view
// colours a bottle the owner has not rated by the bottles of its wine and
// vintage they drank (services/drunkRatings), as the rack screen does; a
// failed lookup lights the view without them, never fails it.
async function tonesOf(lens, ids, cellarId) {
  const bottles = ids.length
    ? await Bottle.find({ _id: { $in: ids } })
      .select('cellar status wineDefinition vintage rating ratingScale drinkFrom drinkTo peakFrom peakUntil purchaseDate createdAt')
      .populate('wineDefinition', 'type colour nonWine')
      .lean()
    : [];
  const profileMap = lens === 'maturity' ? await buildProfileMap(bottles) : null;
  let drunkRatings = null;
  if (lens === 'rating' && bottles.length) {
    try {
      const cellar = await Cellar.findOne({ _id: cellarId }).select('user').lean();
      drunkRatings = await drunkRatingsFor(cellar?.user, bottles);
    } catch (err) {
      logger.warn({ err: err.message, cellarId: String(cellarId) }, 'lights: drunk-rating lookup failed; the rating view goes without it');
    }
  }
  const year = new Date().getFullYear();
  const tones = new Map();
  for (const b of bottles) {
    let tone;
    switch (lens) {
      case 'maturity': tone = maturityTone(classifyMaturity(b, profileMap)); break;
      case 'age': tone = ageTone(b.vintage, year); break;
      case 'rating': {
        const own = Number(b.rating) > 0 ? toNormalized(b.rating, b.ratingScale || '5') : null;
        tone = ratingTone(own ?? drunkRatings?.get(String(b._id))?.rating ?? null);
        break;
      }
      default: tone = typeTone(b.wineDefinition); break;
    }
    tones.set(String(b._id), tone);
  }
  return tones;
}

/**
 * Work a scene out on the cellar's lights as they are now: the layers for
 * each controller, and what could not be shown. Changes nothing.
 * Returns { frames: Map(controllerId → layers), controllerById, lit (places
 * lit on a connected controller), notShown: { reason: count }, notShownBottles:
 * [{ id, reason }] (only for bottles the scene names), and for a place scene
 * notShownPlaces: [{ rack, position, reason }] }.
 */
async function render(cellarId, scene, layer) {
  if (scene.scene === 'zone') return renderZone(cellarId, scene, layer);
  if (scene.scene === 'place') return renderPlace(cellarId, scene);
  const { rackLights, controllerById, mapped } = await loadLights(cellarId, scene.controllers);
  const placed = placesOf(rackLights);
  const named = scene.bottles;
  const targets = named ? named.filter((id) => placed.has(id)) : [...placed.keys()];
  const unplaced = named ? named.filter((id) => !placed.has(id)) : [];
  const notPlaced = await whyNotPlaced(cellarId, unplaced, mapped ? new Set() : await inSomeRack(cellarId, unplaced));

  const why = new Map(notPlaced);
  const toLight = []; // { id, controllerId, leds }
  const placesFor = new Map(); // controllerId → places taken
  for (const id of targets) {
    const { rackLight, place } = placed.get(id);
    if (rackLight.state === 'stale') { why.set(id, REASON.mapStale); continue; }
    if (rackLight.state !== 'usable') { why.set(id, REASON.rackWithoutLights); continue; }
    const leds = rackLight.ledsOf(place);
    if (!leds) { why.set(id, REASON.placeWithoutLight); continue; }
    const controllerId = String(rackLight.controller._id);
    const taken = placesFor.get(controllerId) || 0;
    if (taken >= MAX_PLACES[layer]) { why.set(id, REASON.frameFull); continue; }
    placesFor.set(controllerId, taken + 1);
    toLight.push({ id, controllerId, leds });
    // Still sent: a controller that connects within the scene's time shows it.
    if (!lightBus.isConnected(controllerId)) why.set(id, REASON.controllerAway);
  }

  const tones = scene.scene === 'lens' ? await tonesOf(scene.lens, toLight.map((t) => t.id), cellarId) : null;
  // controllerId → "tone|behind" → { tone, behind, ranges }
  const groups = new Map();
  for (const { id, controllerId, leds } of toLight) {
    const tone = tones ? tones.get(id) || 'none' : 'locate';
    const key = `${tone}|${leds.behind ? 1 : 0}`;
    if (!groups.has(controllerId)) groups.set(controllerId, new Map());
    const byTone = groups.get(controllerId);
    if (!byTone.has(key)) byTone.set(key, { tone, behind: leds.behind, ranges: [] });
    byTone.get(key).ranges.push([leds.output, leds.first, leds.count]);
  }
  const frames = new Map();
  for (const [controllerId, byTone] of groups) {
    frames.set(controllerId, [...byTone.values()].map(({ tone, behind, ranges }) => ({
      ...ledStyle(tone, { behind }),
      leds: mergeRanges(ranges),
    })));
  }

  const notShown = {};
  for (const reason of why.values()) notShown[reason] = (notShown[reason] || 0) + 1;
  return {
    frames,
    controllerById,
    lit: toLight.filter((t) => !why.has(t.id)).length,
    notShown,
    notShownBottles: named ? named.filter((id) => why.has(id)).map((id) => ({ id, reason: why.get(id) })) : [],
  };
}

// A zone of a rack, worked out like render: its places, filled or empty, in
// the zone's colour. Its zones are read on their own, from that one rack, so
// the other scenes do not read every rack's zones. No bottle is named: what
// cannot light is counted by place in `notShown`. A zone no longer there (a
// rack edited since the page loaded) lights nothing.
async function renderZone(cellarId, scene, layer) {
  const { rackLights, controllerById } = await loadLights(cellarId, scene.controllers);
  const rack = await Rack.findOne({ _id: scene.rack, cellar: cellarId, deletedAt: null }).select('zones').lean();
  const zone = rack ? (rack.zones || []).find((z) => z.name === scene.zone) : null;
  const notShown = {};
  const count = (reason, n = 1) => { if (n > 0) notShown[reason] = (notShown[reason] || 0) + n; };
  const answer = (frames = new Map(), lit = 0) => ({ frames, controllerById, lit, notShown, notShownBottles: [] });
  if (!zone) return answer();

  const places = [...new Set((zone.positions || []).filter(Number.isInteger))];
  const rackLight = rackLights.find((r) => sameId(r.rack._id, scene.rack));
  if (rackLight && rackLight.state === 'stale') { count(REASON.mapStale, places.length); return answer(); }
  if (!rackLight || rackLight.state !== 'usable') { count(REASON.rackWithoutLights, places.length); return answer(); }

  const byBehind = new Map(); // behind → ranges
  let taken = 0;
  for (const place of places) {
    if (taken >= MAX_PLACES[layer]) { count(REASON.frameFull); continue; }
    const leds = rackLight.ledsOf(place);
    if (!leds) { count(REASON.placeWithoutLight); continue; }
    taken += 1;
    const behind = !!leds.behind;
    if (!byBehind.has(behind)) byBehind.set(behind, []);
    byBehind.get(behind).push([leds.output, leds.first, leds.count]);
  }
  const controllerId = String(rackLight.controller._id);
  const layers = [...byBehind].map(([behind, ranges]) => ({ ...zoneStyle(zone.color, { behind }), leds: mergeRanges(ranges) }));
  // Still sent: a controller that connects within the scene's time shows it.
  if (!lightBus.isConnected(controllerId)) {
    count(REASON.controllerAway, taken);
    taken = 0;
  }
  return answer(layers.length ? new Map([[controllerId, layers]]) : new Map(), taken);
}

// The moves of a place scene, worked out like a zone: places, not bottles, so
// what cannot light is counted by place in `notShown`, and each such place is
// named with its reason in `notShownPlaces`. Each end of each move is looked
// up in its own rack (the moves may span racks and controllers).
async function renderPlace(cellarId, scene) {
  const { rackLights, controllerById } = await loadLights(cellarId, scene.controllers);
  const notShown = {};
  const notShownPlaces = [];
  const count = (reason, spot) => {
    notShown[reason] = (notShown[reason] || 0) + 1;
    notShownPlaces.push({ rack: spot.rack, position: spot.position, reason });
  };
  const groups = new Map(); // controllerId → "hue|end|behind" → { hue, end, behind, ranges }
  const taken = new Map(); // controllerId → the places it lights
  let paired = 0;
  scene.moves.forEach(({ from, to }) => {
    // A move with a place to leave has a hue of its own; one without is white.
    const hue = from ? paired++ : null;
    for (const [end, spot] of [['from', from], ['to', to]]) {
      if (!spot) continue;
      const rackLight = rackLights.find((r) => sameId(r.rack._id, spot.rack));
      if (rackLight && rackLight.state === 'stale') { count(REASON.mapStale, spot); continue; }
      if (!rackLight || rackLight.state !== 'usable') { count(REASON.rackWithoutLights, spot); continue; }
      const leds = rackLight.ledsOf(spot.position);
      if (!leds) { count(REASON.placeWithoutLight, spot); continue; }
      const controllerId = String(rackLight.controller._id);
      const behind = !!leds.behind;
      const key = `${hue}|${end}|${behind ? 1 : 0}`;
      if (!groups.has(controllerId)) groups.set(controllerId, new Map());
      const byStyle = groups.get(controllerId);
      if (!byStyle.has(key)) byStyle.set(key, { hue, end, behind, ranges: [] });
      byStyle.get(key).ranges.push([leds.output, leds.first, leds.count]);
      if (!taken.has(controllerId)) taken.set(controllerId, []);
      taken.get(controllerId).push(spot);
    }
  });
  const frames = new Map();
  let lit = 0;
  for (const [controllerId, byStyle] of groups) {
    frames.set(controllerId, [...byStyle.values()].map(({ hue, end, behind, ranges }) => ({
      ...moveStyle(hue, end, { behind }),
      leds: mergeRanges(ranges),
    })));
    // Still sent: a controller that connects within the scene's time shows it.
    if (lightBus.isConnected(controllerId)) lit += taken.get(controllerId).length;
    else for (const spot of taken.get(controllerId)) count(REASON.controllerAway, spot);
  }
  return { frames, controllerById, lit, notShown, notShownBottles: [], notShownPlaces };
}

// A controller a scene of this cellar lit may be made dark by it: it is still
// placed here, placed nowhere (its owner took it out, or lost the cellar), or
// gone. One that moved to another cellar since is that cellar's now
// (lightControllerOps ends its scene light when it moves).
function mayClear(cellarId, controllerById, controllerId) {
  const controller = controllerById.get(String(controllerId));
  return !controller || !controller.cellar || sameId(controller.cellar, cellarId);
}

// Show a worked-out scene: each controller gets its layer for the time the
// scene has left, and a controller it lit before but lights nothing on now
// is cleared.
function apply(cellarId, layer, scene, result) {
  const ttlS = secondsLeft(scene);
  const lit = new Set();
  if (ttlS > 0) {
    for (const [controllerId, layers] of result.frames) {
      const { problems } = lightBus.setSource(controllerId, layer, { layers, ttlS });
      // Ranges and layers are bounded above, so a refusal is a bug. It costs
      // this controller its layer (cleared below, as one the scene no longer
      // lights), never the other controllers theirs.
      if (problems) {
        logger.warn({ cellarId, controllerId, layer, problems }, 'A scene broke the lights protocol: that controller is left dark');
        continue;
      }
      lit.add(controllerId);
    }
  }
  for (const controllerId of scene.controllers) {
    if (!lit.has(controllerId) && mayClear(cellarId, result.controllerById, controllerId)) lightBus.clearSource(controllerId, layer);
  }
  scene.controllers = lit;
}

// End a layer's scene now: its lights go dark, a request for it on its way
// is not shown, and the scene is forgotten.
async function endLayer(cellarId, state, layer) {
  state.seq[layer] += 1;
  const scene = state[layer];
  state[layer] = null;
  if (!scene) return;
  clearTimeout(scene.timer);
  const ids = [...scene.controllers];
  const controllers = ids.length ? await LightController.find({ _id: { $in: ids } }).select('cellar').lean() : [];
  const controllerById = new Map(controllers.map((c) => [String(c._id), c]));
  for (const controllerId of ids) {
    if (mayClear(cellarId, controllerById, controllerId)) lightBus.clearSource(controllerId, layer);
  }
}

// ── Answers ──────────────────────────────────────────────────────────────

function sceneView(scene, now = Date.now()) {
  if (!scene || scene.until <= now) return null;
  return {
    scene: scene.scene,
    lens: scene.lens || null,
    // A rack view of the whole cellar names no bottles; a locate names them.
    bottles: scene.scene === 'locate' ? [...scene.bottles] : (scene.bottles ? scene.bottles.length : null),
    ...(scene.scene === 'zone' ? { rack: scene.rack, zone: scene.zone } : {}),
    secondsLeft: secondsLeft(scene, now),
  };
}

const scenesView = (state) => ({
  base: sceneView(state && state.base),
  highlight: sceneView(state && state.highlight),
});

/**
 * What the screens need to offer light in a cellar: the controllers placed
 * in it and whether each is connected, the racks with a light map and
 * whether it may light, and what is lit now. Any member. A map's controller
 * is named, and said to be connected, only while it is placed in this
 * cellar: one that left is someone's device elsewhere (state
 * controller_away, controller null).
 * REST: GET /api/cellars/:id/lights. Returns { controllers: [{ id, name,
 * connected }], racks: [{ id, name, state: usable | stale | controller_away,
 * controller, connected }], scene: { base, highlight } }.
 */
async function getCellarLights(_ctx, userId, cellarId) {
  const at = await loadCellar(userId, cellarId);
  if (at.error) return at;
  const key = String(at.cellar._id);
  const { rackLights, controllerById, cellar } = await loadLights(key);
  const here = [...controllerById.values()].filter((c) => placedHere(c, cellar));
  return {
    controllers: here.map((c) => ({ id: c._id, name: c.name, connected: lightBus.isConnected(c._id) })),
    racks: rackLights.filter((r) => r.map).map((r) => {
      const controller = placedHere(r.controller, cellar) ? r.controller : null;
      return {
        id: r.rack._id,
        name: r.rack.name,
        state: r.state,
        controller: controller ? controller._id : null,
        connected: !!controller && lightBus.isConnected(controller._id),
      };
    }),
    scene: scenesView(cellars.get(key)),
  };
}

/**
 * Light a scene in a cellar, or end one. The body is
 *   { scene: 'locate', bottles: [ids] }
 *   { scene: 'place', moves: [{ to: { rack: id, position: n }, from?: { rack, position } }] }
 *   { scene: 'lens', lens: type | maturity | age | rating, bottles?: [ids] }
 *   { scene: 'zone', rack: id, zone: the zone's name }
 *   { scene: 'off', layer?: 'highlight' | 'base' }
 * with at most 500 bottles and at most twelve moves, six of them with a from. Any member. Nothing is stored and no audit row
 * is written (see the top of this file).
 * REST: POST /api/cellars/:id/lights/scene. MCP: light_cellar (lens),
 * light_places (place), turn_off_lights (off). Returns for locate, place, lens
 * and zone { layer, scene, lens, secondsLeft, lit, notShown: { reason: count },
 * notShownBottles: [{ id, reason }], superseded? } — `lit` counts the places
 * lit on a connected controller (a zone's empty places too; a zone and a
 * place scene count `notShown` by place and name no bottle), `superseded`
 * says a newer request for the same layer came first and this one is not
 * shown; a place scene adds notShownPlaces: [{ rack, position, reason }],
 * every place of its moves that did not light, and when none of its places
 * has a light it leaves the layer showing what it showed — and for off
 * { off: [layers] }.
 */
async function setScene(_ctx, userId, cellarId, body) {
  const { spec, problems } = parseScene(body);
  if (problems.length) return invalid(problems);
  const at = await loadCellar(userId, cellarId);
  if (at.error) return at;
  const key = String(at.cellar._id);
  const state = stateOf(key);

  if (spec.scene === 'off') {
    for (const layer of spec.layers) await endLayer(key, state, layer);
    forgetIfIdle(key);
    return { off: spec.layers };
  }

  const layer = LAYER_OF[spec.scene];
  state.seq[layer] += 1;
  const seq = state.seq[layer];
  const before = state[layer];
  const scene = {
    scene: spec.scene,
    lens: spec.lens,
    bottles: spec.bottles,
    ...(spec.scene === 'zone' ? { rack: spec.rack, zone: spec.zone } : {}),
    ...(spec.scene === 'place' ? { moves: spec.moves } : {}),
    until: Date.now() + SCENE_TTL_S[spec.scene] * 1000,
    // What the scene before lit, so a controller it no longer needs is cleared.
    controllers: new Set(before ? before.controllers : []),
    timer: null,
  };
  const result = await render(key, scene, layer);
  const answer = {
    layer,
    scene: scene.scene,
    lens: scene.lens,
    secondsLeft: SCENE_TTL_S[spec.scene],
    lit: result.lit,
    notShown: result.notShown,
    notShownBottles: result.notShownBottles,
    ...(result.notShownPlaces ? { notShownPlaces: result.notShownPlaces } : {}),
  };
  if (state.seq[layer] !== seq) return { ...answer, superseded: true };

  // Places none of which has a light (a rack of another cellar, a rack with
  // no lights, a place with no LED) send nothing to any controller: taking
  // the layer for them would only put out what it shows, such as a bottle
  // someone is looking for. The answer says nothing lit, and the layer stays.
  if (spec.scene === 'place' && result.frames.size === 0) {
    forgetIfIdle(key);
    return answer;
  }

  if (before) clearTimeout(before.timer);
  state[layer] = scene;
  // Its end first: whatever lighting it does, the scene is forgotten in time.
  scheduleEnd(key, state, layer, scene);
  apply(key, layer, scene, result);
  return answer;
}

/**
 * Light bottles named by id in whatever cellars they are, one scene in each
 * cellar the caller is a member of (setScene); every other bottle reads
 * not_in_cellar. MCP: light_bottles. Returns { cellars: [{ cellarId, bottles,
 * …setScene's answer }], notShownBottles: [{ id, reason }] in the order named }.
 */
async function lightBottles(ctx, userId, bottleIds, { lens = null } = {}) {
  const body = lens ? { scene: 'lens', lens, bottles: bottleIds } : { scene: 'locate', bottles: bottleIds };
  const { spec, problems } = parseScene(body);
  if (problems.length) return invalid(problems);
  if (!spec.bottles || !spec.bottles.length) return invalid(['bottles must name at least one bottle']);

  // A drunk or gone bottle reads not_in_cellar without its cellar's scene
  // being replaced by one that lights nothing.
  const found = await Bottle.find({ _id: { $in: spec.bottles }, status: { $nin: NOT_IN_CELLAR_STATUSES } })
    .select('cellar').lean();
  // Membership of every cellar in one read: a cellar the caller is no member
  // of costs no more than a bottle that does not exist, and is never lit.
  const cellarIds = [...new Set(found.map((b) => String(b.cellar)))].filter(isValidId);
  const cellarDocs = cellarIds.length
    ? await Cellar.find({ _id: { $in: cellarIds }, deletedAt: null }).select('user members').lean()
    : [];
  const mine = new Set(cellarDocs.filter((c) => getCellarRole(c, userId)).map((c) => String(c._id)));
  if (mine.size > MAX_SCENE_CELLARS) {
    return invalid([`bottles must be in at most ${MAX_SCENE_CELLARS} cellars; light them in several calls`]);
  }

  const why = new Map(spec.bottles.map((id) => [id, REASON.notInCellar]));
  const byCellar = new Map();
  for (const bottle of found) {
    const key = String(bottle.cellar);
    if (!mine.has(key)) continue;
    if (!byCellar.has(key)) byCellar.set(key, []);
    byCellar.get(key).push(idKey(bottle._id));
    why.delete(idKey(bottle._id));
  }

  const cellarsLit = [];
  for (const [cellarId, ids] of byCellar) {
    let result;
    try {
      result = await setScene(ctx, userId, cellarId, { ...body, bottles: ids });
    } catch (err) {
      logger.warn({ err, cellarId }, 'Could not light bottles in a cellar; the other cellars are lit');
      for (const id of ids) why.set(id, REASON.failed);
      continue;
    }
    // The membership read above and this one can differ only by a change in between.
    if (result.error) {
      for (const id of ids) why.set(id, REASON.notInCellar);
      continue;
    }
    for (const { id, reason } of result.notShownBottles) why.set(id, reason);
    cellarsLit.push({ cellarId, bottles: ids, ...result });
  }
  return {
    cellars: cellarsLit,
    notShownBottles: spec.bottles.filter((id) => why.has(id)).map((id) => ({ id, reason: why.get(id) })),
  };
}

/**
 * Light one zone of a rack after checking that the rack is the cellar's and
 * the zone one of its own (exact name, else the one that matches without case),
 * so a mistyped name is refused instead of darkening the cellar's rack view.
 * MCP: light_cellar. Returns setScene's answer with the zone's own name, or 400
 * naming the rack's zones.
 */
async function lightZone(ctx, userId, cellarId, rackId, zoneName) {
  const at = await loadCellar(userId, cellarId);
  if (at.error) return at;
  const rack = isValidId(rackId)
    ? await Rack.findOne({ _id: rackId, cellar: at.cellar._id, deletedAt: null }).select('zones.name').lean()
    : null;
  if (!rack) return invalid(['rack must be a rack of this cellar']);
  const names = (rack.zones || []).map((z) => z.name);
  const wanted = typeof zoneName === 'string' ? zoneName.trim() : '';
  const loose = names.filter((n) => n.toLowerCase() === wanted.toLowerCase());
  const name = names.includes(wanted) ? wanted : (loose.length === 1 ? loose[0] : null);
  if (!name) {
    return invalid([names.length ? `zone must be one of this rack's zones: ${names.join(', ')}` : 'this rack has no zones']);
  }
  const result = await setScene(ctx, userId, cellarId, { scene: 'zone', rack: rackId, zone: name });
  return result.error ? result : { ...result, zone: name };
}

// ── Following the cellar ─────────────────────────────────────────────────

async function followNow(cellarId) {
  const state = cellars.get(cellarId);
  if (!state) return;
  state.follow.running = true;
  try {
    if (!(await Cellar.exists({ _id: cellarId, deletedAt: null }))) {
      for (const layer of LAYERS) await endLayer(cellarId, state, layer);
      return;
    }
    for (const layer of LAYERS) {
      const scene = liveScene(state, layer);
      if (!scene) continue;
      const seq = state.seq[layer];
      const result = await render(cellarId, scene, layer);
      // A newer request, or an `off`, came while this was worked out.
      if (state[layer] === scene && state.seq[layer] === seq) apply(cellarId, layer, scene, result);
    }
  } catch (error) {
    logger.warn({ err: error, cellarId }, 'The lights of a cellar could not follow a change in it');
  } finally {
    state.follow.running = false;
    if (state.follow.again) {
      state.follow.again = false;
      cellarChanged(cellarId);
    }
    forgetIfIdle(cellarId);
  }
}

/**
 * Something in a cellar changed (services/audit onCellarChange): light its
 * scene again, once, about a second later. Nothing to do while no scene is
 * lit there.
 */
function cellarChanged(cellarId) {
  const state = cellars.get(String(cellarId));
  if (!state || (!liveScene(state, 'base') && !liveScene(state, 'highlight'))) return;
  const { follow } = state;
  if (follow.running) { follow.again = true; return; }
  if (follow.timer) return;
  follow.timer = setTimeout(() => {
    follow.timer = null;
    followNow(String(cellarId));
  }, FOLLOW_DELAY_MS);
  follow.timer.unref?.();
}

/**
 * Forget every scene and stop every follow (graceful shutdown, server.js, with
 * lightBus.closeAll): a follow must not read a database that is closing. The
 * lights end with their frames.
 */
function closeAll() {
  for (const state of cellars.values()) {
    clearTimeout(state.follow.timer);
    for (const layer of LAYERS) if (state[layer]) clearTimeout(state[layer].timer);
  }
  cellars.clear();
}

onCellarChange(cellarChanged);

module.exports = {
  getCellarLights,
  setScene,
  lightBottles,
  lightZone,
  cellarChanged,
  closeAll,
  SCENE_TTL_S,
  MAX_SCENE_BOTTLES,
  MAX_SCENE_CELLARS,
  FOLLOW_DELAY_MS,
  REASON,
};
