// Sommelier tools: correction proposals — the human-gated tier of registry
// curation: a curator files a field correction, a merge or a not-wine flag
// and an admin reviews the diff (or it applies directly where the rules allow).
//
// Registered where its block sat in somm.js, so the tool order is unchanged.
const { z } = require('zod');
const WineDefinition = require('../../../models/WineDefinition');
const WineCorrectionProposal = require('../../../models/WineCorrectionProposal');
const { registerTool } = require('../../registry');
const { ok, fail, objectId, FIELD_DESCRIPTIONS, SOMM_ROLES, requireSomm, proposalFieldsOut } = require('../../toolUtil');
const { logAudit } = require('../../../services/audit');
const { logAction } = require('../../actionLedger');
const { isValidId } = require('../../../utils/validation');
const { stripHtml } = require('../../../utils/sanitize');
const { identitySnapshot } = require('../../../utils/proposalSnapshot');
const { normalizeString, resolveCountryName } = require('../../../utils/normalize');
const { WINE_COLOURS, colourTypeConflict } = require('../../../utils/wineColour');
const { WINE_TYPES, GRAPES_MAX, GRAPE_NAME_MAX } = require('../../../services/wineProfileOps');
const { otherProducerSpellings, displaySpelling } = require('../../../services/producerSpelling');
const { classifyProposal } = require('../../../services/proposalDirectApply');
const {
  TEXT_FIELDS, EXTRA_FIELDS, STYLE_FIELD, STYLE_TERM_MAX, FIELD_MAX, REASON_MIN, REASON_MAX, URL_MAX,
  readProposedFields, settleClassificationByCountry, settleSweetnessStyle,
} = require('../../../services/proposalFields');
const { WITH_SWEETNESS_STYLE, SWEETNESS_STYLE_POPULATE } = require('../../../config/constants');

// Correction proposals — the human-gated tier of registry curation. Direct
// somm writes cover type/grapes/tasting profile (set_wine_profile, recoverable
// + undoable); IDENTITY fields drive dedup keys, URLs and every owner's
// display, and a curator's assertion about a producer or a name can be
// confidently wrong — so those go through a
// proposal an admin diffs and applies (routes/admin/wineProposals.js), with
// the curator's research preserved as structured data instead of a prose
// ticket the admin re-types.
const PROPOSAL_KINDS = ['field_correction', 'merge', 'non_wine'];
// The proposable fields, their limits and how a proposed value is read are
// the member path's too (services/proposalFields).
const PROPOSAL_ALL_FIELDS = [...TEXT_FIELDS, ...EXTRA_FIELDS, 'sweetness_style'];

const quoted = (names) => names.map((g) => `"${g}"`).join(', ');

/** What a refused reading of proposed_fields (services/proposalFields) says to the curator's assistant. */
function fieldRefusal(refusal) {
  switch (refusal.code) {
    case 'field_too_long':
      return `proposed_fields.${refusal.field} must be at most ${FIELD_MAX} characters.`;
    case 'regulatory_mark':
      return `proposed_fields.classification: "${refusal.value}" is a regulatory mark, not a classification tier — leave classification out, or name the tier as list_classifications has it.`;
    case 'unknown_tier':
      return refusal.message;
    case 'unknown_grapes':
      return `These grape names are not in the taxonomy: ${quoted(refusal.names)}. ` +
        'Check the spelling, or use describe_grape to find the canonical name. A proposal cannot create a variety.';
    case 'grape_name':
      return 'proposed_fields.grapes needs at least one variety name in plain text.';
    case 'no_fields':
      return `field_correction needs at least one non-empty field in proposed_fields (${PROPOSAL_ALL_FIELDS.join(', ')}).`;
    case 'style_shape':
      return 'proposed_fields.sweetness_style needs term (the word, as list_sweetness_terms has it), source and source_url.';
    case 'style_source':
      return 'proposed_fields.sweetness_style.source is "producer" (the producer\'s own wording) or "trade" (a merchant, a critic, a wine database).';
    case 'style_url_required':
      return 'proposed_fields.sweetness_style needs source_url (or evidence_url): the page that names the term for this wine.';
    case 'style_url':
      return 'proposed_fields.sweetness_style.source_url must be an http:// or https:// address with a host and no user name or password.';
    case 'style_refused':
      return `proposed_fields.sweetness_style: ${refusal.message}`;
    // The schema refuses these shapes before the handler runs.
    default:
      return `proposed_fields is not valid (${refusal.code}).`;
  }
}

registerTool({
  name: 'propose_wine_correction',
  title: 'Sommelier: correct an identity field, merge or flag a non-wine',
  description:
    'Files a correction on a registry wine. A correction that only FILLS BLANK appellation, region or classification '
    + 'fields, and does not contradict the wine\'s own name, APPLIES IMMEDIATELY — the reply says "Applied" and gives '
    + 'the applied_note. So does a sweetness_style on a typed wine that has none. A sweetness_style that the label\'s own term, a '
    + 'sweetness word in the wine\'s name or a tier that is sweet by law stands against is REFUSED with the reason, '
    + 'not filed; one on a wine that already has a style, or on a wine with no type, is filed for an admin. A non-wine flag applies immediately too, unless more than three members hold bottles of the '
    + 'row. Everything else is filed for an admin and the reply says "awaiting admin review" with '
    + 'why_reviewed: producer and name (they drive the dedup key and the public URL), country, any OVERWRITE of a '
    + 'field that already has a value, merges, and any appellation that disagrees with an appellation '
    + 'stated in the wine\'s name. That last one is a ROUTING rule, not a verdict — an Australian "Prosecco" really is '
    + 'a King Valley wine and not the Italian DOC, so file it with your evidence and an admin will read it. ' +
    'THIS is the path for the identity fields set_wine_profile deliberately does not cover: producer, name, ' +
    'appellation, region, country and classification (kind "field_correction", region/country as plain names — ' +
    'resolved against the taxonomy when it applies, never minted). Also: kind "merge" when this wine duplicates another ' +
    'registry wine (merge_target_id = the wine that should SURVIVE), and kind "non_wine" when the row is not wine at ' +
    'all (beer/spirits/cider/sake/soft drinks), or nothing on the record or in research shows that it is wine, and ' +
    'should be quarantined out of search and the maturity queue — owners keep their bottles, and an admin can ' +
    'restore it. Always give the reason ' +
    'the somm established, and cite an evidence_url (producer site, appellation register) — evidence is what makes a ' +
    'one-click approval possible. One pending proposal per wine and kind — list_pending_corrections shows what is ' +
    'already filed. MERGE proposals are decided in Admin → Wines on the web, DELIBERATELY not over MCP: a wine ' +
    'merge moves bottles and rewrites references (same stance as taxonomy merge), and the merge DELETES the absorbed '
    + 'record — there is no unmerge. undo_last withdraws a proposal that is still pending; one that already applied is '
    + 'changed by filing a further correction (an applied non-wine flag is lifted by an admin). A producer spelled unlike the rest of that producer in the registry '
    + 'comes back with registry_spellings: use the registry\'s spelling unless it is the wrong one, and say which in '
    + 'the reason.',
  scope: 'write',
  requireRole: SOMM_ROLES,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    wine_id: objectId.describe('From list_maturity_queue, search_registry or get_wine'),
    kind: z.enum(PROPOSAL_KINDS),
    proposed_fields: z.object({
      producer: z.string().min(1).max(FIELD_MAX).optional(),
      name: z.string().min(1).max(FIELD_MAX).optional(),
      appellation: z.string().min(1).max(FIELD_MAX).optional().describe(FIELD_DESCRIPTIONS.appellation),
      region: z.string().min(1).max(FIELD_MAX).optional().describe(FIELD_DESCRIPTIONS.region),
      country: z.string().min(1).max(FIELD_MAX).optional(),
      classification: z.string().min(1).max(FIELD_MAX).optional().describe(FIELD_DESCRIPTIONS.classification),
      type: z.enum(WINE_TYPES).optional(),
      colour: z.enum(WINE_COLOURS).optional(),
      grapes: z.array(z.string().min(1).max(GRAPE_NAME_MAX)).min(1).max(GRAPES_MAX).optional(),
      sweetness_style: z.object({
        term: z.string().min(1).max(STYLE_TERM_MAX),
        source: z.enum(['producer', 'trade']),
        source_url: z.string().max(URL_MAX).optional(),
      }).optional().describe(FIELD_DESCRIPTIONS.sweetnessStyle),
    }).optional().describe('kind "field_correction" only: the corrected value per field (omit fields that are right). Region/country as plain names. `type` is the wine colour/style; `colour` is the colour of a sparkling, dessert or fortified wine (a sparkling rosé is type "sparkling", colour "rosé"); `grapes` REPLACES the whole variety list (send every variety the wine has, not just the added one) and each name must already exist in the taxonomy — synonyms resolve, unknown names are refused so an approval can never mint a variety. A BRAND THAT CHANGED HANDS: registry wines are vintage-neutral, so a producer that was acquired has no single true value. The convention is CURRENT OWNER WINS — put today\'s owner in `producer` and record the predecessor in the reason, e.g. "ZAREA acquired the brand from Domeniile Tohani in 2019". An ESTATE that is the same one under a new name is no correction at all: connect the two names with connect_producer_names. Do not uphold a suspect flag on a wine whose producer is knowable just because ownership moved: that leaves a permanent cannot-identify caveat on an identifiable wine and inflates the residue count the scaling review reads.'),
    merge_target_id: objectId.optional().describe('kind "merge" only: the duplicate\'s SURVIVING wine — must differ from wine_id'),
    evidence_url: z.string().max(URL_MAX).optional()
      .describe('http(s) URL backing the claim — cite one whenever the somm has it; it is what makes approval fast'),
    reason: z.string().min(REASON_MIN).max(REASON_MAX)
      .describe('What is wrong and how the somm verified the fix — the admin reads this verbatim'),
  },
  handler: async (args, ctx) => {
    const denied = requireSomm(ctx);
    if (denied) return denied;

    // Same reason hygiene as reject_price_request: plain text only, bounded
    // even after strip — the admin reads it verbatim in the review diff.
    const reason = stripHtml(typeof args.reason === 'string' ? args.reason : '');
    if (!reason || reason.length < REASON_MIN) {
      return fail('invalid_input', `reason must be at least ${REASON_MIN} characters of plain text (HTML is stripped) — say what is wrong and how it was verified.`);
    }
    if (reason.length > REASON_MAX) {
      return fail('invalid_input', `reason must be at most ${REASON_MAX} characters.`);
    }
    if (!PROPOSAL_KINDS.includes(args.kind)) {
      return fail('invalid_input', `kind must be one of: ${PROPOSAL_KINDS.join(', ')}`);
    }

    let evidenceUrl = '';
    if (args.evidence_url !== undefined && args.evidence_url !== null) {
      evidenceUrl = String(args.evidence_url).trim();
      if (evidenceUrl && !/^https?:\/\//i.test(evidenceUrl)) {
        return fail('invalid_input', 'evidence_url must be an http:// or https:// URL.');
      }
      if (evidenceUrl.length > URL_MAX) {
        return fail('invalid_input', `evidence_url must be at most ${URL_MAX} characters.`);
      }
    }

    // Per-kind shape: refuse mixed payloads loudly rather than silently
    // dropping fields the model believed would ride along.
    let proposedFields = null;
    // The cleaned classification as sent, resolved again once the wine (and so
    // its country) is loaded.
    let classificationTier = null;
    if (args.kind === 'field_correction') {
      if (args.merge_target_id) {
        return fail('invalid_input', 'merge_target_id only applies to kind "merge" — file a separate merge proposal.');
      }
      // One reading of the proposed values for both doors
      // (services/proposalFields): plain text, a classification resolved
      // against the registry's list, grapes against the taxonomy, so the
      // curator finds out now rather than when an admin tries to approve.
      // The style in the service's own shape; its link falls back to
      // evidence_url (services/proposalFields readProposedFields).
      const { sweetness_style: styleArg, ...src } = args.proposed_fields || {};
      if (styleArg) src[STYLE_FIELD] = { term: styleArg.term, source: styleArg.source, url: styleArg.source_url };
      const read = await readProposedFields(src, { grapesMax: GRAPES_MAX, styleUrl: evidenceUrl });
      if (!read.ok) return fail('invalid_input', fieldRefusal(read));
      proposedFields = read.proposedFields;
      classificationTier = read.classificationTier;
    } else {
      if (args.proposed_fields && Object.keys(args.proposed_fields).length > 0) {
        return fail('invalid_input', 'proposed_fields only applies to kind "field_correction" — file a separate field_correction proposal.');
      }
      if (args.kind === 'merge') {
        if (!args.merge_target_id) {
          return fail('invalid_input', 'kind "merge" needs merge_target_id — the registry wine this duplicate should be merged INTO.');
        }
        // Canonical forms: an id in another letter case is the same wine.
        if (String(args.merge_target_id).toLowerCase() === String(args.wine_id).toLowerCase()) {
          return fail('invalid_input', 'merge_target_id must be a DIFFERENT wine — a wine cannot merge into itself.');
        }
      } else if (args.merge_target_id) {
        return fail('invalid_input', 'merge_target_id only applies to kind "merge".');
      }
    }

    if (!isValidId(args.wine_id)) return fail('invalid_input', 'wine_id must be a 24-hex id.');
    // With the sweetness style: a proposed style is held against the one the
    // wine carries, and the snapshot records it.
    const wine = await WineDefinition.findById(args.wine_id).select(WITH_SWEETNESS_STYLE)
      .populate('country', 'name').populate('region', 'name').populate('grapes', 'name').populate(SWEETNESS_STYLE_POPULATE);
    // A user's private draft is nobody's curation work.
    if (!wine || wine.draft === true) return fail('not_found', 'No such wine. Use search_registry to find it.');

    // A word two tier systems share is settled by the wine's country, the
    // country approval resolves in.
    if (proposedFields) await settleClassificationByCountry(proposedFields, classificationTier, wine);
    // A sweetness style is held against the wine now: what the write rule
    // would refuse at approval is said while the curator can still change it.
    if (proposedFields) {
      const style = await settleSweetnessStyle(proposedFields, wine);
      if (!style.ok) return fail('invalid_input', fieldRefusal(style));
    }

    // Same rule the user path applies at filing (wineProposalOps): a colour on
    // a wine this proposal leaves red/white/rosé would be "approved" and then
    // skipped at apply — refuse it now, while the curator can still add the type.
    if (proposedFields?.colour) {
      const colourErr = colourTypeConflict(proposedFields.type || wine.type, proposedFields.colour);
      if (colourErr) return fail('invalid_input', colourErr);
    }

    let target = null;
    if (args.kind === 'merge') {
      if (!isValidId(args.merge_target_id)) return fail('invalid_input', 'merge_target_id must be a 24-hex id.');
      target = await WineDefinition.findById(args.merge_target_id).select('name producer draft');
      if (!target || target.draft === true) return fail('not_found', 'No registry wine with that merge_target_id. Use search_registry to find the surviving wine.');
    }

    // Identity fields as they stand NOW (region/country as display names) —
    // the admin diff renders against live values and uses this to show drift.
    // One shape for both sides of that check (utils/proposalSnapshot).
    const currentSnapshot = identitySnapshot(wine);

    let proposal;
    try {
      proposal = await WineCorrectionProposal.create({
        proposer: ctx.user.id,
        wineDefinition: wine._id,
        kind: args.kind,
        ...(proposedFields ? { proposedFields } : {}),
        ...(target ? { mergeTargetId: target._id } : {}),
        ...(evidenceUrl ? { evidenceUrl } : {}),
        reason,
        currentSnapshot,
      });
    } catch (err) {
      // The one-pending-per-(wine, kind) partial unique index — a clean
      // conflict, not a stack trace, when a proposal is already waiting.
      if (err?.code === 11000) {
        return fail('conflict', `A pending ${args.kind} proposal already exists for this wine — an admin has not reviewed it yet. Wait for that decision instead of re-filing.`);
      }
      throw err;
    }

    logAudit(ctx.req, 'somm.wineProposal.create',
      { type: 'wine', id: wine._id },
      {
        proposalId: proposal._id, kind: args.kind,
        wine: `${wine.producer} — ${wine.name}`,
        ...(target ? { mergeTargetId: target._id } : {}),
        via: 'mcp',
      });

    // SELF-APPLY. A correction that only FILLS BLANKS on
    // reversible fields, and does not contradict the wine's own name, applies
    // on filing instead of waiting for an admin — see
    // services/proposalDirectApply for why that line and not another.
    //
    // The proposal row is still written first and still carries the reason and
    // evidence: oversight moves from approve-BEFORE to review-AFTER, it does
    // not disappear. Applying through the admin review's own approveProposal
    // (rather than a second write path) is what keeps canonicalization, the
    // dedup key, the search/embed/IndexNow follow-through and the re-enrich
    // identical between the two doors.
    //
    // A non-wine flag takes the same door: the quarantine is one
    // reversible flag, and classifyProposal keeps the gate only for a row
    // several members hold.
    let applied = null;
    let reviewReason = null;
    if (args.kind === 'field_correction' || args.kind === 'non_wine') {
      // Required lazily: the decision service loads the search client and
      // most of the registry write path, which only a proposal that applies
      // without review needs.
      const { approveProposal } = require('../../../services/wineProposalDecisionOps');
      const verdict = await classifyProposal(wine, args.kind, proposedFields);
      if (verdict.direct) {
        // approveProposal reads req.user.id for decidedBy and for its audit
        // attribution. ctx.req IS the express req on every real call; the
        // fallback keeps unit contexts (ctx.req: null) working.
        const asReq = ctx.req && ctx.req.user ? ctx.req : { user: { id: ctx.user.id } };
        try {
          // A field correction applies only while the row holds the fields
          // judged above (approveProposal onlyFields): nothing amended in
          // between rides along, and a style never replaces one that arrived
          // meanwhile.
          const outcome = args.kind === 'field_correction'
            ? await approveProposal(proposal._id, asReq, { onlyFields: Object.keys(proposedFields) })
            : await approveProposal(proposal._id, asReq);
          if (outcome.status === 200) {
            applied = outcome.body?.appliedNote || 'Applied';
          } else {
            // The proposal stays pending and an admin picks it up — a failed
            // self-apply must never look like a success to the curator.
            console.warn(`[somm] self-apply declined for proposal ${proposal._id}: ${outcome.status} ${outcome.body?.error || ''}`);
          }
        } catch (err) {
          console.error(`[somm] self-apply threw for proposal ${proposal._id}:`, err.message);
        }
      } else {
        // In this tool's own field name.
        reviewReason = String(verdict.reason || '').replace(/sweetnessStyle/g, 'sweetness_style');
      }
    }

    // A producer spelled unlike the rest of that producer in the registry
    // (same key, same country) — said now, while the curator can still
    // re-file with the registry's spelling; otherwise the admin has to pick
    // one at approval (routes/admin/wineProposals), or the producer splits.
    // Judged where the wine will BE: a proposed country moves it into that
    // country's spellings (the same bucket the approve checks).
    let registrySpellings = [];
    if (!applied && args.kind === 'field_correction' && (proposedFields?.producer || proposedFields?.country)) {
      const producer = proposedFields.producer ? proposedFields.producer.trim() : wine.producer;
      const currentCountry = wine.country?._id || wine.country;
      let country = currentCountry;
      if (proposedFields.country) {
        const Country = require('../../../models/Country');
        const doc = await Country.findOne({ normalizedName: normalizeString(resolveCountryName(proposedFields.country)) });
        if (doc) country = doc._id;
      }
      if (displaySpelling(producer) !== displaySpelling(wine.producer) || String(country) !== String(currentCountry)) {
        registrySpellings = await otherProducerSpellings(producer, country, { excludeWineId: wine._id });
      }
    }

    const kindLabel = args.kind === 'merge'
      ? `merge into ${target.producer ? `${target.producer} — ` : ''}${target.name}`
      : args.kind === 'non_wine' ? 'non-wine quarantine' : 'identity-field correction';
    const envelope = applied ? {
      summary: `Applied to ${wine.producer} — ${wine.name}: ${applied}`,
      data: {
        proposal_id: proposal._id,
        wine_id: wine._id,
        kind: args.kind,
        status: 'approved',
        ...(proposedFields ? { proposed_fields: proposalFieldsOut(proposedFields) } : {}),
        evidence_url: evidenceUrl || null,
        applied_note: applied,
        ...(args.kind === 'non_wine' ? {
          note: 'Quarantined now: the row is gone from registry search and the maturity queue. Owners keep their '
            + 'bottles, and a member who adds the same drink again lands on this hidden row. The proposal is kept '
            + 'with your reason so an admin can review it afterwards.',
          undo: 'This is already applied — an admin restores it as wine in Admin → Wines → Proposals (Decided).',
        } : {
          note: 'Live on the wine now. Blank identity fields that agree with the name, and a sweetness style on a '
            + 'wine that has none, apply on filing; '
            + 'the proposal is kept with your reason so an admin can review it afterwards.',
          undo: 'This is already applied — file a further correction to change it again.',
        }),
      },
    } : {
      summary: `Proposal filed: ${kindLabel} for ${wine.producer} — ${wine.name} (awaiting admin review)`,
      data: {
        proposal_id: proposal._id,
        wine_id: wine._id,
        kind: args.kind,
        status: 'pending',
        ...(proposedFields ? { proposed_fields: proposalFieldsOut(proposedFields) } : {}),
        ...(target ? { merge_target: { wine_id: target._id, name: target.name, producer: target.producer || null } } : {}),
        evidence_url: evidenceUrl || null,
        ...(reviewReason ? { why_reviewed: reviewReason } : {}),
        ...(registrySpellings.length ? {
          registry_spellings: registrySpellings,
          spelling_note: `The registry already spells this producer ${registrySpellings.map((s) => `"${s.spelling}" (${s.count} wine${s.count === 1 ? '' : 's'})`).join(', ')}. `
            + 'If that spelling is right, withdraw this with undo_last and re-file using it. If yours is right, say so in '
            + 'the reason — the admin can rename them all when approving. If they are different producers, say that.',
        } : {}),
        note: 'Nothing has changed — the wine stays as-is until an admin reviews the diff and approves.',
        undo: 'undo_last withdraws the proposal while it is still pending',
      },
    };
    await logAction(ctx, {
      tool: 'propose_wine_correction',
      action: 'somm_proposal',
      detail: { proposalId: String(proposal._id), wineId: String(wine._id), kind: args.kind },
      result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});
