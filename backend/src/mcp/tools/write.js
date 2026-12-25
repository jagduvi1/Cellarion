// Registry-safe write tools (the two-step resolve→add contract):
// resolve_wine [read] / add_bottle [write] / update_bottle [write].
//
// Registry integrity is the design center here. add_bottle can only reference
// an EXISTING registry wine (wine_id) or go through findOrCreateWine — the
// same chokepoint every other surface uses (producer-in-name strip, sibling
// match, fuzzy scoring, soft-zone). MCP is deliberately STRICTER than REST:
// sibling matching stays ON even for confirmed creates, and every wine minted
// here is stamped createdVia:'mcp' + audited (wine.create), so admins can
// review AI-created wines as a class. That new_wine path is mcp/mintWine,
// shared with add_to_wishlist.
//
// AI cost: creating a bottle fires the same fire-and-forget embed/enrich calls
// as the web app, which carry their own kill-switch + per-user budget gates —
// an MCP add costs exactly what a UI add costs, and dedup means a known wine
// costs nothing.
const { z } = require('zod');
const { findVisibleWine } = require('../../services/wineVisibility');
const { registerTool } = require('../registry');
// findOrCreateWine is required LAZILY inside handlers: it top-requires
// services/search → the ESM-only meilisearch package, which jest cannot parse;
// a top-level require here breaks every suite that loads the tool registry.
const { addBottle, updateBottleFields, markArrived } = require('../../services/bottleOps');
const { parseExpectedArrival } = require('../../utils/onOrder');
const { ORDERED_STATUS } = require('../../config/constants');
const { findLotSiblings, pickLotFields, LOT_FIELDS, LOT_FIELDS_ON_REQUEST, LOT_LIMIT } = require('../../services/bottleLot');
const { resolveOrMintMcpWine, waitsForCheck, producerMissing } = require('../mintWine');
const { isValidId, isRealDay } = require('../../utils/validation');
const { decorateGrapes } = require('../../utils/grapeDisplay');
const { parseCurrency } = require('../../config/currencies');
const { isSafeUrl } = require('../../utils/sanitize');
const { normalizeBarcode } = require('../../utils/barcode');
const { lookupBarcode } = require('../../services/barcodeLookup');
const registryBridge = require('../../services/registryBridge');
const { adoptRegistryWine } = require('../../services/registryAdoptOps');
const {
  ok, fail, objectId, MSG_CELLAR_NOT_FOUND, MSG_BOTTLE_NOT_FOUND, MAX_BULK_ITEMS,
  resolveCellarAccess, resolveBottleAccess, wineSummary, FIELD_DESCRIPTIONS, sharedRegistryWineOut,
} = require('../toolUtil');
const { logAction, replay, releaseClaim } = require('../actionLedger');
const { arriveMany, arriveErrorCode } = require('../arriveBatch');

const NEW_WINE_SHAPE = {
  name: z.string().trim().min(1).max(200).describe('Wine name WITHOUT the producer in it (e.g. "Sauvignon Blanc", not "Cloudy Bay Sauvignon Blanc")'),
  // Optional, NOT because a producerless wine is fine — it is the single most
  // valuable identity field — but because refusing the add is worse: the
  // bottle would simply be lost. Omitting it mints a pendingIdentity row a
  // sommelier completes; the model should still ask the user first.
  producer: z.string().trim().max(200).optional()
    .describe('Omit ONLY when the user genuinely cannot tell you (unreadable label). The wine is then filed for sommelier completion and stays invisible to other users until then — never guess a producer to fill this in.'),
  country: z.string().trim().min(1).max(200).describe('Country name (required to create)'),
  region: z.string().max(200).optional().describe(FIELD_DESCRIPTIONS.region),
  appellation: z.string().max(200).optional().describe(FIELD_DESCRIPTIONS.appellation),
  classification: z.string().max(200).optional().describe(FIELD_DESCRIPTIONS.classification),
  type: z.enum(['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified']).optional().describe('Required unless category is "other": creating a wine without its real type would mint a default-red registry entry'),
  category: z.enum(['wine', 'other']).optional().describe('"other" for a drink that is NOT wine (cider, beer, spirits, a soft drink): it stays in the user\'s cellar with no type, outside the shared wine registry, and gets no drink window or tasting profile. Default "wine".'),
  grapes: z.array(z.string().max(200)).max(10).optional(),
};

// The retail barcode as a model passes it: a string, so leading zeros survive.
// utils/barcode.normalizeBarcode reads it (spaces and dashes dropped, check
// digit, UPC-A → EAN-13) — the same reading as the app's camera and its typed
// "Add barcode".
const BARCODE_HELP = 'The digits under the stripes as a string (EAN-13, EAN-8 or UPC-A; spaces allowed)';
const barcodeParam = z.string().trim().min(1).max(32);
const MSG_BAD_BARCODE = 'Not a valid barcode (EAN-13, EAN-8 or UPC-A): check the digits under the stripes — the last one is a check digit, so one misread digit fails it. Shop-internal codes (starting 2 or 02) are not product barcodes.';

registerTool({
  name: 'resolve_wine',
  title: 'Resolve a wine against the shared registry (STEP 1 of adding)',
  description:
    'ALWAYS call this before add_bottle with a new wine. Checks the shared registry for the wine using the same ' +
    'dedup pipeline as every other surface (producer-prefix stripping, sibling match, fuzzy scoring). Returns either ' +
    'the matched existing wine (use its wine_id), close candidates to choose from, or no_match (then confirm the ' +
    'details with the user and call add_bottle with new_wine). Pure lookup — never creates anything. ' +
    'With barcode (the bottle\'s retail barcode), the registry\'s barcode lookup answers first — the same one the ' +
    'app\'s camera uses — and a known code returns the wine with matched_by "barcode"; name and producer are then ' +
    'optional, and are only matched when the code is not known yet. Pass the same barcode to add_bottle so the next ' +
    'person who scans it finds the wine. On a self-hosted install connected to the shared registry, shared_registry ' +
    'lists the registry\'s wines for this name when nothing here that is a registry copy matched: if one IS the wine, ' +
    'copy_registry_wine gives its wine_id — prefer that to new_wine.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    name: z.string().min(1).max(200).optional().describe('Required unless barcode is given'),
    producer: z.string().min(1).max(200).optional().describe('Required unless barcode is given'),
    appellation: z.string().max(200).optional().describe(FIELD_DESCRIPTIONS.appellation),
    // Accepted so a client can hand the lookup the same object it will pass
    // as add_bottle's new_wine; it plays no part in matching.
    classification: z.string().max(200).optional().describe(FIELD_DESCRIPTIONS.classification + ' Accepted here only so the lookup takes the same object as add_bottle new_wine; it plays no part in matching.'),
    barcode: barcodeParam.optional().describe(BARCODE_HELP),
  },
  handler: async (args, ctx) => {
    const byName = !!(args.name && args.producer);
    if (!byName && !args.barcode) {
      return fail('invalid_input', 'Provide name and producer, or a barcode.');
    }
    // The barcode first: members' bottles and catalogues taught the registry
    // which wine it is (services/barcodeLookup, GET /api/wines/barcode/:code),
    // which is firmer evidence than a name match.
    let barcodeNote;
    if (args.barcode) {
      const code = normalizeBarcode(args.barcode);
      if (!code) return fail('invalid_input', MSG_BAD_BARCODE);
      const hit = await lookupBarcode(code, { userId: ctx.user.id, roles: ctx.user.roles });
      if (hit.wine) {
        return ok(`Barcode ${code} belongs to registry wine: ${hit.wine.name}`, {
          // The lookup populates no sweetness term, so none is claimed here.
          matched: { ...wineSummary(hit.wine) },
          matched_by: 'barcode',
          barcode: {
            code,
            confirmed_by_members: hit.owners || 0,
            // Only when the code is vintage-specific (members agree on one year).
            ...(hit.vintage ? { vintage: hit.vintage } : {}),
            ...(hit.bottleSize ? { bottle_size: hit.bottleSize } : {}),
          },
          guidance: 'Use this wine_id in add_bottle, with this barcode. Check the wine against the label with the user: a barcode names a product, and the vintage on the bottle still comes from the label.',
        });
      }
      if (!byName) {
        return ok(`Barcode ${code} is not known yet`, {
          no_match: true,
          barcode: { code, known: false },
          guidance: 'Nobody has saved this barcode yet. Read the label for name and producer, call resolve_wine with them, then pass this barcode to add_bottle so the next person who scans it finds the wine.',
        });
      }
      barcodeNote = { code, known: false };
    }
    const { findOrCreateWine } = require('../../services/findOrCreateWine');
    const result = await findOrCreateWine(
      { name: args.name, producer: args.producer, appellation: args.appellation, classification: args.classification },
      ctx.user.id,
      { matchOnly: true }
    );
    // Self-hosted with the Registry Bridge: the shared registry's wines for
    // this name when nothing here that is a registry copy matched — the twin
    // of the app's label scan (POST /api/wines/scan-label registryWines).
    const shared = (await registryBridge.registryAlternatives(args, result.wine)).map(sharedRegistryWineOut);
    const sharedPart = shared.length ? { shared_registry: shared } : {};
    const sharedGuidance = ' If a shared_registry wine IS this wine, call copy_registry_wine with its registry_id and use '
      + 'the wine_id it returns instead.';
    // decorateGrapes: matched/candidate wines show the regionally correct
    // grape label for their own place ("Tinta Roriz" on a Douro Port) — the
    // registry keeps referencing the canonical Grape doc.
    if (result.wine) {
      return ok(`Matched existing registry wine: ${result.wine.name}`, {
        matched: { ...wineSummary(decorateGrapes(result.wine), { termLoaded: true }) },
        ...(barcodeNote ? { barcode: barcodeNote } : {}),
        ...sharedPart,
        guidance: shared.length
          ? 'This wine here is not linked to the shared registry. Use this wine_id in add_bottle, unless a shared_registry '
            + 'wine is the same wine: copy_registry_wine then links this one to it (same identity) or copies it in.'
          : 'Use this wine_id in add_bottle. Do not create a new wine.',
      });
    }
    if (result.candidates?.length) {
      return ok(`${result.candidates.length} close candidate(s) — none certain`, {
        candidates: result.candidates.map((c) => ({ ...wineSummary(decorateGrapes(c.wine), { termLoaded: true }), score: c.score })),
        ...(barcodeNote ? { barcode: barcodeNote } : {}),
        ...sharedPart,
        guidance: 'If one of these IS the wine, use its wine_id in add_bottle.' + (shared.length ? sharedGuidance : '')
          + ' Only if none match, call add_bottle with new_wine and confirm_new_wine:true.',
      });
    }
    return ok(shared.length ? `No match on this install; ${shared.length} in the shared registry` : 'No registry match', {
      no_match: true,
      ...(barcodeNote ? { barcode: barcodeNote } : {}),
      ...sharedPart,
      guidance: (shared.length ? `${sharedGuidance.trim()} If none is, then: ` : '')
        + 'Confirm name/producer/country with the user, then call add_bottle with new_wine. Keep the producer OUT of the name field.',
    });
  },
});

registerTool({
  name: 'copy_registry_wine',
  title: 'Copy a shared-registry wine into this install',
  description:
    'Self-hosted installs connected to the shared registry (Registry Bridge) only. Copies one wine from the shared ' +
    'registry into this install, with its tasting profile and drink windows, and returns its wine_id for add_bottle, ' +
    'add_to_wishlist and the other wine tools. Take the registry_id from search_registry (not_on_this_install) or ' +
    'resolve_wine (shared_registry). A wine already copied returns the same wine_id; a wine typed here earlier with the ' +
    'same identity is linked to the registry wine, not duplicated. Confirm the wine with the user first. The same step ' +
    'as picking a shared-registry wine in the app\'s add-bottle search.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  inputSchema: {
    registry_id: z.string().regex(/^[a-f0-9]{24}$/i).describe('registry_id from search_registry or resolve_wine'),
  },
  handler: async (args, ctx) => {
    // One body with POST /api/bridge/adopt (services/registryAdoptOps).
    const r = await adoptRegistryWine({ req: ctx.req, via: 'mcp' }, args.registry_id);
    if (!r.ok) {
      const code = { invalid: 'invalid_input', not_found: 'not_found', disabled: 'not_found', conflict: 'conflict' }[r.code] || 'unavailable';
      return fail(code, r.message);
    }
    return ok(r.created ? `Copied into this install: ${r.wine.name}` : `Already on this install: ${r.wine.name}`, {
      ...wineSummary(decorateGrapes(r.wine)),
      created: r.created,
      guidance: 'Use this wine_id in add_bottle (or add_to_wishlist).',
    });
  },
});

registerTool({
  name: 'add_bottle',
  title: 'Add a bottle to a cellar (STEP 2)',
  description:
    'Adds one bottle to a cellar the user owns or edits. Reference the wine by wine_id (from resolve_wine / ' +
    'search_registry / an existing bottle) — or, only after resolve_wine returned no_match and the user confirmed the ' +
    'details, pass new_wine to mint a registry entry. ALWAYS confirm with the user before adding (name, vintage, ' +
    'cellar). The bottle arrives UNPLACED — place it in a rack with place_bottle. Reversible via ' +
    'undo_last. Pass an idempotency_key when retrying. With new_wine, draft:true keeps the new wine as the user\'s ' +
    'PRIVATE DRAFT — visible only to them, editable with update_wine_draft without any review, published to the ' +
    'shared registry with publish_wine when the record is complete (an untouched draft holding bottles publishes ' +
    'by itself after 7 days). Prefer it when the user is still gathering the facts of a wine the registry does not know. ' +
    'Where the server checks new wines, a new_wine (not a draft) waits for a curator\'s check: the user\'s bottle and ' +
    'wine work at once, other members see the wine once it is checked (wine_waiting_for_check in the answer). ' +
    'on_order:true adds a bottle that is bought but not delivered yet (en primeur, a pre-order, a delivery on its way): it ' +
    'stays out of the cellar counts, racks and suggestions until mark_arrived; expected_arrival is its month (YYYY-MM, ' +
    'update_bottle changes it). One call adds one bottle — call it again for each further bottle of an order. ' +
    'Bought in a shop: pass purchase_location (the shop), purchase_url (its page for the wine or the order) and purchase_date. ' +
    'barcode: the bottle\'s retail barcode, stored on the bottle exactly as when the app\'s camera reads it, and taught to ' +
    'the shared barcode lookup (resolve_wine barcode); an invalid code is refused before anything is created.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    cellar_id: objectId,
    wine_id: z.string().optional().describe('Existing registry wine id (preferred — see resolve_wine)'),
    new_wine: z.object(NEW_WINE_SHAPE).optional().describe('Only after resolve_wine returned no_match'),
    confirm_new_wine: z.boolean().optional().describe('Set true to create despite close-but-unconfirmed candidates'),
    draft: z.boolean().optional().describe('With new_wine only: keep the new wine as the user\'s private draft (see publish_wine)'),
    vintage: z.string().max(10).optional().describe('e.g. "2019" or "NV"'),
    bottle_size: z.string().max(40).optional().describe('A volume ("750ml", "1.5 L", "375ml") or a format name ("magnum", "half", "imperial"); a standard 750 ml bottle when left out'),
    price: z.number().min(0).optional(),
    currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
    purchase_location: z.string().max(500).optional().describe('Shop, merchant or place bought'),
    purchase_url: z.string().max(2048).optional().describe('https link to the purchase or product page'),
    purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Day bought, YYYY-MM-DD (today when left out)'),
    notes: z.string().max(5000).optional(),
    occasion: z.string().max(500).optional(),
    rating: z.number().min(0).max(100).optional(),
    rating_scale: z.enum(['5', '20', '100']).optional(),
    drink_from: z.number().int().optional(),
    drink_to: z.number().int().optional(),
    peak_from: z.number().int().optional().describe('Optional peak start inside the drink window ("drinkable ≠ peak")'),
    peak_until: z.number().int().optional().describe('Optional peak end inside the drink window'),
    on_order: z.boolean().optional().describe('Bought but not delivered yet: the bottle waits "on order" (search_bottles status on_order) until it arrives'),
    expected_arrival: z.string().regex(/^\d{4}-\d{2}$/).optional().describe('With on_order: the month it is expected, YYYY-MM'),
    barcode: barcodeParam.optional().describe(BARCODE_HELP),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'add_bottle');
    if (replayed) return replayed;

    if (!args.wine_id && !args.new_wine) {
      return fail('invalid_input', 'Provide wine_id (preferred — call resolve_wine first) or new_wine.');
    }
    if (args.wine_id && args.new_wine) {
      return fail('invalid_input', 'Provide wine_id OR new_wine, not both.');
    }
    if (args.draft === true && !args.new_wine) {
      return fail('invalid_input', 'draft:true applies to new_wine only — an existing registry wine cannot become a draft.');
    }
    // Before any wine is created: addBottle refuses an unsupported currency,
    // and a new_wine would otherwise be left without its bottle.
    const currencyCheck = parseCurrency(args.currency);
    if (!currencyCheck.ok) return fail('invalid_input', currencyCheck.error);
    // The same for an order's month (a real month, not too far off): checked
    // before a new_wine is minted, so a refusal leaves no wine behind.
    if (args.on_order === true) {
      const monthCheck = parseExpectedArrival(args.expected_arrival);
      if (!monthCheck.ok) return fail('invalid_input', monthCheck.error);
    }
    // And for the purchase link and day, for the same reason. addBottle checks
    // the link again; nothing after this point checks that the day exists.
    if (args.purchase_url && !isSafeUrl(args.purchase_url)) {
      return fail('invalid_input', 'purchase_url must be a valid http or https URL');
    }
    if (args.purchase_date !== undefined && !isRealDay(args.purchase_date)) {
      return fail('invalid_input', `purchase_date "${args.purchase_date}" is not a day in the calendar. Use YYYY-MM-DD.`);
    }
    // The barcode too. addBottle drops a code it cannot read without a word
    // (a camera misread must never cost the add), but a code passed here was
    // asked for, so a wrong digit is refused, as update_bottle refuses it.
    if (args.barcode !== undefined && !normalizeBarcode(args.barcode)) {
      return fail('invalid_input', MSG_BAD_BARCODE);
    }
    // A size that cannot be read is refused, as in update_bottle
    // (resolveMcpBottleSize below): the service would store it as 750 ml.
    let bottleSize;
    if (args.bottle_size) {
      bottleSize = resolveMcpBottleSize(args.bottle_size);
      if (!bottleSize) return fail('invalid_input', `bottle_size "${args.bottle_size}" is not a size Cellarion can read. Use one of: ${SIZE_HELP}.`);
    }

    const access = await resolveCellarAccess(ctx.user.id, args.cellar_id, 'editor');
    if (!access) return fail('not_found', MSG_CELLAR_NOT_FOUND);

    // Resolve the registry wine.
    let wineDoc;
    let wineCreated = false;
    if (args.wine_id) {
      if (!isValidId(args.wine_id)) return fail('invalid_input', 'wine_id must be a 24-hex Mongo id.');
      // Visible-to-this-caller (services/wineVisibility): the creator may add
      // more bottles of their own pending row (how a case of one unreadable
      // label works); a stranger gets the same not_found as a missing id.
      wineDoc = await findVisibleWine(args.wine_id, {
        userId: ctx.user.id, roles: ctx.user.roles,
        select: '+sweetnessStyle',
        populate: ['country', 'region', 'grapes', { path: 'labelSweetness', select: 'name band scale regulated -_id' }, { path: 'sweetnessStyle.term', select: 'name band scale regulated' }],
      });
      if (!wineDoc) return fail('not_found', 'No registry wine with that id. Use resolve_wine or search_registry.');
    } else {
      // The registry chokepoint, the wine.create audit and IndexNow: shared
      // with add_to_wishlist (mcp/mintWine).
      const minted = await resolveOrMintMcpWine(ctx, args.new_wine, {
        confirm: args.confirm_new_wine,
        draft: args.draft === true,
        nonWine: args.new_wine.category === 'other',
      });
      if (minted.failure) return minted.failure;
      wineDoc = minted.wine;
      wineCreated = minted.created;
    }

    const result = await addBottle(access.cellar, wineDoc, {
      vintage: args.vintage,
      bottleSize,
      price: args.price,
      currency: args.currency,
      purchaseLocation: args.purchase_location,
      purchaseUrl: args.purchase_url,
      purchaseDate: args.purchase_date,
      notes: args.notes,
      occasion: args.occasion,
      rating: args.rating,
      ratingScale: args.rating_scale,
      drinkFrom: args.drink_from,
      drinkTo: args.drink_to,
      peakFrom: args.peak_from,
      peakUntil: args.peak_until,
      onOrder: args.on_order === true,
      expectedArrival: args.on_order === true ? args.expected_arrival : undefined,
      barcode: args.barcode,
    }, ctx.req, { via: 'mcp' });
    if (result.error) return fail('invalid_input', result.error.message);
    const { bottle } = result;
    // category "other" on a record the registry already had as wine: the
    // user now holds a bottle, so their word applies or files, as on the page.
    let notWine = null;
    if (args.new_wine) {
      const { applyOtherCategoryAfterAdd } = require('../../services/nonWineOps');
      notWine = await applyOtherCategoryAfterAdd({ wine: wineDoc, newWine: args.new_wine, userId: ctx.user.id, req: ctx.req, via: 'mcp' });
      if (notWine && notWine.status === 'applied') wineDoc.nonWine = true;
    }

    const wineDraft = wineDoc.draft === true;
    // "Pending identity" keeps its own meaning — the producer was missing and
    // a curator finishes the row; a draft or a wine waiting for a check with
    // its producer is not that (mcp/mintWine).
    const pendingIdentity = producerMissing(wineDoc);
    const waitingForCheck = waitsForCheck(wineDoc);
    const placedAs = bottle.status === ORDERED_STATUS ? 'saved on order' : 'in the cellar';
    const envelope = {
      summary: `Added ${wineDoc.name} ${bottle.vintage} to "${access.cellar.name}"${bottle.status === ORDERED_STATUS ? ' — on order, not in the cellar until it arrives (mark_arrived)' : ''}${wineDraft ? (wineCreated ? ' (private draft wine — only you can see it; publish_wine when the record is complete)' : ' (on your private draft wine)') : wineCreated ? (pendingIdentity ? ' (registry wine filed for sommelier completion — no producer)' : waitingForCheck ? ' (new registry wine — other members see it once a curator has checked it)' : ' (new registry wine created)') : ''}`,
      data: {
        bottle_id: bottle._id,
        // Only a wine read by its id asked for the style; a wine this call
        // found or created (findOrCreateWine) did not, so it carries no key.
        wine: { ...wineSummary(wineDoc, { termLoaded: true, styleLoaded: !!args.wine_id }) },
        wine_created: wineCreated,
        ...(notWine ? { not_wine: notWine, note: notWine.status === 'applied' ? 'The record was already in the registry as wine; on your word it is now in the Other category.' : notWine.status === 'filed' ? `The record was already in the registry as wine and ${notWine.holders} members hold it, so a curator will decide on the Other category; the bottle is saved.` : 'A curator proposal to move this record to Other is already waiting; the bottle is saved.' } : {}),
        // Say it plainly: the bottle is saved and usable, but the wine is not
        // shared registry content until a curator completes the identity.
        ...(pendingIdentity ? {
          wine_pending_identity: true,
          note: `The wine could not be fully identified, so it is filed for sommelier completion: the bottle is ${placedAs} and works normally, but the wine is invisible to other users until a curator finishes it.`,
        } : {}),
        // Not an error and nothing for the user to do: say only who sees it.
        ...(waitingForCheck ? {
          wine_waiting_for_check: true,
          note: `The wine waits for a curator's check before it joins the shared registry: the bottle is ${placedAs} and works normally, and the user sees the wine, but other members do not until a curator has checked it.`,
        } : {}),
        ...(wineDraft ? {
          wine_draft: true,
          note: 'The wine is the user\'s PRIVATE DRAFT: visible only to them (and to members of shared cellars holding a bottle of it), editable with update_wine_draft, published to the shared registry with publish_wine. Left untouched with bottles, it publishes by itself after 7 days.',
        } : {}),
        vintage: bottle.vintage,
        ...(bottle.barcode ? { barcode: bottle.barcode } : {}),
        cellar_id: access.cellar._id,
        placement: null,
        undo: 'undo_last removes this bottle again if it was a mistake',
      },
    };
    await logAction(ctx, {
      tool: 'add_bottle',
      action: 'add',
      bottle: bottle._id,
      cellar: access.cellar._id,
      detail: { wine: String(wineDoc._id), wine_created: wineCreated, vintage: bottle.vintage, ...(wineDraft ? { wine_draft: true } : {}) },
      idempotencyKey: args.idempotency_key || null,
      result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});

// The bottle fields the MCP can edit — every field of the shared service's
// UPDATABLE_FIELDS, barcode included (the bottle page's "Add barcode").
// expected_arrival is an order's month: the shared update keeps it on a
// bottle on order only.
// Named here, next to the inputSchema it must mirror, so description and
// schema can't drift apart.
const MCP_UPDATE_PARAMS = ['vintage', 'bottle_size', 'price', 'currency', 'purchase_date', 'purchase_location', 'purchase_url', 'location', 'notes', 'occasion', 'rating', 'rating_scale', 'drink_from', 'drink_to', 'peak_from', 'peak_until', 'reserved_for', 'reserved_until', 'expected_arrival', 'barcode'];
// What apply_to_lot copies: the lot's own fields plus the ones a case shares
// when asked (services/bottleLot) — notes and the purchase.
const MCP_LOT_FIELDS = [...LOT_FIELDS, ...LOT_FIELDS_ON_REQUEST];
const MCP_LOT_PARAMS = 'drink_from, drink_to, peak_from, peak_until, price, currency, notes, purchase_date, purchase_location, purchase_url';

// bottle_size as a model says it: a volume ("1.5 L", "375ml") or a format
// name ("Magnum"), read by config/bottleSizes resolveBottleSize. The shared
// service maps anything it cannot parse to the 750 ml default, which is right
// for a web form's own select but would turn a model's "Magnum" into a
// standard bottle — so an unreadable size is refused here instead, with the
// accepted sizes named.
const { BOTTLE_SIZES, resolveBottleSize } = require('../../config/bottleSizes');
const SIZE_HELP = BOTTLE_SIZES.map((s) => s.code).join(', ') + ' (or a name: magnum, half, imperial…)';
const resolveMcpBottleSize = resolveBottleSize;

registerTool({
  name: 'update_bottle',
  title: 'Update a bottle (price, purchase, notes, rating, drink window, storage, vintage, size, reservation)',
  description:
    `Partially updates one bottle. Updatable: ${MCP_UPDATE_PARAMS.join(', ')}. Only send the ` +
    'fields to change; confirm the change with the user first. Set reserved_for and/or reserved_until (a year) to ' +
    'mark the bottle reserved ("spoken for" — excluded from drink suggestions); send null for both to clear the ' +
    'reservation. location is free text for where it is kept (rack slots are place_bottle). A new vintage moves the ' +
    'bottle into that vintage\'s lot. Reversible via undo_last. apply_to_lot: true also writes the lot-level fields of this call ' +
    `(${MCP_LOT_PARAMS}) to every active bottle of the same wine and vintage in the user's own cellars — ` +
    'one call for a case instead of one per bottle (a note or purchase written for the case lands on every bottle ' +
    'of it, replacing what each had); undo_last then reverts the whole lot. barcode sets the bottle\'s retail barcode ' +
    'the way the app\'s "Add barcode" does (the same storage, so the camera finds it); null or "" clears it.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    bottle_id: objectId,
    vintage: z.string().max(10).optional().describe('e.g. "2019", "NV" or "Unknown"'),
    bottle_size: z.string().max(40).optional().describe('A volume ("750ml", "1.5 L", "375ml") or a format name ("magnum", "half", "imperial")'),
    price: z.number().min(0).optional(),
    currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
    purchase_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Day bought, YYYY-MM-DD'),
    purchase_location: z.string().max(500).nullable().optional().describe('Shop, merchant or place bought (null clears)'),
    purchase_url: z.string().max(2048).nullable().optional().describe('https link to the purchase or product page (null clears)'),
    location: z.string().max(500).nullable().optional().describe('Free-text storage spot, e.g. "garage, top shelf" (null clears)'),
    notes: z.string().max(5000).optional(),
    occasion: z.string().max(500).optional(),
    rating: z.number().min(0).max(100).optional(),
    rating_scale: z.enum(['5', '20', '100']).optional(),
    drink_from: z.number().int().nullable().optional(),
    drink_to: z.number().int().nullable().optional(),
    peak_from: z.number().int().nullable().optional().describe('Peak start inside the drink window (null clears)'),
    peak_until: z.number().int().nullable().optional().describe('Peak end inside the drink window (null clears)'),
    reserved_for: z.string().max(200).nullable().optional().describe('Who/what the bottle is held for (null clears)'),
    reserved_until: z.number().int().nullable().optional().describe('Year the reservation runs to, e.g. 2034 (null clears)'),
    expected_arrival: z.string().regex(/^\d{4}-\d{2}$/).nullable().optional().describe('A bottle on order only: the month it is expected, YYYY-MM (null clears)'),
    barcode: z.string().trim().max(32).nullable().optional().describe(BARCODE_HELP + ' (null or "" clears)'),
    apply_to_lot: z.boolean().optional().describe('Also apply the drink window / price / currency / notes / purchase date, location and url of this call to every other active bottle of the same wine and vintage in the user\'s own cellars. Other fields (vintage, size, storage, rating, occasion, reservation) stay on this bottle.'),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'update_bottle');
    if (replayed) return replayed;

    const access = await resolveBottleAccess(ctx.user.id, args.bottle_id, 'editor');
    if (!access) return fail('not_found', MSG_BOTTLE_NOT_FOUND);
    const { bottle } = access;

    // The shared update keeps an order's month on a bottle on order only and
    // drops it elsewhere — say so rather than answer "no changes".
    if (args.expected_arrival !== undefined && bottle.status !== ORDERED_STATUS) {
      await releaseClaim(ctx, args.idempotency_key, 'update_bottle');
      return fail('invalid_input', 'expected_arrival applies only to a bottle on order; this one is not on order.');
    }

    let bottleSize;
    if (args.bottle_size !== undefined) {
      bottleSize = resolveMcpBottleSize(args.bottle_size);
      if (!bottleSize) {
        await releaseClaim(ctx, args.idempotency_key, 'update_bottle');
        return fail('invalid_input', `bottle_size "${args.bottle_size}" is not a size Cellarion can read. Use one of: ${SIZE_HELP}.`);
      }
    }

    const fields = {
      vintage: args.vintage,
      bottleSize,
      price: args.price,
      currency: args.currency,
      purchaseDate: args.purchase_date,
      purchaseLocation: args.purchase_location,
      purchaseUrl: args.purchase_url,
      location: args.location,
      notes: args.notes,
      occasion: args.occasion,
      rating: args.rating,
      ratingScale: args.rating_scale,
      drinkFrom: args.drink_from,
      drinkTo: args.drink_to,
      peakFrom: args.peak_from,
      peakUntil: args.peak_until,
      reservedFor: args.reserved_for,
      reservedUntil: args.reserved_until,
      expectedArrival: args.expected_arrival,
      barcode: args.barcode,
    };
    // The lot is found BEFORE the update: a vintage change in this same call
    // would otherwise look up the NEW vintage's bottles — another case — and
    // write this one's note and purchase onto them.
    const ownCellar = String(access.cellar.user && (access.cellar.user._id || access.cellar.user)) === String(ctx.user.id);
    const lotFieldsRequested = args.apply_to_lot ? pickLotFields(fields, MCP_LOT_FIELDS) : {};
    const lotSiblings = (args.apply_to_lot && ownCellar && Object.keys(lotFieldsRequested).length)
      ? await findLotSiblings(ctx.user.id, bottle)
      : null;

    const result = await updateBottleFields(bottle, fields, ctx.req);
    if (result.error) return fail('invalid_input', result.error.message);

    // apply_to_lot: the lot-level fields of THIS call go to every other active
    // bottle of the same wine and vintage in the user's own cellars, so a case
    // needs one call, not one per bottle. Each sibling runs
    // the same shared validation; one that refuses (a peak outside ITS own
    // window, say) is reported under skipped, never fatal for the rest.
    // Notes and the purchase travel too, but only here, on an explicit
    // apply_to_lot — the app's own lot paths keep them per bottle.
    const lotFields = lotFieldsRequested;
    // A price is meaningless without its currency: carry this bottle's, or a
    // sibling would read the same number in its own (USD by default).
    if (lotFields.price !== undefined && lotFields.currency === undefined && bottle.currency) lotFields.currency = bottle.currency;
    const lot = { count: 0, applied: [], unchanged: 0, skipped: [] };
    const primaryChanged = Object.keys(result.changes).length > 0;
    // prev keyed by bottle id, this bottle first — the undo restores in this order.
    const prevById = primaryChanged ? { [String(bottle._id)]: result.prev } : {};
    const warnings = [];
    // The lot is the caller's OWN bottles; from a bottle in someone else's
    // cellar that would be the wrong lot, so say so.
    if (args.apply_to_lot && !Object.keys(lotFields).length) {
      warnings.push(`apply_to_lot ignored: none of the fields in this call are lot-level (${MCP_LOT_PARAMS})`);
    } else if (args.apply_to_lot && !ownCellar) {
      warnings.push('apply_to_lot ignored: this bottle is in a cellar shared with you, and the lot would be your own bottles, not that cellar\'s. Update the other bottles there one by one.');
    } else if (args.apply_to_lot) {
      const siblings = lotSiblings || [];
      lot.count = siblings.length;
      if (siblings.length >= LOT_LIMIT) warnings.push(`The lot was capped at ${LOT_LIMIT} bottles.`);
      for (const sib of siblings) {
        const r = await updateBottleFields(sib, { ...lotFields }, ctx.req);
        if (r.error) { lot.skipped.push({ bottle_id: String(sib._id), reason: r.error.message }); continue; }
        if (Object.keys(r.changes).length) { lot.applied.push(String(sib._id)); prevById[String(sib._id)] = r.prev; }
        else lot.unchanged += 1;
      }
    }
    const withLot = (data) => (args.apply_to_lot ? { ...data, lot } : data);
    const extra = warnings.length ? { warnings } : undefined;

    if (!primaryChanged && !lot.applied.length) {
      // No mutation → logAction never runs, so the claim replay() took above
      // would stay pending and turn every same-key retry into a bogus `busy`
      // for CLAIM_STALE_MS. Release it: a retry simply
      // re-runs and no-ops again.
      await releaseClaim(ctx, args.idempotency_key, 'update_bottle');
      return ok('No changes — every value already matched', withLot({ bottle_id: bottle._id, changes: {} }), extra);
    }
    const lotApplied = lot.applied.length > 0;
    const lotText = args.apply_to_lot && lot.count
      ? `; lot: applied to ${lot.applied.length} of ${lot.count} other bottle(s) of this wine and vintage${lot.skipped.length ? `, ${lot.skipped.length} refused` : ''}`
      : (args.apply_to_lot && Object.keys(lotFields).length ? '; lot: no other active bottles of this wine and vintage' : '');
    const envelope = {
      summary: (primaryChanged
        ? `Updated bottle ${bottle._id}: ${Object.keys(result.changes).join(', ')}`
        : `Bottle ${bottle._id} already matched`) + lotText,
      data: withLot({
        bottle_id: bottle._id,
        changes: result.changes,
        undo: lotApplied ? 'undo_last restores the previous values on every bottle of the lot' : 'undo_last restores the previous values',
      }),
    };
    await logAction(ctx, {
      tool: 'update_bottle',
      action: lotApplied ? 'lot_update' : 'update',
      bottle: bottle._id,
      cellar: bottle.cellar,
      detail: {
        changed: [...new Set([...Object.keys(result.changes), ...(lotApplied ? Object.keys(lotFields) : [])])],
        ...(lotApplied ? { bottles: Object.keys(prevById), lot: lot.count } : {}),
      },
      prev: lotApplied ? prevById : result.prev,
      idempotencyKey: args.idempotency_key || null,
      result: envelope,
    });
    return ok(envelope.summary, envelope.data, extra);
  },
});

// Shared with tools/bulk.js so batch items validate identically to singles.
module.exports = { NEW_WINE_SHAPE, resolveMcpBottleSize, SIZE_HELP, isRealDay };

// Bottles bought but not delivered yet have arrived — the MCP twin of the
// On order page's "Mark as arrived" and of POST /api/bottles/bulk
// { action: 'arrive' } (bottleOps.markArrived, the same rules).
// Undoable: undo_last puts them back on order while each is still simply in
// the cellar it arrived in (not placed, opened, drunk or moved since).
//
// bottle_id names one bottle and answers with that bottle. bottle_ids names a
// delivery of several: it answers bottle by bottle (arriveBatch.js) and is one
// undo unit. Both stay, so a client wired to bottle_id keeps working
// (docs/mcp-versioning.md: a new field must be optional).
registerTool({
  name: 'mark_arrived',
  title: 'Mark bottles on order as arrived',
  description:
    'Bottles bought but not delivered yet (add_bottle on_order:true; search_bottles status on_order lists them) have ' +
    'arrived: they enter their cellar UNPLACED and from then on count like any bottle (racks, statistics, suggestions). ' +
    'arrived_on is the day it came (YYYY-MM-DD; default today; not in the future, not before it was ordered). ' +
    'Send bottle_id for one bottle, or bottle_ids (1 to ' + MAX_BULK_ITEMS + ') for a delivery of several: ONE call ' +
    'with all its ids, never a call per bottle; arrived_on is then one day for all. bottle_ids answers bottle by ' +
    'bottle in data.results (arrived, already_arrived or failed with its reason) and exact counts: a bottle that is ' +
    'unknown or not on order does not stop the others, and sending the same ids again is safe. Use bottle_ids, even ' +
    'for one bottle, when the call may be retried. Confirm with the user first. Reversible via undo_last, which undoes ' +
    'a whole delivery at once.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    bottle_id: objectId.optional().describe('One bottle on order that has arrived. For several, use bottle_ids instead'),
    bottle_ids: z.array(objectId).min(1).max(MAX_BULK_ITEMS).optional()
      .describe(`Up to ${MAX_BULK_ITEMS} bottle ids that were delivered together (instead of bottle_id)`),
    arrived_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('The day it arrived, YYYY-MM-DD (default today)'),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    if ((args.bottle_id === undefined) === (args.bottle_ids === undefined)) {
      return fail('invalid_input', 'Send bottle_id for one bottle, or bottle_ids for several — one of the two.');
    }
    const replayed = await replay(ctx, args.idempotency_key, 'mark_arrived');
    if (replayed) return replayed;
    if (args.bottle_ids) {
      return arriveMany(args.bottle_ids, { arrivedOn: args.arrived_on, idempotencyKey: args.idempotency_key }, ctx);
    }
    const access = await resolveBottleAccess(ctx.user.id, args.bottle_id, 'editor');
    if (!access) {
      await releaseClaim(ctx, args.idempotency_key, 'mark_arrived');
      return fail('not_found', MSG_BOTTLE_NOT_FOUND);
    }
    const { bottle } = access;
    // What the undo puts back: the "added to cellar" date and whether the
    // "has it arrived?" reminder had already gone out.
    const prev = { addedToCellarAt: bottle.addedToCellarAt || null, arrivalNotifiedAt: bottle.arrivalNotifiedAt || null };
    const result = await markArrived(bottle, { arrivedAt: args.arrived_on }, ctx.req);
    if (result.error) {
      await releaseClaim(ctx, args.idempotency_key, 'mark_arrived');
      return fail(arriveErrorCode(result.error), result.error.message);
    }
    const arrived = result.bottle;
    const envelope = {
      summary: `Arrived: ${arrived.vintage || 'NV'} bottle is now in "${access.cellar.name}" (unplaced — place it in a rack in the app or with place_bottle)`,
      data: { bottle_id: arrived._id, status: arrived.status, arrived_at: arrived.arrivedAt },
    };
    await logAction(ctx, {
      tool: 'mark_arrived',
      action: 'arrive',
      bottle: arrived._id,
      cellar: arrived.cellar,
      prev,
      detail: { vintage: arrived.vintage },
      idempotencyKey: args.idempotency_key || null,
      result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});
