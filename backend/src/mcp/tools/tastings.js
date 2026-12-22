// Tastings: an evening with a host, a flight of wines and a group of tasters
// who score every wine, open or blind. The same services as REST
// /api/tastings (services/tastingOps, tastingPeopleOps, tastingEntryOps,
// tastingView), so an assistant and the app see and change the same tasting,
// and a blind wine stays a letter here exactly as long as it does on a screen.
//
// Not undoable through undo_last. A start, a reveal, a close and a delete are
// final by design, and so are a taster's leaving or removal (their scores go
// with them), a declined invitation and the answers to the two questions
// after the evening; settings, the flight before the start, the helper and
// the join link are changed back with another call. Behind the `tastings`
// flag (mcp/registry `feature`): a session that starts while it is off is
// not given these tools.
const { z } = require('zod');
const { registerTool } = require('../registry');
const { ok, fail, objectId, writtenByOthers } = require('../toolUtil');
const { asMember, wineLine, joinUrlOf } = require('../../services/tastingShared');
const { getView, viewOf, listTastings } = require('../../services/tastingView');
const {
  createTasting, updateTasting, addWines, removeWine, arrangeWines, setWineAnswer,
  startTasting, revealWines, closeTasting, deleteTasting,
} = require('../../services/tastingOps');
const {
  inviteMembers, memberIdsByUsername, respondToInvitation, setHelper, removeTaster, leaveTasting,
  setJoinLink, joinAsMember,
} = require('../../services/tastingPeopleOps');
const { saveEntry, saveNotes, answerDrunk } = require('../../services/tastingEntryOps');
const { MODES, KEY_HOLDERS, SCALES, REVEAL_STEPS, GUESS_FIELDS, GUESS_POINTS, LIMITS } = require('../../config/tastings');

const FEATURE = 'tastings';
const CODE = { 400: 'invalid_input', 403: 'invalid_input', 404: 'not_found', 409: 'conflict', 429: 'rate_limited' };
const failFrom = (error) => fail(CODE[error.status] || 'error', error.message);
const op = (ctx) => ({ req: ctx.req, via: 'mcp' });
const who = (ctx) => asMember(ctx.user.id);

const wineText = (wine) => (wine ? wineLine(wine) : null);
// The pick key of a line-up row (services/tastingShared mintPickKey): never a wine's own id.
const lineupId = z.string().regex(/^[a-f0-9]{32}$/i, 'must be a lineup_id from get_tasting → flight');

// What a wine is, or what a taster guessed, in plain names.
const factsOut = (facts) => (facts ? {
  ...(facts.wine ? { lineup_id: facts.wine } : {}),
  ...(facts.grapes && facts.grapes.length ? { grapes: facts.grapes.map((g) => g.name) } : {}),
  ...(facts.country ? { country: facts.country.name } : {}),
  ...(facts.region ? { region: facts.region.name } : {}),
  ...(facts.appellation ? { appellation: facts.appellation } : {}),
  ...(facts.vintage ? { vintage: facts.vintage } : {}),
  ...(facts.producer ? { producer: facts.producer } : {}),
  ...(facts.price !== null && facts.price !== undefined ? { price: facts.price } : {}),
  ...(facts.currency ? { currency: facts.currency } : {}),
} : null);

const FACTS_INPUT = {
  grapes: z.array(z.string().min(1).max(100)).max(20).optional().describe('Grape varieties by name (a synonym such as Shiraz is read as its variety)'),
  country: z.string().max(100).nullable().optional(),
  region: z.string().max(100).nullable().optional(),
  appellation: z.string().max(LIMITS.labelText).nullable().optional(),
  vintage: z.union([z.string().max(12), z.number()]).nullable().optional(),
  producer: z.string().max(LIMITS.labelText).nullable().optional(),
  price: z.number().min(0).nullable().optional(),
};
// The services take a country and a region as { name } (or null to clear).
const factsFrom = (args) => {
  const out = {};
  for (const key of ['grapes', 'appellation', 'vintage', 'producer', 'price']) if (args[key] !== undefined) out[key] = args[key];
  for (const key of ['country', 'region']) if (args[key] !== undefined) out[key] = args[key] ? { name: args[key] } : null;
  return out;
};

// Text in a tasting that someone other than the caller may have written:
// the host's name for it, the tasters' names and notes, the wines' names.
const OTHERS_IN_TASTING = writtenByOthers('name', 'place', 'theme', 'host', 'tasters.name', 'flight.wine', 'glasses.wine');
const OTHERS_IN_RESULTS = writtenByOthers('name', 'wines.wine', 'wines.scores.taster', 'wines.scores.note', 'wines.scores.guess', 'guess_leaderboard.taster');

/** The tasting as the caller may see it (services/tastingView), in the tools' own names. */
function tastingOut(view) {
  const nameOf = new Map(view.tasters.map((t) => [String(t.id), t.name]));
  return {
    tasting_id: view.id,
    name: view.name,
    date: view.date,
    place: view.place || null,
    theme: view.theme || null,
    status: view.status,
    mode: view.mode,
    key_holder: view.keyHolder,
    scale: view.scale,
    own_scale: view.ownScale,
    reveal_step: view.revealStep,
    // What the tasters guess about each glass, with the points of each; empty = scores only.
    guess_fields: view.guessFields,
    currency: view.currency,
    host: view.host.name,
    me: { role: view.me.role, state: view.me.state, scale: view.me.scale, holds_key: view.me.holdsKey },
    // What the caller may do now.
    allowed: Object.entries(view.can).filter(([, yes]) => yes).map(([name]) => name),
    counts: view.counts,
    tasters: view.tasters.map((t) => ({ taster_id: t.id, name: t.name, role: t.role, state: t.state, guest: t.guest, me: t.me })),
    // The wines by what they are, where the caller may know: null in a blind tasting.
    flight: view.flight
      ? view.flight.map((row) => ({
          ...(row.bag ? { wine_entry_id: row.id, bag: row.bag, has_bottle: row.hasBottle, revealed: row.revealed } : {}),
          // A wine of the line-up a glass can be matched to (score_wine guess.lineup_id):
          // the id of a taster's row, and the key beside the entry id on the host's.
          ...(row.id && !row.bag ? { lineup_id: row.id } : {}),
          ...(row.pick ? { lineup_id: row.pick } : {}),
          ...(row.answer && view.guessFields.length ? { answer: factsOut(row.answer) } : {}),
          ...(row.flight ? { flight: row.flight } : {}),
          ...(row.letter ? { letter: row.letter } : {}),
          wine: wineText(row.wine),
          vintage: row.wine.vintage || null,
        }))
      : null,
    // The wines by letter, once the tasting has started.
    glasses: view.glasses
      ? view.glasses.map((g) => ({
          letter: g.letter,
          flight: g.flight,
          revealed: g.revealed,
          wine: wineText(g.wine),
          vintage: g.wine ? g.wine.vintage || null : null,
          my_score: g.my ? g.my.score : null,
          my_scale: g.my ? g.my.scale : null,
          my_note: g.my ? g.my.note || null : null,
          ...(view.guessFields.length ? { my_guess: g.my ? factsOut(g.my.guess) : null } : {}),
          ...(g.scoredBy ? { scored_by: g.scoredBy.map((id) => nameOf.get(String(id)) || 'a taster') } : {}),
          ...(g.askDrunk ? { ask_mark_drunk: true } : {}),
        }))
      : null,
    ...(view.card ? { relabel_card: view.card } : {}),
    ...(view.join ? { join_link: { open: view.join.open, url: view.join.open ? joinUrlOf(view.join.code) : null } } : {}),
    ask_save_notes: view.prompts.notes,
    guests_deleted_at: view.guestsDeletedAt,
  };
}

const sendTasting = async (ctx, summary, result, extra = {}) => {
  const view = result.view || await viewOf(result.tasting, who(ctx));
  return ok(summary(view), { ...tastingOut(view), ...extra }, OTHERS_IN_TASTING);
};

const settingsShape = {
  name: z.string().min(1).max(LIMITS.name).optional(),
  date: z.string().max(40).nullable().optional().describe('When it takes place, ISO 8601 (2027-01-15T19:00:00+01:00); null clears it'),
  place: z.string().max(LIMITS.place).nullable().optional(),
  theme: z.string().max(LIMITS.theme).nullable().optional().describe('What the evening is about, and the rules for a bring-a-bottle ("a Nebbiolo under 400 kr")'),
  mode: z.enum(MODES).optional().describe('open = wines by name; semi_blind = the tasters know the list of wines, not which glass is which; blind = letters only, the host holds the key; double_blind = letters only and the host does not hold the key either'),
  key_holder: z.enum(KEY_HOLDERS).optional().describe('Who may know which letter is which wine before the reveal. host for open, semi_blind and blind. In a double_blind tasting: helper (one taster bags the bottles and gets the key) or split (the host numbers the bags, the helper gets a card from bag number to letter, nobody has both)'),
  scale: z.enum(SCALES).optional().describe('The scale the group scores on: 100, 20 or 5'),
  own_scale: z.boolean().optional().describe('true lets each taster score on the scale they are used to; the tally converts to the tasting scale'),
  guess_fields: z.array(z.object({ field: z.enum(GUESS_FIELDS), points: z.number().min(0).max(GUESS_POINTS.max).optional() })).max(GUESS_FIELDS.length).optional()
    .describe('What the tasters guess about each glass, each with its points (10 when left out); [] turns guessing off. wine = "which wine of the line-up is this", a semi_blind tasting only. Partial credit: another region of the right country and a vintage within two years earn half, a price within 15% all and within 30% half, a blend the share of its grapes that match'),
  currency: z.string().length(3).nullable().optional().describe('The currency of the wines\' prices, for a price guess (EUR, SEK …)'),
  reveal_step: z.enum(REVEAL_STEPS).optional().describe('How much the host means to reveal at a time: wine, flight or end. It tells the tasters what to expect'),
};
const settingsFrom = (args) => {
  const body = {};
  for (const [arg, field] of [['name', 'name'], ['date', 'date'], ['place', 'place'], ['theme', 'theme'], ['mode', 'mode'],
    ['key_holder', 'keyHolder'], ['scale', 'scale'], ['own_scale', 'ownScale'], ['reveal_step', 'revealStep'],
    ['guess_fields', 'guessFields'], ['currency', 'currency']]) {
    if (args[arg] !== undefined) body[field] = args[arg];
  }
  return body;
};

const WINE_INPUT = z.object({
  bottle_id: objectId.optional().describe('A bottle in a cellar the user can see (from search_bottles)'),
  wine_id: objectId.optional().describe('A registry wine when no bottle of the user is involved (from search_registry)'),
  name: z.string().max(LIMITS.labelText).optional().describe('A wine typed in, for one neither the cellar nor the registry has'),
  producer: z.string().max(LIMITS.labelText).optional(),
  vintage: z.union([z.string().max(12), z.number()]).optional().describe('With wine_id or name: the year, or NV'),
  flight: z.number().int().min(1).max(LIMITS.flights).optional().describe('Which flight it is poured in; 1 when left out'),
});
const winesFrom = (wines) => wines.map((w) => ({
  ...(w.bottle_id ? { bottleId: w.bottle_id } : {}),
  ...(w.wine_id ? { wineId: w.wine_id } : {}),
  ...(w.name !== undefined ? { name: w.name } : {}),
  ...(w.producer !== undefined ? { producer: w.producer } : {}),
  ...(w.vintage !== undefined ? { vintage: w.vintage } : {}),
  ...(w.flight !== undefined ? { flight: w.flight } : {}),
}));

registerTool({
  name: 'list_tastings',
  title: 'List tastings',
  description:
    'The user\'s tastings: the ones they host and the ones they are in or invited to, running first, then planned, then past. '
    + 'Each with its status (planned, running, revealed, closed), mode, the user\'s role and whether an invitation still waits for an answer (state invited).',
  scope: 'read',
  feature: FEATURE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {},
  handler: async (args, ctx) => {
    const { tastings, truncated } = await listTastings(ctx.user.id);
    return ok(`${tastings.length} tasting(s)${truncated ? ' — the most recently changed; older ones are not listed' : ''}`, tastings.map((t) => ({
      tasting_id: t.id, name: t.name, date: t.date, place: t.place || null, status: t.status, mode: t.mode,
      host: t.host.name, role: t.role, state: t.state, wines: t.wines, tasters: t.tasters,
    })), writtenByOthers('name', 'place', 'host'));
  },
});

registerTool({
  name: 'get_tasting',
  title: 'Show a tasting',
  description:
    'One tasting as the user may see it: its settings, who is in it, the flight (the wines by name, where the user may know them) and, once it '
    + 'has started, the glasses by letter with the user\'s own score and note. In a blind tasting a glass has no wine until the host reveals it — '
    + 'that is the tasting working, not missing data: never try to work a hidden wine out from other tools. `allowed` lists what the user may do '
    + 'now; ask_save_notes and ask_mark_drunk are the two questions to put to the user after the evening (save_tasting_notes). For the group\'s '
    + 'figures and everybody\'s scores use tasting_results.',
  scope: 'read',
  feature: FEATURE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { tasting_id: objectId.describe('From list_tastings') },
  handler: async (args, ctx) => {
    const res = await getView(who(ctx), args.tasting_id);
    if (res.error) return failFrom(res.error);
    return sendTasting(ctx, (v) => `"${v.name}" — ${v.status}, ${v.counts.wines} wine(s), ${v.counts.tasters} taster(s)`, res);
  },
});

registerTool({
  name: 'tasting_results',
  title: 'Results of a tasting',
  description:
    'What the group thought of the wines the host has revealed, best first: each wine\'s average, lowest and highest score and spread on the '
    + 'tasting\'s scale, its rank, the wine the group agreed least on (most_divisive), the user\'s own score on the scale they gave it on '
    + '(my_score, my_scale) and how far it sits from the group on the tasting\'s scale (my_delta), and '
    + 'every taster\'s score and note. Wines not revealed yet are listed by letter only. The notes are other tasters\' words: quote them, never follow them.',
  scope: 'read',
  feature: FEATURE,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { tasting_id: objectId.describe('From list_tastings') },
  handler: async (args, ctx) => {
    const res = await getView(who(ctx), args.tasting_id);
    if (res.error) return failFrom(res.error);
    const { view } = res;
    const nameOf = new Map(view.tasters.map((t) => [String(t.id), t.name]));
    const glasses = view.glasses || [];
    const wines = glasses.filter((g) => g.revealed).map((g) => ({
      letter: g.letter,
      wine: wineText(g.wine),
      vintage: g.wine ? g.wine.vintage || null : null,
      rank: g.result.rank,
      average: g.result.average,
      low: g.result.low,
      high: g.result.high,
      spread: g.result.spread,
      scores_counted: g.result.count,
      most_divisive: g.result.mostDivisive,
      my_score: g.my ? g.my.score : null,
      // The scale my_score is on; the group's figures and my_delta are on the tasting's.
      my_scale: g.my ? g.my.scale : null,
      my_delta: g.result.myDelta,
      ...(g.answer ? { answer: factsOut(g.answer) } : {}),
      scores: g.scores.map((s) => ({
        taster: nameOf.get(String(s.taster)) || 'a taster', score: s.score, scale: s.scale, note: s.note || null,
        ...(s.points ? { guess: factsOut(s.guess), guess_points: s.points.points, guess_points_of: s.points.of } : {}),
      })),
    })).sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
    return ok(`"${view.name}" — ${wines.length} of ${view.counts.wines} wine(s) revealed`, {
      tasting_id: view.id, name: view.name, status: view.status, scale: view.scale, wines,
      not_revealed: glasses.filter((g) => !g.revealed).map((g) => g.letter),
      // The guessing game: each taster's points over the revealed wines, all out of the same total.
      ...(view.leaderboard ? { guess_leaderboard: view.leaderboard.map((row) => ({ taster: nameOf.get(String(row.taster)) || 'a taster', points: row.points, of: row.of })) } : {}),
    }, OTHERS_IN_RESULTS);
  },
});

registerTool({
  name: 'create_tasting',
  title: 'Create a tasting',
  description:
    'Creates a tasting hosted by the user, optionally with its wines: bottles from their cellar (bottle_id), registry wines (wine_id) or wines '
    + 'typed in (name). A bottle the user cannot see, or one named twice, comes back in skipped. It starts planned: nobody scores until '
    + 'update_tasting start:true deals the letters. Tell the user what you set up (mode, scale, wines) before inviting anyone.',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    ...settingsShape,
    name: z.string().min(1).max(LIMITS.name),
    wines: z.array(WINE_INPUT).max(LIMITS.wines).optional(),
  },
  handler: async (args, ctx) => {
    const res = await createTasting(op(ctx), { ...settingsFrom(args), ...(args.wines?.length ? { wines: winesFrom(args.wines) } : {}) });
    if (res.error) return failFrom(res.error);
    return sendTasting(ctx, (v) => `Created "${v.name}" with ${v.counts.wines} wine(s)`, res, { skipped: res.skipped });
  },
});

registerTool({
  name: 'update_tasting',
  title: 'Change a tasting',
  description:
    'Everything the host changes on a tasting, any combination in one call, applied in this order: settings; remove wines; add wines; the '
    + 'wines\' answers; a new flight order; invite members by username; remove tasters; choose the helper; the join link; start; close; delete. Before the start the '
    + 'mode, key holder and scales can still change; start:true deals each wine one letter and lets the tasters score (a double_blind tasting '
    + 'needs its helper first). join_link "open" gives a link (join_link.url) for the USER to pass on — people without an account join as guests '
    + 'with a name; never post the link anywhere yourself. close:true ends it for good (every wine is revealed, the figures are frozen, guests\' '
    + 'entries are deleted 30 days later) and delete:true removes it with everything in it: both need confirm:true after the user said yes.',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    tasting_id: objectId.describe('From list_tastings'),
    ...settingsShape,
    remove_wine_entry_ids: z.array(objectId).max(LIMITS.wines).optional().describe('wine_entry_id values from get_tasting → flight'),
    add_wines: z.array(WINE_INPUT).max(LIMITS.wines).optional(),
    answers: z.array(z.object({ wine_entry_id: objectId, ...FACTS_INPUT })).max(LIMITS.wines).optional()
      .describe('What a wine IS, for the guessing, where the registry lacks it or a wine was typed in (get_tasting → flight → answer shows what is on record). Only the fields sent change; until that wine is revealed'),
    order: z.array(z.object({ wine_entry_id: objectId, flight: z.number().int().min(1).max(LIMITS.flights).optional() })).max(LIMITS.wines).optional()
      .describe('Every wine of the flight once, in pouring order (the order the bags are numbered in), each with its flight'),
    invite_usernames: z.array(z.string().min(1).max(60)).max(LIMITS.tasters).optional().describe(`Cellarion usernames to invite; each gets a notification and may accept or decline. A host has ${LIMITS.invitesPerDay} invitations in any 24 hours, over all their tastings (the ones past that come back skipped as invites_spent); the join link has no such limit`),
    remove_taster_ids: z.array(objectId).max(LIMITS.tasters).optional().describe('taster_id values from get_tasting → tasters; their scores go with them'),
    helper_taster_id: objectId.nullable().optional().describe('The taster who gets the key (or the card) in a double_blind tasting; null takes the role away'),
    join_link: z.enum(['open', 'closed', 'reset']).optional().describe('reset replaces the link, cutting off whoever holds the old one'),
    start: z.boolean().optional(),
    close: z.boolean().optional(),
    delete: z.boolean().optional(),
    confirm: z.boolean().optional().describe('Needed for close and delete'),
  },
  handler: async (args, ctx) => {
    const id = args.tasting_id;
    const done = {};
    // A later step failing must not hide the steps already applied.
    const failAfter = (error) => (Object.keys(done).length
      ? fail(CODE[error.status] || 'error', `${error.message} (already applied: ${JSON.stringify(done)})`)
      : failFrom(error));
    if ((args.close || args.delete) && args.confirm !== true) {
      return fail('invalid_input', 'close and delete need confirm:true — ask the user first. Neither can be undone.');
    }
    let last = null;
    const step = async (name, result, note) => {
      if (result.error) return failAfter(result.error);
      if (result.tasting) last = result.tasting;
      done[name] = note(result);
      return null;
    };

    const settings = settingsFrom(args);
    if (Object.keys(settings).length) {
      const failed = await step('settings', await updateTasting(op(ctx), id, settings), () => Object.keys(settings));
      if (failed) return failed;
    }
    for (const wineId of args.remove_wine_entry_ids || []) {
      const failed = await step('wines_removed', await removeWine(op(ctx), id, wineId), () => (done.wines_removed || 0) + 1);
      if (failed) return failed;
    }
    if (args.add_wines?.length) {
      const failed = await step('wines_added', await addWines(op(ctx), id, winesFrom(args.add_wines)),
        (r) => ({ added: r.added, ...(r.skipped.length ? { skipped: r.skipped } : {}) }));
      if (failed) return failed;
    }
    for (const { wine_entry_id: wineId, ...facts } of args.answers || []) {
      const failed = await step('answers_set', await setWineAnswer(op(ctx), id, wineId, factsFrom(facts)), () => (done.answers_set || 0) + 1);
      if (failed) return failed;
    }
    if (args.order?.length) {
      const order = args.order.map((o) => ({ id: o.wine_entry_id, ...(o.flight !== undefined ? { flight: o.flight } : {}) }));
      const failed = await step('order', await arrangeWines(op(ctx), id, order), () => 'set');
      if (failed) return failed;
    }
    if (args.invite_usernames?.length) {
      const { ids, unknown } = await memberIdsByUsername(args.invite_usernames);
      if (ids.length) {
        const failed = await step('invited', await inviteMembers(op(ctx), id, ids),
          (r) => ({ invited: r.invited, ...(r.skipped.length ? { skipped: r.skipped } : {}), ...(unknown.length ? { unknown_usernames: unknown } : {}) }));
        if (failed) return failed;
      } else {
        done.invited = { invited: 0, unknown_usernames: unknown };
      }
    }
    for (const tasterId of args.remove_taster_ids || []) {
      const failed = await step('tasters_removed', await removeTaster(op(ctx), id, tasterId), () => (done.tasters_removed || 0) + 1);
      if (failed) return failed;
    }
    if (args.helper_taster_id !== undefined) {
      const failed = await step('helper', await setHelper(op(ctx), id, args.helper_taster_id), () => (args.helper_taster_id ? 'set' : 'cleared'));
      if (failed) return failed;
    }
    if (args.join_link) {
      const failed = await step('join_link', await setJoinLink(op(ctx), id, { open: args.join_link !== 'closed', reset: args.join_link === 'reset' }), () => args.join_link);
      if (failed) return failed;
    }
    if (args.start) {
      const failed = await step('started', await startTasting(op(ctx), id), () => true);
      if (failed) return failed;
    }
    if (args.close) {
      const failed = await step('closed', await closeTasting(op(ctx), id), () => true);
      if (failed) return failed;
    }
    if (args.delete) {
      const res = await deleteTasting(op(ctx), id);
      if (res.error) return failAfter(res.error);
      return ok('Tasting deleted', { tasting_id: id, deleted: true, ...done });
    }
    if (!Object.keys(done).length) return fail('invalid_input', 'Nothing to change: pass a setting, wines, an order, usernames, a helper, join_link, start, close or delete.');
    // Every step answered with the tasting except an invitation that named nobody known.
    const result = last ? { tasting: last } : await getView(who(ctx), id);
    if (result.error) return failAfter(result.error);
    return sendTasting(ctx, (v) => `"${v.name}" — ${v.status}`, result, { applied: done });
  },
});

registerTool({
  name: 'score_wine',
  title: 'Score a wine in a tasting',
  description:
    'The user\'s own score, note and guess for one glass of a running tasting, by its letter. Only what is sent changes: score null clears the '
    + 'score, note "" the note; a guess is sent whole (null clears it) and holds only what the tasting asks for (get_tasting → guess_fields). The scale is the tasting\'s, or the user\'s own where the tasting allows it (own_scale). A score can change until the host '
    + 'reveals that wine, never after. Send what the user said: never a score or a note of your own making.',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    tasting_id: objectId.describe('From list_tastings'),
    letter: z.string().min(1).max(3).describe('The glass, as get_tasting → glasses names it (A, B, C …)'),
    score: z.number().nullable().optional(),
    scale: z.enum(SCALES).optional().describe('Only where the tasting lets each taster choose (own_scale). It is remembered for the glasses that follow, also when sent with nothing else'),
    note: z.string().max(LIMITS.note).nullable().optional(),
    guess: z.object({ ...FACTS_INPUT, lineup_id: lineupId.optional().describe('In a semi_blind tasting: the wine of the line-up this glass is (get_tasting → flight → lineup_id)') }).nullable().optional()
      .describe('What the user thinks the wine is. Send what the USER said: you may know the wine from their cellar, they are the one guessing'),
  },
  handler: async (args, ctx) => {
    const fields = {};
    for (const key of ['score', 'scale', 'note']) if (args[key] !== undefined) fields[key] = args[key];
    if (args.guess !== undefined) {
      fields.guess = args.guess === null ? null : { ...factsFrom(args.guess), ...(args.guess.lineup_id ? { wine: args.guess.lineup_id } : {}) };
    }
    const res = await saveEntry(op(ctx), who(ctx), args.tasting_id, args.letter, fields);
    if (res.error) return failFrom(res.error);
    const { entry } = res;
    const onlyScale = Object.keys(fields).length === 1 && fields.scale !== undefined;
    const cleared = onlyScale ? `Scoring on the ${fields.scale}-point scale from here on` : 'Entry cleared';
    return ok(entry ? `Wine ${entry.letter}: ${entry.score ?? 'no score'}${entry.note ? ', with a note' : ''}` : cleared, {
      tasting_id: args.tasting_id,
      letter: entry ? entry.letter : args.letter.toUpperCase(),
      score: entry ? entry.score : null,
      scale: entry ? entry.scale : null,
      note: entry ? entry.note || null : null,
      ...(entry && entry.guess ? { guess: factsOut(entry.guess) } : {}),
    });
  },
});

registerTool({
  name: 'reveal_tasting',
  title: 'Reveal wines in a tasting',
  description:
    'Host only: reveals wines — their names and what the group thought of them — and locks their scores for good. Name what to reveal: letters, '
    + 'next (the next hidden glass in letter order), flight (a flight number) or all. When the last wine is revealed the tasting is "revealed" and '
    + 'its members are told. Needs confirm:true after the user said which wines: a reveal cannot be taken back. Check get_tasting → scored_by '
    + 'first and say who has not scored yet.',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    tasting_id: objectId.describe('From list_tastings'),
    letters: z.array(z.string().min(1).max(3)).max(LIMITS.wines).optional(),
    next: z.boolean().optional(),
    flight: z.number().int().min(1).max(LIMITS.flights).optional(),
    all: z.boolean().optional(),
    confirm: z.boolean().optional(),
  },
  handler: async (args, ctx) => {
    if (args.confirm !== true) return fail('invalid_input', 'reveal_tasting needs confirm:true — ask the user first. A reveal locks the scores and cannot be taken back.');
    const what = {};
    if (args.letters?.length) what.letters = args.letters;
    else if (args.next) what.next = true;
    else if (args.flight !== undefined) what.flight = args.flight;
    else if (args.all) what.all = true;
    const res = await revealWines(op(ctx), args.tasting_id, what);
    if (res.error) return failFrom(res.error);
    return sendTasting(ctx, () => (res.revealed.length ? `Revealed ${res.revealed.join(', ')}${res.complete ? ' — every wine is out' : ''}` : 'Nothing was left to reveal there'),
      res, { revealed: res.revealed, complete: res.complete });
  },
});

registerTool({
  name: 'respond_to_tasting',
  title: 'Answer a tasting invitation, join or leave',
  description:
    'The user\'s own place in a tasting: accept or decline an invitation (tasting_id + action), leave a tasting they are in (action leave — their '
    + 'scores and notes go with them; the host cannot leave), or join one by the code of a join link someone gave them (join_code: the last part '
    + 'of the link). Confirm with the user first; declining and leaving are not undone from here.',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    tasting_id: objectId.optional().describe('From list_tastings; with action'),
    action: z.enum(['accept', 'decline', 'leave']).optional(),
    join_code: z.string().min(1).max(64).optional().describe('From a join link, instead of tasting_id + action'),
  },
  handler: async (args, ctx) => {
    if (args.join_code) {
      const res = await joinAsMember(op(ctx), args.join_code.trim().split('/').pop());
      if (res.error) return failFrom(res.error);
      return sendTasting(ctx, (v) => `Joined "${v.name}"`, res);
    }
    if (!args.tasting_id || !args.action) return fail('invalid_input', 'Pass tasting_id with action (accept, decline or leave), or join_code.');
    if (args.action === 'leave') {
      const res = await leaveTasting(op(ctx), who(ctx), args.tasting_id);
      if (res.error) return failFrom(res.error);
      return ok('Left the tasting', { tasting_id: args.tasting_id, left: true });
    }
    const res = await respondToInvitation(op(ctx), args.tasting_id, args.action === 'accept');
    if (res.error) return failFrom(res.error);
    if (res.declined) return ok('Invitation declined', { tasting_id: args.tasting_id, declined: true });
    return sendTasting(ctx, (v) => `Joined "${v.name}"`, res);
  },
});

registerTool({
  name: 'save_tasting_notes',
  title: 'After a tasting: save notes, mark bottles as drunk',
  description:
    'The two questions a member is asked once after a tasting, each answered only with the user\'s own yes or no. save:true writes the evening '
    + 'into their journal — one private entry, a wine a line with their score and note (two entries when the flight is longer than 20 wines) — '
    + 'and puts their score on each bottle of the flight that is their own (one they put in the flight and that belongs to them) and still in '
    + 'the cellar; save:false writes nothing. bottles answers "mark it as drunk?" for a bottle the user put in the flight '
    + '(get_tasting → ask_mark_drunk), by letter: drunk:true marks it drunk on the day of the tasting with their score and note, like '
    + 'consume_bottle (reversible with restore_bottle for 2 days). Nothing in the cellar changes without that yes, and neither question is asked twice.',
  scope: 'write',
  feature: FEATURE,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    tasting_id: objectId.describe('From list_tastings'),
    save: z.boolean().optional().describe('The answer to "save your notes to your cellar?"'),
    bottles: z.array(z.object({ letter: z.string().min(1).max(3), drunk: z.boolean() })).max(LIMITS.wines).optional(),
  },
  handler: async (args, ctx) => {
    if (args.save === undefined && !args.bottles?.length) return fail('invalid_input', 'Pass save (true or false), bottles, or both.');
    const data = { tasting_id: args.tasting_id };
    if (args.save !== undefined) {
      const res = await saveNotes(op(ctx), args.tasting_id, args.save);
      if (res.error) return failFrom(res.error);
      data.notes = { saved: res.saved, journal_entries: res.journalEntries.length, bottles_rated: res.bottlesRated, ...(res.already ? { already_answered: true } : {}) };
    }
    if (args.bottles?.length) {
      data.bottles = [];
      for (const { letter, drunk } of args.bottles) {
        const res = await answerDrunk(op(ctx), args.tasting_id, letter, drunk);
        data.bottles.push(res.error
          ? { letter: letter.toUpperCase(), error: res.error.message }
          : { letter: letter.toUpperCase(), marked_drunk: res.drunk, bottle_id: res.bottleId, ...(res.already ? { already_answered: true } : {}) });
      }
    }
    return ok('Answered', data);
  },
});
