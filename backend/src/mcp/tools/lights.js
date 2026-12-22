// Cellar lights: LEDs behind the bottles of a rack, driven by a light
// controller the user set up in the app. The same service as the cellar's
// pages (services/lightSceneOps, REST GET /api/cellars/:id/lights and
// POST /api/cellars/:id/lights/scene), so a bottle lit here pulses exactly as
// one lit from its page, and the newest request for a cellar's layer wins
// whichever surface sent it. Nothing is stored: what is lit ends by itself
// (3 minutes for found bottles and for places, 5 for a colour view or a
// zone), undo_last has nothing to undo, and turn_off_lights ends it early. Any
// member of a cellar may light it, as in the app.
//
// Lighting is not a cellar change, so the tools that light count on a budget
// of their own (mcp/lightBudget) and not on the write budget: `selfBudgeted`
// keeps mcp/server.js from charging a write slot for each call.
const { z } = require('zod');
const { registerTool } = require('../registry');
const { ok, fail, objectId, MSG_CELLAR_NOT_FOUND } = require('../toolUtil');
const { takeLightSlot } = require('../lightBudget');
const {
  LENSES, MAX_MOVES, MAX_PAIRED_MOVES, MOVE_HUE_NAMES, UNPAIRED_MOVE_NAME,
} = require('../../config/lightPalette');

// The scene service is required when a tool runs, not when the tools load: it
// joins the audit funnel at load (onCellarChange), which the other tool
// suites mock without, and it holds the light store.
const scenes = () => require('../../services/lightSceneOps');
// MAX_SCENE_BOTTLES of services/lightSceneOps (its test holds the two equal).
const BOTTLES_MAX = 500;

const CODE = { 400: 'invalid_input', 404: 'not_found' };
const failFrom = (error) => (error.status === 404
  ? fail('not_found', MSG_CELLAR_NOT_FOUND)
  : fail(CODE[error.status] || 'error', [error.message, ...(error.problems || [])].join(': ')));
const via = (ctx) => ({ req: ctx.req, via: 'mcp' });
// The refusal of a call past the lights budget, or null while there is room.
const overLightBudget = (ctx) => (takeLightSlot(ctx.user.id)
  ? null
  : fail('rate_limited', 'The lights were asked too often in a short time: wait a few minutes. Changes to the cellar still work.'));

const COLOR_BY = 'The rack view\'s "Color by": type = wine type, maturity = drink window (violet not ready, blue early, ' +
  'green peak, amber late, red declining, dim white no data), age = bottle age, rating = the user\'s rating';
const REASONS = 'Reasons: not_in_cellar (no such bottle in a cellar of the user, or drunk, gone or still on order), ' +
  'not_in_rack, rack_without_lights, map_stale (the rack changed since its lights were set up), place_without_light, ' +
  'controller_away (its controller is not connected now; the light is sent and shows if it connects before the time ' +
  'is up), frame_full, superseded (a newer request for the same lights came first and is shown instead), failed ' +
  '(lighting that cellar failed; try again).';

const PLACE_REASONS = 'Reasons: rack_without_lights (the rack has no lights set up, or is not in this cellar), map_stale ' +
  '(the rack changed since its lights were set up), place_without_light (no LED behind that place), controller_away ' +
  '(its controller is not connected now; the light is sent and shows if it connects before the time is up), ' +
  'superseded (a newer request for the same lights came first and is shown instead).';

// What a cellar's lights now show for one request.
const sceneOut = (r) => ({
  layer: r.layer,
  scene: r.scene,
  color_by: r.lens || null,
  seconds_left: r.secondsLeft,
  // A request a newer one overtook lit nothing, whatever it worked out.
  lit: r.superseded ? 0 : r.lit,
  not_shown: r.notShown,
  ...(r.zone ? { zone: r.zone } : {}),
  ...(r.superseded ? { superseded: true } : {}),
});

const liveOut = (s) => (s ? {
  scene: s.scene,
  color_by: s.lens || null,
  // A locate names its bottles; a colour view says how many it was given (null = every placed bottle).
  bottles: s.bottles,
  ...(s.scene === 'zone' ? { rack_id: s.rack, zone: s.zone } : {}),
  seconds_left: s.secondsLeft,
} : null);

registerTool({
  name: 'get_cellar_lights',
  title: 'Cellar lights: what they can show and show now',
  description:
    'The lights of one cellar: its light controllers and whether each is connected, the racks with lights set up and ' +
    'whether each may light (state usable; stale = the rack changed since its lights were set up, which is done again ' +
    'in the app; controller_away = its controller left the cellar), and what is lit now on each layer (highlight = ' +
    'found bottles pulsing, with the bottles asked for, or places lit as scene place; base = a colour view or a ' +
    'zone), with the seconds left. A cellar with no lights answers empty lists.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { cellar_id: objectId.describe('From list_cellars') },
  handler: async (args, ctx) => {
    const res = await scenes().getCellarLights(via(ctx), ctx.user.id, args.cellar_id);
    if (res.error) return failFrom(res.error);
    const connected = res.controllers.filter((c) => c.connected).length;
    return ok(`${res.racks.length} rack(s) with lights, ${connected} of ${res.controllers.length} controller(s) connected`, {
      controllers: res.controllers.map((c) => ({ controller_id: c.id, name: c.name, connected: c.connected })),
      racks: res.racks.map((r) => ({
        rack_id: r.id, name: r.name, state: r.state, controller_id: r.controller, connected: r.connected,
      })),
      lit_now: { highlight: liveOut(res.scene.highlight), base: liveOut(res.scene.base) },
    });
  },
});

registerTool({
  name: 'light_bottles',
  title: 'Light bottles in their racks',
  description:
    'Lights bottles (ids from search_bottles, get_pick_list, …) in their racks, in whatever cellars they are: without ' +
    'color_by their places pulse bright for 3 minutes (finding them); with color_by each glows dim in its colour of ' +
    'that view for 5 minutes. In each cellar this replaces what the same layer showed (found bottles or places, or ' +
    'the colour view). The answer lists the bottles lit and every bottle not lit with its reason: tell the user what lit. ' +
    REASONS,
  scope: 'write',
  selfBudgeted: true,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    bottle_ids: z.array(objectId).min(1).max(BOTTLES_MAX),
    color_by: z.enum(LENSES).optional().describe(`${COLOR_BY}. Leave out to make the bottles pulse.`),
  },
  handler: async (args, ctx) => {
    const refused = overLightBudget(ctx);
    if (refused) return refused;
    const res = await scenes().lightBottles(via(ctx), ctx.user.id, args.bottle_ids, { lens: args.color_by || null });
    if (res.error) return failFrom(res.error);
    const notLit = new Map(res.notShownBottles.map((b) => [b.id, b.reason]));
    // Overtaken: the bottles it would have lit; a bottle not lit for its own reason keeps it.
    for (const c of res.cellars) if (c.superseded) for (const id of c.bottles) if (!notLit.has(id)) notLit.set(id, 'superseded');
    const lit = res.cellars.flatMap((c) => c.bottles).filter((id) => !notLit.has(id));
    const named = [...new Set(args.bottle_ids.map((id) => id.toLowerCase()))];
    const seconds = res.cellars.length ? res.cellars[0].secondsLeft : 0;
    const summary = lit.length
      ? `${lit.length} of ${named.length} bottle(s) lit for ${Math.round(seconds / 60)} minutes`
      : `None of ${named.length} bottle(s) could be lit`;
    return ok(summary, {
      lit,
      not_lit: named.filter((id) => notLit.has(id)).map((id) => ({ bottle_id: id, reason: notLit.get(id) })),
      cellars: res.cellars.map((c) => ({ cellar_id: c.cellarId, ...sceneOut(c) })),
    });
  },
});

registerTool({
  name: 'light_cellar',
  title: 'Show a cellar or a zone on its lights',
  description:
    'Shows a whole cellar on its lights: every bottle placed in a rack with lights glows dim in its colour of one ' +
    'color_by view; or, with rack_id and zone (zone names from list_racks), every place of that zone, filled or ' +
    'empty, in the zone\'s own colour. 5 minutes, on the base layer: it replaces a colour view or a zone shown before ' +
    'and leaves found bottles pulsing over it. Give color_by, or rack_id and zone (its name is matched without ' +
    'regard to case; one the rack does not have is refused, naming its zones). The answer counts what lit and ' +
    'what could not, by reason.',
  scope: 'write',
  selfBudgeted: true,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    cellar_id: objectId.describe('From list_cellars'),
    color_by: z.enum(LENSES).optional().describe(COLOR_BY),
    rack_id: objectId.optional().describe('The rack of the zone, from list_racks'),
    zone: z.string().min(1).max(40).optional().describe('The zone\'s name, as list_racks gives it'),
  },
  handler: async (args, ctx) => {
    const refused = overLightBudget(ctx);
    if (refused) return refused;
    const zone = args.rack_id !== undefined || args.zone !== undefined;
    if (zone === (args.color_by !== undefined) || (zone && !(args.rack_id && args.zone))) {
      return fail('invalid_input', 'Give color_by, or rack_id and zone (not both).');
    }
    const res = zone
      ? await scenes().lightZone(via(ctx), ctx.user.id, args.cellar_id, args.rack_id, args.zone)
      : await scenes().setScene(via(ctx), ctx.user.id, args.cellar_id, { scene: 'lens', lens: args.color_by });
    if (res.error) return failFrom(res.error);
    const what = zone ? `zone "${res.zone || args.zone}"` : `the cellar by ${args.color_by}`;
    return ok(res.superseded ? 'A newer request for these lights came first; it is shown instead'
      : `${what} lit: ${res.lit} place(s) for ${Math.round(res.secondsLeft / 60)} minutes`, sceneOut(res));
  },
});

// A place as the tools name it, and as the scene service takes it.
const spotIn = z.object({
  rack_id: objectId.describe('The rack, from list_racks'),
  position: z.number().int().min(1).describe('The place in that rack, as get_rack numbers it'),
});
const toSpot = (s) => ({ rack: s.rack_id, position: s.position });
const spotKey = (rack, position) => `${String(rack).toLowerCase()}:${position}`;

registerTool({
  name: 'light_places',
  title: 'Light the places a bottle moves from and to',
  description:
    'Lights places of racks, not bottles, so the user can carry moves out on the shelf: after place_bottle or ' +
    'auto_arrange, or before a bottle is put in a free slot. Each move is { to, from? }, a place being a rack_id and a ' +
    'position (get_rack numbers them). With a from, the place the bottle leaves glows steady and the place it goes to ' +
    `pulses, both in the move's own colour (${MOVE_HUE_NAMES.join(', ')}, in the order the moves are given; at most ` +
    `${MAX_PAIRED_MOVES} such moves a call). Without a from, the place pulses ${UNPAIRED_MOVE_NAME}: a bottle that comes ` +
    `from outside the rack (at most ${MAX_MOVES} moves a call in all). 3 minutes, on the highlight layer: it replaces ` +
    'found bottles or places lit before, so light a longer list a few moves at a time, the next when the user says they ' +
    'are done. A place may be named once in a call (it is one LED, one colour): when one bottle goes to the place ' +
    'another leaves, light those moves one after another. A place lights whether a bottle lies in it or not; a ' +
    'call none of whose places has a light changes nothing on the lights. The ' +
    'answer gives each move with its colour and whether each end lit, with the reason when not: tell the user which ' +
    `colour is which bottle, and only what lit. ${PLACE_REASONS}`,
  scope: 'write',
  selfBudgeted: true,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    cellar_id: objectId.describe('From list_cellars: the cellar of the racks'),
    moves: z.array(z.object({
      to: spotIn.describe('The place the bottle goes to (it pulses)'),
      from: spotIn.optional().describe('The place the bottle leaves (steady, in the same colour). Leave out for a bottle that is in no rack yet'),
    })).min(1).max(MAX_MOVES),
  },
  handler: async (args, ctx) => {
    const refused = overLightBudget(ctx);
    if (refused) return refused;
    const moves = args.moves.map((m) => ({ ...(m.from ? { from: toSpot(m.from) } : {}), to: toSpot(m.to) }));
    const res = await scenes().setScene(via(ctx), ctx.user.id, args.cellar_id, { scene: 'place', moves });
    if (res.error) return failFrom(res.error);
    const whyNot = new Map((res.notShownPlaces || []).map((p) => [spotKey(p.rack, p.position), p.reason]));
    const end = (s) => {
      // Overtaken: no place of this request shows; one that could not light anyway keeps its own reason.
      const reason = whyNot.get(spotKey(s.rack_id, s.position)) || (res.superseded ? 'superseded' : null);
      return { rack_id: s.rack_id.toLowerCase(), position: s.position, lit: !reason, ...(reason ? { reason } : {}) };
    };
    let paired = 0;
    const out = args.moves.map((m) => ({
      // The scene service gives the hues in the same order: one for each move with a from.
      color: m.from ? MOVE_HUE_NAMES[paired++] : UNPAIRED_MOVE_NAME,
      ...(m.from ? { from: end(m.from) } : {}),
      to: end(m.to),
    }));
    const ends = out.flatMap((m) => (m.from ? [m.from, m.to] : [m.to]));
    const lit = ends.filter((e) => e.lit).length;
    let summary = `None of ${ends.length} place(s) could be lit`;
    if (res.superseded) summary = 'A newer request for these lights came first; it is shown instead';
    else if (lit) summary = `${lit} of ${ends.length} place(s) lit for ${Math.round(res.secondsLeft / 60)} minutes`;
    return ok(summary, { ...sceneOut(res), places: ends.length, moves: out });
  },
});

registerTool({
  name: 'turn_off_lights',
  title: 'Turn a cellar\'s lights off',
  description:
    'Ends what a cellar\'s lights show before its time is up. layer highlight = found bottles (light_bottles without ' +
    'color_by) or places (light_places), base = a colour view or a zone (light_cellar, light_bottles with color_by); ' +
    'leave it out to end both. ' +
    'Ends it for everyone looking at the cellar, also what the app lit.',
  scope: 'write',
  selfBudgeted: true,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    cellar_id: objectId.describe('From list_cellars'),
    layer: z.enum(['highlight', 'base']).optional(),
  },
  handler: async (args, ctx) => {
    const refused = overLightBudget(ctx);
    if (refused) return refused;
    const body = args.layer ? { scene: 'off', layer: args.layer } : { scene: 'off' };
    const res = await scenes().setScene(via(ctx), ctx.user.id, args.cellar_id, body);
    if (res.error) return failFrom(res.error);
    return ok(`Turned off: ${res.off.join(' and ')}`, { off: res.off });
  },
});
