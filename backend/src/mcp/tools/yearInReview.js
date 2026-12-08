// "Your year in wine" for the AI: the same summary as the app's page
// (services/yearInWine — GET /api/stats/year-in-wine is the REST twin).
// The cost figures sit behind a "do you dare?" cover in the app, so here they
// come only when asked for (include_cost).
const { z } = require('zod');
const { registerTool } = require('../registry');
const { ok, fail } = require('../toolUtil');
const { computeYearInWine } = require('../../services/yearInWine');

const bottleOut = (b) => (b ? {
  bottle_id: b.id, cellar_id: b.cellarId, name: b.name, producer: b.producer, vintage: b.vintage, type: b.type,
} : null);

/** The summary in the MCP's snake_case, the money only when asked for. */
function toolShape(y, includeCost) {
  const data = {
    year: y.year,
    level: y.level,
    joined_this_year: y.joinedThisYear,
    opened: y.opened,
    drunk_by_month: y.drankByMonth,
    drunk_by_type: y.drankByType,
    drunk_by_country: y.drankByCountry,
    vintage_years: y.vintageYears,
    added: { total: y.added.total, still_in_cellar: y.added.stillInCellar, net: y.added.net },
    favourites: y.favourites && {
      grape: y.favourites.grape,
      region: y.favourites.region,
      country: y.favourites.country,
      countries: y.favourites.countries,
      top_grapes: y.favourites.topGrapes,
      top_regions: y.favourites.topRegions,
      top_countries: y.favourites.topCountries,
    },
    best_bottle: y.best && { ...bottleOut(y.best.bottle), rating: y.best.rating, rating_scale: y.best.ratingScale, note: y.best.note },
    oldest_vintage: y.oldest && { ...bottleOut(y.oldest.bottle), age_when_drunk: y.oldest.age },
    longest_held: y.longestHeld && { ...bottleOut(y.longestHeld.bottle), days: y.longestHeld.days },
    drinking_window: y.window && {
      with_window: y.window.withWindow,
      in_window: y.window.inWindow,
      at_peak: y.window.atPeak,
      too_young: y.window.tooYoung,
      past: y.window.past,
    },
  };
  if (includeCost) {
    data.currency = y.currency;
    data.cost = y.money && {
      spent: y.money.spent,
      drank: {
        amount: y.money.drank.amount,
        priced: y.money.drank.priced,
        of: y.money.drank.of,
        per_bottle: y.money.drank.perBottle,
        per_glass: y.money.drank.perGlass,
      },
      gifted: y.money.gifted,
      priciest: y.money.priciest && { ...bottleOut(y.money.priciest.bottle), price: y.money.priciest.price },
    };
  }
  return data;
}

registerTool({
  name: 'year_in_review',
  title: 'Your year in wine',
  description:
    'The user\'s calendar year in wine, from their own bottles: bottles opened (drank / gifted / sold), bottles ' +
    'added and how the cellar grew, the favourite grape, region and country of what was drunk (with the top five ' +
    'of each), the bottles drunk per month (drunk_by_month: January first), per wine type and per country, the ' +
    'ages of everything drunk added up (vintage_years: total years over the bottles with a vintage), the best ' +
    'bottle (highest rating given when drinking, with the user\'s note), the oldest vintage opened, the ' +
    'longest-held bottle, and how many were drunk inside their drinking window (counts only). Call for "how was ' +
    'my year in wine", "what did I drink last year", "my wine year in review". A year is told when it is over: ' +
    'it opens on 1 January, and the running year is refused until then (list_history has what was drunk in ' +
    'it). level = full (5+ bottles drunk), short (a smaller year) or none. ' +
    'The money (spent on the cellar, drunk in cost, gifted, per bottle and glass, the ' +
    'priciest bottle) comes only with include_cost:true — the app keeps it behind a "do you dare to see it?" ' +
    'cover, so ask the user before reading it out. Each money figure carries priced/of: how many of its bottles ' +
    'had a price.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    year: z.number().int().optional()
      .describe('A calendar year that is over. Default: the last one. The running year opens on 1 January.'),
    time_zone: z.string().max(64).optional()
      .describe('IANA time zone the year is counted in (e.g. Europe/Stockholm); default UTC.'),
    include_cost: z.boolean().optional()
      .describe('Add the money figures. Ask the user first: some would rather not know.'),
  },
  handler: async (args, ctx) => {
    const result = await computeYearInWine({ userId: ctx.user.id, year: args.year, timeZone: args.time_zone });
    if (!result.ok) return fail('invalid_input', result.message);
    const y = result.year;
    const summary = y.level === 'none'
      ? `Nothing opened or added in ${y.year}`
      : `${y.year}: ${y.opened.drank} bottle(s) drunk, ${y.added.total} added`;
    return ok(summary, toolShape(y, args.include_cost === true));
  },
});

module.exports = { toolShape };
