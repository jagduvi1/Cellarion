// Public key vocabulary + values over MCP. All semantics live in
// services/registryDataOps.js, shared with routes/registryData.js and
// routes/admin/registryData.js. Users propose keys and suggest values;
// admins decide — nothing auto-applies to the registry.
const { z } = require('zod');
const { registerTool } = require('../registry');
const ops = require('../../services/registryDataOps');
const { ok, fail, objectId } = require('../toolUtil');
const { TYPES } = require('../../utils/personalDataTypes');
// A suggestion or key proposal cannot be withdrawn, so a retry after an
// ambiguous transport failure must be safe: idempotency_key claims/replays
// through the ledger.
const { logAction, replay } = require('../actionLedger');
// The replayable body stored on the ledger row: what ok() serialises.
const envelopeOf = (summary, data) => ({ summary, data });
const IDEMPOTENCY_KEY = z.string().max(100).optional()
  .describe('Unique key: a retry with the same key returns the original result instead of filing again');
const RETRY_NOTE = (readBack) =>
  `Cannot be unsent. Pass an idempotency_key (any unique string) so a retry after a transport error replays the ` +
  `original result instead of filing twice; on a transport error WITHOUT a key, read back with ${readBack} before retrying.`;

const FAIL_CODE = {
  invalid: 'invalid_input',
  limit: 'rate_limited',
  banned: 'forbidden_scope',
  not_found: 'not_found',
  conflict: 'conflict',
  in_use: 'conflict',
};
const svcFail = (r) => fail(FAIL_CODE[r.code] || 'invalid_input', r.message);
const NO_SOURCE_WARNING =
  'No source given (no evidence_url, no reason). The admin publishes only values printed on this bottle\'s label or ' +
  'on a page for this wine; a value without a source is usually rejected.';

registerTool({
  name: 'get_wine_public_data',
  title: 'Public data fields on a registry wine',
  description:
    'The accepted public key vocabulary (ABV etc.) with each key\'s published value for this wine — blanks included, ' +
    'because a visible gap is an invitation to contribute. Also returns the user\'s own pending suggestions. ' +
    'Values are per wine with per-VINTAGE overrides: pass the bottle\'s vintage and each field resolves to that ' +
    'vintage\'s override when one is published, else the wine-wide default (applies_to says which); wine_value and ' +
    'overrides expose both layers.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    wine_id: objectId,
    vintage: z.string().max(10).optional().describe('The bottle\'s vintage (YYYY) — resolves that year\'s override'),
  },
  handler: async (args, ctx) => {
    const result = await ops.dataForWine(args.wine_id, ctx.user.id, { roles: ctx.user.roles, vintage: args.vintage });
    if (!result.ok) return svcFail(result);
    const fields = result.fields.map((f) => ({
      key_id: f.key._id,
      key: f.key.name,
      type: f.key.type,
      unit: f.key.unit,
      ...(f.key.enumOptions ? { options: f.key.enumOptions } : {}),
      value: f.value,
      // 'YYYY' = this vintage's override; 'all vintages' = the wine-wide
      // default; null = blank.
      applies_to: f.resolvedFrom === 'vintage' ? f.resolvedVintage : (f.resolvedFrom === 'wine' ? 'all vintages' : null),
      wine_value: f.wineValue,
      overrides: f.overrides,
      // Who supplied a value is not something a reader is told (services/
      // registryDataOps does not even load it). The FIELD stays, always null:
      // docs/mcp-versioning.md forbids removing a response field within a
      // major line, it is nullable, and an agent wired against it keeps
      // parsing. Drop it only with the next major line.
      contributed_by: null,
      // A pending suggestion (anyone's) holds this slot's one review slot —
      // do not file another for the same slot; it would only conflict.
      suggestion_pending: f.hasPendingSuggestion,
      my_pending_suggestion: f.mySuggestion ? f.mySuggestion.value : null,
      my_pending_suggestion_vintage: f.mySuggestion ? f.mySuggestion.vintage : null,
    }));
    const forWhom = result.vintage ? ` (resolved for vintage ${result.vintage})` : '';
    return ok(`${fields.length} public field(s), ${fields.filter((f) => f.value !== null).length} filled for this wine${forWhom}`, { fields, vintage: result.vintage });
  },
});

registerTool({
  name: 'suggest_wine_public_value',
  title: 'Suggest a value for a public data field (admin-reviewed)',
  description:
    'Files a value suggestion for an ACCEPTED public key on a registry wine (key_id from get_wine_public_data). ' +
    'The value is validated against the key\'s type; an admin publishes or rejects it — nothing auto-applies. ' +
    'Confirm the value with the user first. Daily budget shared with suggest_wine_correction and propose_registry_key. ' +
    'SOURCE RULE: file only a value you can point to — printed on a photo of THIS bottle\'s label you have seen, or ' +
    'on a page that gives it for this wine (and vintage): pass that page as evidence_url, and say in `reason` exactly ' +
    'where it is printed ("back label photo", "producer technical sheet 2019"). Never file a value that is typical for ' +
    'the appellation, region or style (a Bordeaux is usually cork, a Saint-Estèphe usually 13 %), a figure from ' +
    'memory, or the user\'s own notes or another app\'s data unchecked: these are guesses, and the admin rejects ' +
    'them. If you cannot point to the source, do not file it; the user can keep it in their personal fields. ' +
    'VINTAGE RULE: pass `vintage` whenever the figure comes from the user\'s own bottle, a label, or a retailer ' +
    'page for one year — it then applies to that vintage only, which is never wrong. Omit `vintage` ONLY for the ' +
    'producer\'s general spec that holds for every year (a technical sheet). When in doubt, pass the vintage. ' +
    RETRY_NOTE('get_wine_public_data'),
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    wine_id: objectId,
    key_id: objectId,
    value: z.union([z.string().max(500), z.number(), z.boolean()]),
    vintage: z.string().max(10).optional().describe('YYYY — the bottling this figure is true for; omit for a producer-wide spec'),
    reason: z.string().max(1000).optional().describe('Where the value is printed: "back label photo", "producer technical sheet 2019" … — not "verified" or "typical"'),
    evidence_url: z.string().max(500).optional().describe('The page that prints this value for this wine (and vintage)'),
    idempotency_key: IDEMPOTENCY_KEY,
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'suggest_wine_public_value');
    if (replayed) return replayed;

    const result = await ops.suggestValue(
      ctx.user.id,
      {
        wineId: args.wine_id, keyId: args.key_id, value: args.value, vintage: args.vintage,
        reason: args.reason, evidenceUrl: args.evidence_url,
      },
      { via: 'mcp', req: ctx.req }
    );
    if (!result.ok) return svcFail(result);
    const slot = result.value.vintage ? `for vintage ${result.value.vintage}` : 'for all vintages';
    const envelope = result.applied
      // A server that does not review contributions published it as suggested.
      ? envelopeOf(`Published ${result.value.key.name} = ${JSON.stringify(result.value.value)} ${slot} (this server does not review contributions)`, {
        value_id: result.value._id,
        vintage: result.value.vintage,
        status: 'published',
      })
      : envelopeOf(`Suggested ${result.value.key.name} = ${JSON.stringify(result.value.value)} ${slot} (admin will review)`, {
        value_id: result.value._id,
        vintage: result.value.vintage,
        status: 'suggested',
      });
    await logAction(ctx, {
      tool: 'suggest_wine_public_value', action: 'suggest_value',
      detail: { wineId: String(args.wine_id), keyId: String(args.key_id), valueId: String(result.value._id), vintage: result.value.vintage || null },
      idempotencyKey: args.idempotency_key || null, result: envelope,
    });
    // A suggestion that names no source at all is filed (dropping it would
    // narrow accepted input), but the model is told at once why it will
    // likely be rejected.
    const noSource = !args.evidence_url && !(args.reason && args.reason.trim());
    return ok(envelope.summary, envelope.data, noSource ? { warnings: [NO_SOURCE_WARNING] } : {});
  },
});

registerTool({
  name: 'propose_registry_key',
  title: 'Propose a NEW public data field (admin-reviewed)',
  description:
    'Proposes a new key for the shared public vocabulary — name, a type from the shared type system ' +
    `(${TYPES.join(' | ')}, unit on numeric keys, options on enum keys) and a rationale for why it deserves to be ` +
    'first-class. Creating a public key is a curated act: an admin accepts it before anyone can suggest values. ' +
    'Check get_wine_public_data first — the key may already exist. ' + RETRY_NOTE('get_wine_public_data'),
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    name: z.string().trim().min(1).max(60),
    type: z.enum(TYPES),
    unit: z.string().max(20).optional(),
    enum_options: z.array(z.string().max(40)).min(2).max(20).optional(),
    rationale: z.string().min(10).max(1000),
    idempotency_key: IDEMPOTENCY_KEY,
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'propose_registry_key');
    if (replayed) return replayed;

    const result = await ops.proposeKey(
      ctx.user.id,
      { name: args.name, type: args.type, unit: args.unit, enumOptions: args.enum_options, rationale: args.rationale },
      { via: 'mcp', req: ctx.req }
    );
    if (!result.ok) return svcFail(result);
    const envelope = result.applied
      // A server that does not review contributions accepted it as proposed.
      ? envelopeOf(`Added public key "${result.key.name}" (${result.key.type}) — this server does not review contributions`, {
        key_id: result.key._id,
        status: 'accepted',
      })
      : envelopeOf(`Proposed public key "${result.key.name}" (${result.key.type}) — admin will review`, {
        key_id: result.key._id,
        status: 'proposed',
      });
    await logAction(ctx, {
      tool: 'propose_registry_key', action: 'propose_key',
      detail: { keyId: String(result.key._id), name: result.key.name },
      idempotencyKey: args.idempotency_key || null, result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});

registerTool({
  name: 'review_registry_data',
  title: 'Sommelier: review proposed keys and suggested values',
  description:
    'The public-data review queues: proposed keys (the vocabulary itself) and suggested values users have offered ' +
    'for a wine. Call with no arguments to list both, or decide one row: "accept"/"reject" for a key_id, ' +
    '"publish"/"reject" for a value_id. Publishing a value supersedes any previously published value in the SAME ' +
    'slot only (wine+key+vintage): a wine-wide default never touches per-vintage overrides and vice versa. A ' +
    'suggestion filed for one vintage can be published as the wine-wide default instead with as_wine_default=true ' +
    '— do that only when the evidence is plainly the producer\'s general spec, not a label or a one-year page; ' +
    'each row says whether the wine has a default yet (wine_default). ' +
    'JUDGE THE TWO QUEUES DIFFERENTLY. A suggested VALUE is a fact about one wine — is 14.5% the right ABV for ' +
    'this bottling? — and that is ordinary curation, same as any other wine data. A proposed KEY is a decision ' +
    'about what the registry TRACKS AT ALL: accepting one adds it to the public vocabulary every wine can carry ' +
    'and to the analytics fields, and values then accumulate against it. Judge a key on whether it is a durable, ' +
    'objective property of a wine that owners would actually fill in — not merely whether the suggestion is ' +
    'true. When a key is really a product question rather than a wine question, reject it with that as the ' +
    'reason and say so in a support ticket rather than accepting on your own.',
  scope: 'write',
  // Sommelier + admin. Public wine data IS wine data, and an admin-only gate
  // makes the project owner the bottleneck on a queue fed by users — the same
  // bottleneck somm-owned data exists to remove.
  //
  // Deliberately MORE permissive than the REST twin at
  // /api/admin/registry-data, which stays requireRole('admin'): that route
  // backs the admin web UI, while MCP is the sommelier's surface. Not drift —
  // the same split as the maturity queue (somm over MCP, admin over REST).
  //
  // Structural gate: the tool is INVISIBLE to connections without the role
  // (the registry filters on requireRole) — an in-handler check alone would
  // leave it listed to every write-scope user, who then hit forbidden_scope
  // noise.
  requireRole: ['somm', 'admin'],
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    key_id: objectId.optional(),
    value_id: objectId.optional(),
    decision: z.enum(['accept', 'reject', 'publish']).optional(),
    reject_reason: z.string().max(2000).optional(),
    as_wine_default: z.boolean().optional().describe('With decision=publish on a vintage-slotted value: publish it as the wine-wide default instead'),
  },
  handler: async (args, ctx) => {
    if (!args.key_id && !args.value_id) {
      const result = await ops.listReviewQueues();
      return ok(`${result.keys.length} proposed key(s), ${result.values.length} suggested value(s)`, {
        proposed_keys: result.keys.map((k) => ({
          key_id: k._id, name: k.name, type: k.type, unit: k.unit || null,
          options: k.enumOptions || null, rationale: k.rationale,
          proposed_by: k.proposedBy?.username || null, tier: k.proposedBy?.contribution?.tier || null,
        })),
        suggested_values: result.values.map((v) => ({
          value_id: v._id, key: v.key?.name, value: v.value,
          // null = applies to every vintage; 'YYYY' = that vintage only.
          vintage: v.vintage || null,
          // For a vintage row: the wine-wide default it would diverge from,
          // or null when the wine has none yet (absent on wine-wide rows).
          ...(v.vintage ? { wine_default: v.wineDefault ?? null } : {}),
          wine: v.wineDefinition ? `${v.wineDefinition.producer || '?'} — ${v.wineDefinition.name}` : null,
          reason: v.reason || null, evidence_url: v.evidenceUrl || null,
          suggested_by: v.suggestedBy?.username || null, tier: v.suggestedBy?.contribution?.tier || null,
        })),
      });
    }

    if (!args.decision) return fail('invalid_input', 'Pass decision together with key_id or value_id.');
    if (args.key_id && args.value_id) return fail('invalid_input', 'Decide ONE row per call: key_id OR value_id.');

    // Per-kind decision vocabulary is validated by the service (one owner).
    if (args.key_id) {
      const result = await ops.decideKey(ctx.user.id, args.key_id, args.decision, args.reject_reason, { req: ctx.req });
      if (!result.ok) return svcFail(result);
      return ok(`Key "${result.key.name}" ${result.key.status}`, { key: result.key });
    }

    const result = await ops.decideValue(ctx.user.id, args.value_id, args.decision, args.reject_reason, {
      req: ctx.req,
      ...(args.as_wine_default === true ? { asWineDefault: true } : {}),
    });
    if (!result.ok) return svcFail(result);
    const slot = result.value.status === 'published'
      ? (result.value.vintage ? ` for vintage ${result.value.vintage}` : ' for all vintages')
      : '';
    return ok(`Value ${result.value.status}${slot}`, { value: result.value });
  },
});

// Changing the vocabulary itself: the same roles as deciding a key above,
// the same service as the admin page (PATCH / DELETE
// /api/admin/registry-data/keys/:id).
registerTool({
  name: 'update_registry_key',
  title: 'Sommelier: change a public key\'s type, unit or allowed values',
  description:
    'Redefines a proposed or accepted key of the public vocabulary (key_id from review_registry_data or ' +
    'get_wine_public_data): its type, its unit (integer/decimal) or its allowed values (enum, the full new list). ' +
    'The name stays — it is the identifier. Every published or waiting value is read again under the new ' +
    'definition: when all fit they are stored in the new form ("13,5 %" on a text field becomes 13.5 on a ' +
    'decimal % field); when one does not, nothing changes and the error names the values to correct first. ' +
    'Confirm the new definition with the user before calling. Not undoable through undo_last: call again with ' +
    'the previous definition, which the reply carries.',
  scope: 'write',
  requireRole: ['somm', 'admin'],
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    key_id: objectId,
    type: z.enum(TYPES).optional(),
    unit: z.string().max(20).optional().describe('Integer/decimal keys; an empty string removes the unit'),
    enum_options: z.array(z.string().max(40)).min(2).max(20).optional().describe('Enum keys: the complete new list'),
  },
  handler: async (args, ctx) => {
    const result = await ops.updateKey(ctx.user.id, args.key_id, {
      type: args.type, unit: args.unit, enumOptions: args.enum_options,
    }, { req: ctx.req });
    if (!result.ok) return svcFail(result);
    const converted = result.converted ? ` — ${result.converted} value(s) stored in the new form` : '';
    return ok(`Key "${result.key.name}" is now ${result.key.type}${result.key.unit ? ` (${result.key.unit})` : ''}${converted}`, {
      key: result.key, previous: result.prev, converted: result.converted,
    });
  },
});

registerTool({
  name: 'remove_registry_key',
  title: 'Sommelier: take a key out of the public vocabulary',
  description:
    'Removes an accepted key from the public vocabulary (a proposed one is rejected with review_registry_data ' +
    'instead). The key is kept as a removed record, so its name is free for a better-defined field. A key that ' +
    'still holds values is refused with how many, unless remove_values=true: then its published values and ' +
    'waiting suggestions are taken off the wine records with it (kept as history, not deleted) and waiting ' +
    'suggesters are told. Confirm with the user before calling, and say how many values go when there are any. ' +
    'Not undoable through undo_last.',
  scope: 'write',
  requireRole: ['somm', 'admin'],
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    key_id: objectId,
    remove_values: z.boolean().optional().describe('Also take the key\'s published values and waiting suggestions off the wine records'),
  },
  handler: async (args, ctx) => {
    const result = await ops.removeKey(ctx.user.id, args.key_id, { removeValues: args.remove_values === true, req: ctx.req });
    if (!result.ok) return svcFail(result);
    const { published, suggested } = result.removed;
    const gone = published || suggested ? ` with ${published} published value(s) and ${suggested} waiting suggestion(s)` : '';
    return ok(`Removed "${result.key.name}" from the vocabulary${gone}`, { key: result.key, removed: result.removed });
  },
});

module.exports = {};
