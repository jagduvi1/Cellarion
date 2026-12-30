// wine_fit: ONE wine against the user's own wines, and menu_fit: a whole list of
// them. The REST twins are POST /api/wines/check and /check-list, which an add-on
// with the right wine_match calls: all call services/wineCheck, so an assistant and
// an add-on are told the same facts, here in the MCP's snake_case. An assistant is
// also told a wine that was found by its short name, as a likely one.
//
// services/wineCheck is required lazily (it reaches services/search, the
// ESM-only meilisearch package: see tools/index.js).
const { z } = require('zod');
const { ADDON_LIMITS } = require('../../config/addOnRights');
const { registerTool } = require('../registry');
const { ok, fail } = require('../toolUtil');
const { withinCallBudget } = require('../callBudget');

const DESCRIBED = ['name', 'producer', 'country', 'region', 'appellation', 'type', 'grapes'];
const REFUSAL_CODE = { 400: 'invalid_input', 404: 'not_found', 409: 'conflict' };

// The registry identity as the other tools spell it. Without the keys of
// toolUtil wineSummary that checkWine does not answer (grapes, category): an
// empty list there would read as "no grapes known".
const wineOut = (wine) => ({
  wine_id: wine._id,
  name: wine.name,
  producer: wine.producer,
  type: wine.type,
  country: wine.country?.name || null,
  region: wine.region?.name || null,
  appellation: wine.appellation,
});

const ownedOut = ({ bottles, onOrder, vintages }) => ({
  bottles,
  on_order: onOrder,
  vintages: vintages.map((v) => ({ vintage: v.vintage, bottles: v.bottles, on_order: v.onOrder })),
});

const ratedOut = ({ ratingScale, vintages }) => ({ rating_scale: ratingScale, vintages });

const wishedOut = ({ onWishlist, vintages }) => ({ on_wishlist: onWishlist, vintages });

// Only what was counted: a cellar the user may only view and a rating given in a
// review are not, so never "you have none" or "never rated". Nor "you rated it":
// in a shared cellar somebody else may have (services/wineCheck).
function summaryOf({ wine, owned, rated, wished, fit, likely }) {
  const parts = [];
  if (owned) parts.push(`${owned.bottles ? `${owned.bottles} bottle(s)` : 'none'} in cellars the user owns or may edit`);
  if (owned?.onOrder) parts.push(`${owned.onOrder} on order`);
  if (rated) parts.push(rated.vintages.length ? `${rated.vintages.length} vintage(s) of it rated there` : 'no bottle of it rated there');
  // Not "for 2016": another wish for the wine may name no year.
  const years = wished?.vintages.length ? ` (years named: ${wished.vintages.join(', ')})` : '';
  if (wished) parts.push(wished.onWishlist ? `on the wishlist${years}` : 'not on the wishlist');
  parts.push(fit.percentile === null ? 'closeness not known' : `closer to the user's wines than ${fit.percentile} % of the registry`);
  const label = wine ? `${likely ? 'Probably ' : ''}${[wine.name, wine.producer].filter(Boolean).join(' — ')}` : 'Not in the registry';
  return `${label}: ${parts.join(', ')}`;
}

// A wine found by its short name (services/shortNameMatch): the whole name lets the user see a wrong guess.
const LIKELY = 'The wine was described shortly, and this is the registry wine it most likely is: say its whole name. ';

// What describes a wine, for one and for each of a list.
const describedShape = {
  name: z.string().max(200).optional().describe('Instead of wine_id: the wine name WITHOUT the producer in it'),
  producer: z.string().max(200).optional().describe('Leave out when it cannot be read; never guess one'),
  country: z.string().max(200).optional().describe('Required with name'),
  region: z.string().max(200).optional(),
  appellation: z.string().max(200).optional(),
  type: z.enum(['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified']).optional()
    .describe('Pass it when you know it: a wine the registry does not know gets no closeness without it. Grapes and region make it better'),
  grapes: z.array(z.string().max(200)).max(20).optional(),
};

registerTool({
  name: 'wine_fit',
  title: 'Does this wine fit me? (owned, rated, on the wishlist, close to my wines)',
  description:
    'How ONE wine fits the user, before they buy or order it: do they have it (in cellars the user owns or may ' +
    'edit, and on order), how is it rated there, is it on their wishlist, and how close does it lie to the wines they ' +
    'have and have drunk. For several wines at once, such as a menu, use menu_fit. Call for "would I like this?", "is this one for me?", "should I buy it?", "is this one on my ' +
    'wishlist?", also for a wine read off a shelf, a menu or a web page. ' +
    'Pass wine_id, or describe the wine (name and country, plus producer and whatever else the label says): nothing is ' +
    'created, and no resolve_wine is needed first. When several wines come close the answer is candidates instead: ask ' +
    'the user which one it is and call again with its wine_id. owned and rated are per vintage and never averaged over ' +
    'vintages; in a shared cellar a rating may be somebody else\'s. fit.percentile is closeness, NOT a rating: 90 = ' +
    'closer to the user\'s wines than 90 % of the registry, ' +
    'about 50 = no closer than a wine picked at random. similar_at_home names up to three wines in the user\'s cellars ' +
    'now that are much like this one, the nearest first: good for "I have something like it already" or "you liked ' +
    'your X, this is close to it". An empty list = nothing there is like it, null = it cannot be told. Say' +
    ' it in words, never as points or a predicted rating, and ' +
    'read rated first: a wine the user rated low can still lie close to their other wines. wished.vintages are the years ' +
    'their wishes for it name; empty beside on_wishlist:true means that no single year is known, so say only that it is ' +
    'on the wishlist. A year that is not among them may still be wished for: list_wishlist has each wish, and the rest ' +
    'of the list. fit is null when it cannot be told; fit_missing says why (too_few_wines | type_needed: call again with ' +
    'the type | not_available). For the bottles themselves use search_bottles, with cellar_id for a shared cellar; one ' +
    'the user may only view is not counted here.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    wine_id: z.string().optional().describe('Registry wine id (24-hex) from search_registry, resolve_wine or a bottle\'s wine'),
    ...describedShape,
    none_of_candidates: z.boolean().optional()
      .describe('With a described wine: true when the user says that none of the returned candidates is the wine, or that the likely one is not'),
  },
  handler: async (args, ctx) => {
    const described = Object.fromEntries(DESCRIBED.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
    const isDescribed = Object.keys(described).length > 0;
    if (!args.wine_id && !isDescribed) return fail('invalid_input', 'Provide wine_id, or the wine\'s name and country.');
    if (args.wine_id && isDescribed) return fail('invalid_input', 'Provide wine_id OR a described wine, not both.');

    const { checkWine } = require('../../services/wineCheck');
    const asked = args.wine_id
      ? { wineDefinition: args.wine_id }
      : { newWine: { ...described, ...(args.none_of_candidates ? { confirmCreate: true } : {}) } };
    const r = await checkWine({ req: ctx.req, userId: ctx.user.id, via: 'mcp' }, asked);
    if (!r.ok) return fail(REFUSAL_CODE[r.status] || 'unavailable', r.body.error);

    const { wine, candidates, owned, rated, wished, fit, similar, likely } = r.data;
    if (candidates.length) {
      return ok(`${candidates.length} close candidate(s) — none certain`, {
        candidates: candidates.map((c) => ({ ...wineOut(c.wine), score: c.score })),
        guidance: 'Ask the user which of these it is, then call wine_fit with that wine_id. If it is none of them, '
          + 'send the same description with none_of_candidates:true.',
      });
    }
    return ok(summaryOf(r.data), {
      wine: wine && { ...wineOut(wine), public_url: wine.url },
      ...(likely ? { likely, guidance: `${LIKELY}If the user says it is another wine, send the same description with none_of_candidates:true.` } : {}),
      owned: owned && ownedOut(owned),
      rated: rated && ratedOut(rated),
      wished: wished && wishedOut(wished),
      fit: fit.percentile === null ? null : { percentile: fit.percentile },
      fit_missing: fit.missing,
      similar_at_home: similar && similar.map((one) => ({ ...wineOut(one.wine), owned: ownedOut(one.owned), rated: ratedOut(one.rated) })),
      ...(wine ? {} : {
        guidance: 'The registry does not know this wine, so owned, rated and wished cannot be told. Check the spelling with the '
          + 'user, or look for their bottle with search_bottles (status all).',
      }),
    });
  },
});

const nameOf = (wine) => [wine.producer, wine.name].filter(Boolean).join(' — ');

/** One wine of a list, short: a menu can have fifty. */
function lineOf(asked, result, i) {
  const line = { n: i + 1, asked: nameOf(asked) };
  if (!result.ok) return { ...line, error: result.body.error };
  const { wine, candidates, owned, rated, wished, fit, similar, likely } = result.data;
  const known = likely ? 'likely' : 'sure';
  const match = wine ? known : (candidates.length && 'unsure') || 'unknown';
  return {
    ...line,
    match,
    ...(wine ? {
      wine: wineOut(wine),
      owned: ownedOut(owned),
      rated: ratedOut(rated),
      on_wishlist: wished.onWishlist,
    } : {}),
    ...(candidates.length && !wine ? { candidates: candidates.map((c) => ({ wine_id: c.wine._id, name: nameOf(c.wine) })) } : {}),
    closeness: fit?.percentile ?? null,
    similar_at_home: (similar || []).map((one) => nameOf(one.wine)),
  };
}

registerTool({
  name: 'menu_fit',
  title: 'Which wines on this menu fit me?',
  description:
    'A whole list of wines against the user\'s own, in one call: for a restaurant\'s wine list, a shop\'s shelf or a web page. ' +
    'Read the list yourself (a photo stays with you) and send each wine as { name, producer, country, type, … }, as it is written there; ' +
    `up to ${ADDON_LIMITS.winesPerList} at once, a longer list in parts. Nothing is created. For each wine: match (sure | likely: the registry ` +
    'wine a short name most probably means, so say its whole name | unsure: it may be one of candidates | unknown to the registry), owned and rated in the ' +
    'cellars the user owns or may edit, on_wishlist, closeness and similar_at_home. closeness is how near it lies to the wines they have and have ' +
    'drunk, NOT a rating: 90 = closer than 90 % of the registry, about 50 = like any wine; null = it cannot be told. Say it in words, never as ' +
    'points. Recommend a few, not the whole list: weigh closeness and their ratings with the dish, the price and the occasion, which only you and ' +
    'the user know. Then drink_window_for tells whether the vintage on the menu is ready, and wine_fit gives the details of one.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    wines: z.array(z.object(describedShape)).min(1).max(ADDON_LIMITS.winesPerList)
      .describe('The wines in the order of the list, each with name and country, and the producer and type when known'),
  },
  handler: async (args, ctx) => {
    // A list is the work of that many wine_fit calls, and counts as that many: the call
    // itself was counted as one (mcp/server).
    if (!withinCallBudget(ctx, args.wines.length - 1)) {
      return fail('rate_limited', 'Too many wines asked about in a short time: pause a moment and continue. This protects the shared service.');
    }
    const { checkWines } = require('../../services/wineCheck');
    const results = await checkWines({ req: ctx.req, userId: ctx.user.id, via: 'mcp' }, args.wines.map((newWine) => ({ newWine })));
    const wines = results.map((result, i) => lineOf(args.wines[i], result, i));
    const count = (match) => wines.filter((line) => line.match === match).length;
    const known = count('sure') + count('likely');
    const said = [`${known} of ${wines.length} wine(s) in the registry`];
    if (count('unsure')) said.push(`${count('unsure')} unsure, see candidates`);
    if (count('unknown')) said.push(`${count('unknown')} not known`);
    const failed = wines.filter((line) => line.error).length;
    if (failed) said.push(`${failed} could not be read, see error`);
    return ok(said.join(', '), { wines });
  },
});
