// Sommelier tools: the names of a producer. An estate that was renamed, or that is known by
// two names, is one producer here (models/ProducerNames): connected once, every label,
// search and add finds its wines by any of them.
const { z } = require('zod');
const Country = require('../../../models/Country');
const { registerTool } = require('../../registry');
const { ok, fail, SOMM_ROLES, requireSomm } = require('../../toolUtil');
const { connectProducerNames, disconnectProducerNames, listProducerNames, MOST_RENAMED, MOST_A_DAY } = require('../../../services/producerNamesOps');
const { normalizeString, resolveCountryName } = require('../../../utils/normalize');
const { stripHtml } = require('../../../utils/sanitize');

const NAME_MAX = 200;
const NOTE_MAX = 300;
const producerName = z.string().min(1).max(NAME_MAX);

const countryId = async (name) => (await Country.findOne({ normalizedName: normalizeString(resolveCountryName(name)) }).select('_id').lean())?._id;
const noCountry = (name) => fail('not_found', `No country "${name}" in the taxonomy. Use its English name.`);

const told = ({ name, others, renamed, clashes }) => ({
  producer: name,
  other_names: others.map((one) => ({ name: one.name, kind: one.kind, last_vintage: one.lastVintage ?? null, source_url: one.sourceUrl })),
  renamed_wines: renamed.map(({ wineId, name: wine }) => ({ wine_id: wineId, name: wine })),
  possible_doubles: clashes.map(({ wineId, name: wine, twinId }) => ({ wine_id: wineId, name: wine, same_as_wine_id: twinId })),
});
const wines = (count) => `${count} wine${count === 1 ? '' : 's'}`;
const doublesNote = (count) => (count
  ? ` ${wines(count)} kept the old name, because the registry has the same wine under the new one: file each with propose_wine_correction kind "merge" (possible_doubles).` : '');

registerTool({
  name: 'connect_producer_names',
  title: 'Sommelier: two names of one producer',
  description:
    'Records that a producer has another name: an estate that was renamed (Château de Santenay is Philippe le Hardi today) or one '
    + 'known by two names. From then on a label, a search and an add find its wines by either name, and nobody makes the same wine '
    + 'twice. The registry\'s wines under the other name get current_name, applied at once; members\' bottles and cellars do not change, '
    + 'and a bottle of an older vintage shows the older name when last_vintage is known. '
    + 'ONLY for one and the same estate, with a page that says so: the estate\'s own site, an importer or a guide that names both. NOT for '
    + 'two spellings of one name (propose_wine_correction), a second label or a brand of the same house, a négociant line beside a domaine, '
    + 'an estate that was split or bought and goes on under both names as different wines, or two estates that only sound alike. If you '
    + 'cannot find a source, leave them apart: a wrong connection sends other people\'s wines to the wrong record. '
    + `Call it with preview: true first and look at the wines it would rename. At most ${MOST_RENAMED.curator} wines in one go, and ${MOST_A_DAY} connections a day. `
    + 'possible_doubles are wines that would become the same as another: they are left alone, and each is a merge to file. Send the same '
    + 'names again to correct the year or the source. disconnect_producer_names takes it back.',
  scope: 'write',
  requireRole: SOMM_ROLES,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    current_name: producerName.describe('The name in use today, as its label prints it'),
    other_name: producerName.describe('The former or second name'),
    kind: z.enum(['former', 'also']).optional().describe('"former" (default): it was called this before. "also": both names are in use'),
    last_vintage: z.number().int().optional().describe('kind "former" only: the last vintage whose label has the former name. Leave it out unless a source or a label tells; never a guess'),
    country: z.string().min(1).max(100).describe('The producer\'s country, in English'),
    source_url: z.string().min(1).max(2000).describe('The page that names both as one estate'),
    note: z.string().max(NOTE_MAX).optional().describe('What the source says, in a few words'),
    preview: z.boolean().optional().describe('true: only tell what would happen'),
  },
  handler: async (args, ctx) => {
    const denied = requireSomm(ctx);
    if (denied) return denied;
    const country = await countryId(args.country);
    if (!country) return noCountry(args.country);
    const result = await connectProducerNames({
      name: args.current_name, other: args.other_name, kind: args.kind || 'former', lastVintage: args.last_vintage ?? null,
      countryId: country, sourceUrl: args.source_url, note: stripHtml(args.note || '') || null,
    }, ctx.req, { dryRun: args.preview === true, asAdmin: ctx.user.roles?.includes('admin') });
    if (result.error) return fail(result.error.code, result.error.message);
    const count = wines(result.renamed.length);
    return ok(
      (args.preview ? `Nothing is changed yet. ${count} would be stored under "${result.name}".` : `"${args.other_name}" is now another name of "${result.name}". ${count} got that name.`)
        + doublesNote(result.clashes.length),
      told(result),
    );
  },
});

registerTool({
  name: 'disconnect_producer_names',
  title: 'Sommelier: take a second name of a producer back',
  description:
    'Undoes connect_producer_names for one name: they are two producers again, and the wines that got the current name by connecting them '
    + 'have their own back. Bottles that members added meanwhile stay where they are, so do it as soon as a connection turns out wrong.',
  scope: 'write',
  requireRole: SOMM_ROLES,
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    other_name: producerName.describe('The former or second name, from list_producer_names'),
    country: z.string().min(1).max(100).describe('The producer\'s country, in English'),
  },
  handler: async (args, ctx) => {
    const denied = requireSomm(ctx);
    if (denied) return denied;
    const country = await countryId(args.country);
    if (!country) return noCountry(args.country);
    const result = await disconnectProducerNames({ other: args.other_name, countryId: country }, ctx.req);
    if (result.error) return fail(result.error.code, result.error.message);
    return ok(`"${args.other_name}" and "${result.name}" are two producers again. ${wines(result.renamed.length)} got the own name back.`, told(result));
  },
});

registerTool({
  name: 'list_producer_names',
  title: 'Sommelier: producers with more than one name',
  description:
    'The producers that connect_producer_names has given another name, with the source of each, the last changed first. Look here before '
    + 'connecting two names, and when a producer on a label is not the one on the record.',
  scope: 'read',
  requireRole: SOMM_ROLES,
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    query: z.string().max(NAME_MAX).optional().describe('A part of any of the names'),
    limit: z.number().int().min(1).max(100).default(20),
    offset: z.number().int().min(0).default(0),
  },
  handler: async (args, ctx) => {
    const denied = requireSomm(ctx);
    if (denied) return denied;
    const { total, rows } = await listProducerNames(args);
    return ok(`${total} producer${total === 1 ? '' : 's'} with more than one name (showing ${rows.length})`, rows.map((row) => ({
      producer: row.name,
      country: row.country?.name || null,
      other_names: row.others.map((one) => ({
        name: one.name, kind: one.kind, last_vintage: one.lastVintage ?? null, source_url: one.sourceUrl, note: one.note || null,
        connected_at: one.connectedAt, renamed_wines: one.renamed.length,
      })),
    })), { page: { total, limit: args.limit, offset: args.offset } });
  },
});
