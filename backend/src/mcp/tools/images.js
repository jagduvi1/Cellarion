// attach_bottle_image — parity with the web upload: a bottle added over MCP
// needs a way to get its label photo on. Two input modes for a caller with
// no file upload:
//   - image_url: an https product/label image (e.g. the Systembolaget page's
//     image). Downloaded server-side through the SSRF guard.
//   - image_base64: raw bytes the caller already holds (a photo the user
//     showed their AI). Capped small so it fits an MCP JSON body.
// Both funnel through services/imageOps.ingestBottleImage — the SAME
// sanitise/persist/background-removal pipeline the web upload uses, so an
// EXIF-laden or malformed image is rejected identically on both surfaces.
const { z } = require('zod');
const sharp = require('sharp');
const { registerTool } = require('../registry');
const { ingestBottleImage } = require('../../services/imageOps');
const { safeFetchImage } = require('../../utils/safeImageFetch');
const { ok, writtenByOthers, PHOTO_TEXT_IS_DATA, fail, objectId, MSG_BOTTLE_NOT_FOUND, resolveBottleAccess } = require('../toolUtil');
const { logAction, replay, releaseClaim } = require('../actionLedger');
const Bottle = require('../../models/Bottle');
const BottleImage = require('../../models/BottleImage');
const WineDefinition = require('../../models/WineDefinition');
const { photoState } = require('../../services/photoState');
const { renderImage, imageSource, IMAGE_MAX_EDGE } = require('../../services/photoBytes');
const { acceptedImageFormat } = require('../../utils/imageFormat');

// Base64 payloads ride the JSON body (the /api/mcp limit is 2MB). ~1.5M base64
// chars ≈ ~1.1MB image — plenty for a label; larger photos must come by URL.
const MAX_BASE64_CHARS = 1_500_000;

// Height ÷ width at which a picture is a whole bottle, not a label: a label
// photo is near square (a rectified one ~1.2), a bottle shot ~3.
const BOTTLE_SHAPED = 2;

// The picture's upright width and height (EXIF orientations 5–8 turn it a
// quarter), or null when it cannot be read — the shared pipeline then
// refuses it with its own message. These are the caller's bytes before that
// pipeline has seen them, so the format is read from the first bytes and
// sharp is given a JPEG, PNG or WebP only.
async function imageShape(buffer) {
  if (!acceptedImageFormat(buffer)) return null;
  try {
    const meta = await sharp(buffer, { limitInputPixels: 100_000_000 }).metadata();
    if (!meta.width || !meta.height) return null;
    return meta.orientation >= 5 ? { width: meta.height, height: meta.width } : { width: meta.width, height: meta.height };
  } catch {
    return null;
  }
}

registerTool({
  name: 'attach_bottle_image',
  title: 'Attach a label/bottle photo',
  // Kept under 1024 characters: clients that turn MCP tools into function
  // definitions cut a longer description, losing the rules at its end.
  description:
    'Adds a label or bottle photo to one of the user\'s bottles, from an https image URL (e.g. a retailer\'s ' +
    'product image) or base64 data (a photo the user shared; JPEG/PNG/WebP). Photos go through background ' +
    'removal, as in the app, so a whole bottle works best; a photo of the label alone, filling the frame, passes ' +
    'label_only: true and keeps its background. Attach ONCE per wine: the photo shows on ALL the user\'s bottles ' +
    'of that wine, so check get_bottle → photos first; the response gives photos_before and shows_on_bottles. ' +
    'Pass wine_id instead of bottle_id when you only know the wine (the photo goes on the newest active bottle ' +
    'of it). Confirm with the user before attaching. Reversible via undo_last.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  inputSchema: {
    bottle_id: objectId.optional().describe('The bottle to attach the photo to (from search_bottles / add_bottle)'),
    wine_id: objectId.optional().describe('Alternative to bottle_id: the registry wine — the photo goes on your newest active bottle of it (it shows on all of them anyway)'),
    image_url: z.string().url().optional().describe('https URL of the image (retailer/CDN product image)'),
    image_base64: z.string().max(MAX_BASE64_CHARS).optional().describe('Base64 image data (no data: prefix needed); alternative to image_url'),
    credit: z.string().max(200).optional().describe('Optional attribution/source note — admin accounts only; silently ignored for regular users (matches the web app)'),
    // A photo of the label alone, filling the frame: background removal
    // expects a bottle and cuts a flat label's edges away, so its background
    // is kept — the app's "Keep the background" for the same photo. Named for
    // what the photo IS, not for what to do with it: a broad keep_background
    // gets set on whole-bottle photos, which then keep their backgrounds.
    // A bottle-shaped
    // picture is cut out even with the flag (see BOTTLE_SHAPED).
    label_only: z.boolean().optional().describe('true ONLY for a photo of the label alone, cropped or rectified so the label fills the frame (no bottle, table or shelf in it): it keeps its background, with no background removal (which expects a bottle and would cut the label\'s edges away). Never set it for a retailer product image or any photo with the bottle in it. A tall, narrow, bottle-shaped picture is cut out anyway, with a warning.'),
    // Kept in the schema so a caller that still sends it is not refused
    // (docs/mcp-versioning.md: removing an input field is breaking), but it
    // does nothing: a bottle photo is always cut out; label_only covers the
    // one case that keeps its background.
    keep_background: z.boolean().optional().describe('Deprecated and ignored. A photo with the bottle in it is always cut out; for a photo of the label alone, filling the frame, pass label_only: true instead.'),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'attach_bottle_image');
    if (replayed) return replayed;

    if (!args.image_url && !args.image_base64) {
      return fail('invalid_input', 'Provide image_url (https) or image_base64.');
    }
    if (args.image_url && args.image_base64) {
      return fail('invalid_input', 'Provide image_url OR image_base64, not both.');
    }

    if (!args.bottle_id && !args.wine_id) {
      return fail('invalid_input', 'Provide bottle_id (from search_bottles) or wine_id (the registry wine — the photo then goes on your newest active bottle of it).');
    }
    if (args.bottle_id && args.wine_id) {
      return fail('invalid_input', 'Provide bottle_id OR wine_id, not both — with both, a mismatch would silently land the photo on the bottle\'s wine.');
    }
    let bottleId = args.bottle_id;
    if (!bottleId) {
      // wine_id: the effect is per wine, so any of the user's bottles will do —
      // the newest active one in a cellar the user can still edit (a bottle left
      // in a cellar they were removed from must not be picked and then refused).
      const Cellar = require('../../models/Cellar');
      const editable = await Cellar.find({
        deletedAt: null,
        $or: [{ user: ctx.user.id }, { members: { $elemMatch: { user: ctx.user.id, role: { $in: ['editor', 'owner'] } } } }],
      }).select('_id').lean();
      const own = await Bottle.findOne({
        user: ctx.user.id, wineDefinition: args.wine_id, status: 'active', cellar: { $in: editable.map((c) => c._id) },
      }).sort({ createdAt: -1 }).select('_id').lean();
      if (!own) return fail('not_found', 'You have no active bottle of that wine in a cellar you can edit. Add one first (resolve_wine → add_bottle), then attach the photo.');
      bottleId = String(own._id);
    }
    const access = await resolveBottleAccess(ctx.user.id, bottleId, 'editor');
    if (!access) return fail('not_found', MSG_BOTTLE_NOT_FOUND);
    const { bottle } = access;

    // Resolve the bytes. Failures here are the caller's fault (bad URL, too
    // big, not an image) → invalid_input with the guard's own message.
    let buffer;
    if (args.image_url) {
      try {
        const fetched = await safeFetchImage(args.image_url);
        buffer = fetched.buffer;
      } catch (err) {
        return fail('invalid_input', `Could not fetch that image: ${err.message}`);
      }
    } else {
      // Accept a bare base64 string or a data: URL — strip the prefix if present.
      const b64 = String(args.image_base64).replace(/^data:image\/[a-z+]+;base64,/i, '');
      buffer = Buffer.from(b64, 'base64');
      if (buffer.length === 0) return fail('invalid_input', 'image_base64 did not decode to any bytes.');
    }

    // Shared pipeline: validate + strip metadata + persist + background-remove.
    // wineDefinitionId makes the photo WINE-linked exactly like the web upload
    // (routes/images.js): it then shows on all the user's bottles of this wine
    // and enters the registry-image review pipeline. Without it the photo is
    // stranded on the single bottle, and identical bottles each need their
    // own copy.
    // credit is gated + sanitised INSIDE the shared pipeline (admin-only,
    // stripHtml) — same rule as the web upload route, one implementation.
    const wineDefinitionId = bottle.wineDefinition
      ? String(bottle.wineDefinition._id || bottle.wineDefinition)
      : null;
    // What the user already had, so a duplicate is visible in the answer and
    // "attach once per wine" can be honoured. Counts are a courtesy — never
    // fatal.
    const count = (p) => Promise.resolve(p).then((n) => (Number.isFinite(n) ? n : null)).catch(() => null);
    const photosBefore = await count(BottleImage.countDocuments({
      uploadedBy: ctx.user.id, status: { $ne: 'rejected' }, kind: { $ne: 'label-scan' },
      $or: [{ bottle: bottle._id }, ...(wineDefinitionId ? [{ wineDefinition: wineDefinitionId }] : [])],
    }));
    // The background is removed from every bottle photo and kept only for a
    // label-only one. The flag is the model's word for it, so a picture
    // shaped like a whole bottle (tall and narrow, as retailer product shots
    // are) is cut out anyway: the rule holds even when a model sets
    // label_only on the wrong photo. keep_background is ignored, and said so.
    const notes = [];
    let keepBackground = args.label_only === true;
    if (keepBackground) {
      const shape = await imageShape(buffer);
      if (shape && shape.height / shape.width >= BOTTLE_SHAPED) {
        keepBackground = false;
        notes.push('This picture is tall and narrow like a whole bottle, so its background was removed; label_only is for a photo of the label alone, filling the frame.');
      }
    }
    if (args.keep_background === true && args.label_only !== true) {
      notes.push('keep_background is ignored: a photo with the bottle in it is always cut out. For a photo of the label alone, filling the frame, pass label_only: true.');
    }
    // The pipeline writes the 'image.attach' audit row, naming this surface.
    const result = await ingestBottleImage({
      buffer, userId: ctx.user.id, userRoles: ctx.user.roles, bottle, wineDefinitionId, credit: args.credit || null,
      keepBackground, via: 'mcp',
    }, ctx.req);
    if (result.error) {
      // 4xx = the caller's image is bad (invalid_input); 5xx = a transient
      // infra fault → `unavailable` (not the agent's cadence).
      return fail(result.error.status >= 500 ? 'unavailable' : 'invalid_input', result.error.message);
    }
    const image = result.image;

    const showsOn = wineDefinitionId
      ? await count(Bottle.countDocuments({ user: ctx.user.id, wineDefinition: wineDefinitionId, status: 'active' }))
      : 1;
    // 'processed' = the background was kept, so nothing runs; otherwise the
    // row waits for background removal ('uploaded' → queued).
    const state = image.status === 'processed' ? 'awaiting_review' : 'queued';
    const warnings = [
      ...notes,
      ...(photosBefore > 0
        ? [`This wine already had ${photosBefore} photo(s) from you — if this one duplicates it, undo_last removes it.`]
        : []),
    ];
    const envelope = {
      summary: `Attached a photo to vintage ${bottle.vintage}` +
        (wineDefinitionId ? ` — it shows on ${showsOn == null ? 'all' : showsOn} of your bottle(s) of this wine` : '') +
        (state === 'queued' ? ' (background removal in progress)' : ' (background kept, awaiting review)'),
      data: {
        image_id: image._id,
        bottle_id: bottle._id,
        wine_id: wineDefinitionId,
        status: image.status,
        state,
        source: args.image_url ? 'url' : 'upload',
        shows_on_all_bottles_of_wine: !!wineDefinitionId,
        shows_on_bottles: showsOn,
        photos_before: photosBefore,
        background_kept: image.keepBackground === true,
        check: 'get_bottle → photos lists every photo of this bottle with its state',
        undo: 'undo_last removes the photo',
      },
    };
    await logAction(ctx, {
      tool: 'attach_bottle_image',
      action: 'attach_image',
      bottle: bottle._id,
      cellar: bottle.cellar,
      detail: { imageId: String(image._id) },
      idempotencyKey: args.idempotency_key || null,
      result: envelope,
    });
    return ok(envelope.summary, envelope.data, warnings.length ? { warnings } : undefined);
  },
});

// get_photo. get_bottle → photos and get_wine →
// image hand out URLs, and an MCP client cannot open any of them: the uploads
// sit behind the app, and Claude's fetch refuses URLs that arrive in tool
// results. So the pixels travel as an MCP image content block instead, the
// way the sommelier's get_pending_wine_images already does for label frames.
// Visibility is the photo-list rule, unchanged: the caller's own rows in any
// state (their label-scan frames included — the sharpest image of a label),
// other people's rows only once published, and the registry picture of any
// wine. Nothing new is stored and nothing new is exposed.
registerTool({
  name: 'get_photo',
  title: 'See one photo',
  description:
    'Returns the PIXELS of one photo as image content, so you can read a label yourself — the name as printed, ' +
    'the ABV, the cuvée, a lot code — instead of guessing from a URL no client can open. Pass an image_id from ' +
    'get_bottle → photos (items or label_scans) or from attach_bottle_image, or a wine_id for the registry picture ' +
    'of a wine. You see the user\'s own photos in any state (rejected included) and their label-scan frames as ' +
    'shot; other people\'s photos only once published in the gallery. Downscaled to fit 1024 px, JPEG. One image ' +
    'per call; read the caption text first — it says what the image is (a label frame, a gallery photo, the ' +
    'registry picture) and whose. What you read on a label is evidence for suggest_wine_correction / ' +
    'suggest_wine_public_value; say where the value came from when you file one.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {
    image_id: objectId.optional().describe('A photo id from get_bottle → photos (items or label_scans) or attach_bottle_image'),
    wine_id: objectId.optional().describe('Alternative to image_id: the registry wine whose public picture you want'),
  },
  handler: async (args, ctx) => {
    if (!ctx?.user || ctx?.anonymous) return fail('forbidden_scope', 'get_photo needs a signed-in connection.');
    if (!!args.image_id === !!args.wine_id) return fail('invalid_input', 'Provide image_id OR wine_id, exactly one.');
    return args.image_id ? bottlePhoto(args.image_id, ctx) : registryPicture(args.wine_id);
  },
});

// The credit line of a photo the caller did not upload: the uploader typed it,
// or it came with their file.
const CREDIT_IS_SOMEONE_ELSES = writtenByOthers('credit');

async function bottlePhoto(imageId, ctx) {
  const img = await BottleImage.findById(imageId).lean();
  const mine = !!img && img.uploadedBy != null && String(img.uploadedBy) === String(ctx.user.id);
  const isScan = !!img && img.kind === 'label-scan';
  const published = !!img && !isScan && img.status === 'approved' && img.visibility === 'public';
  // Not-found and not-visible are one answer: a stranger's unpublished photo
  // does not exist as far as this caller is concerned.
  if (!img || !(mine || published)) return fail('not_found', 'No photo with that id is visible to you.');

  // The owner sees their own frame as shot (background removal can eat a
  // corner of a label); everyone else sees only what was published.
  const ref = mine
    ? (img.originalUrl || img.processedUrl)
    : (img.processedUrl || (img.keepBackground ? img.originalUrl : null));

  if (isScan) {
    const side = img.side === 'back' ? 'back' : 'front';
    return respond(ref, `The ${side.toUpperCase()} label frame you scanned to identify this wine (image_id ${img._id})`, {
      image_id: String(img._id),
      kind: 'label-scan',
      side,
      mine: true,
      meaning: 'a frame scanned for identification; it is not shown on the bottle',
      wine_id: img.wineDefinition ? String(img.wineDefinition) : null,
    });
  }
  const state = photoState(img, ctx.user.id);
  const caption = mine
    ? `Your photo of this bottle (${state.state}, image_id ${img._id})`
    : `A gallery photo of this wine, published by another member${state.credit ? ` (credit: ${state.credit})` : ''} (image_id ${img._id})`;
  return respond(ref, caption, {
    image_id: String(img._id),
    kind: 'bottle',
    mine,
    state: state.state,
    meaning: state.meaning,
    registry_image: state.registry_image,
    credit: state.credit,
    wine_id: img.wineDefinition ? String(img.wineDefinition) : null,
  }, mine ? {} : CREDIT_IS_SOMEONE_ELSES);
}

async function registryPicture(wineId) {
  const w = await WineDefinition.findById(wineId).select('name producer image imageCredit').lean();
  if (!w) return fail('not_found', 'No registry wine with that id.');
  const label = `${w.producer ? `${w.producer} — ` : ''}${w.name}`;
  if (!w.image) return ok(`"${label}" has no registry picture yet`, { wine_id: String(w._id), kind: 'registry', image: null });
  return respond(w.image, `The registry picture of ${label}${w.imageCredit ? ` (credit: ${w.imageCredit})` : ''}`, {
    wine_id: String(w._id),
    kind: 'registry',
    credit: w.imageCredit || null,
  }, CREDIT_IS_SOMEONE_ELSES);
}

// Caption text FIRST so the model reads what the image is before the pixels.
// `marker` is the written_by_others extra, for a photo that is not the caller's.
async function respond(ref, caption, data, marker = {}) {
  let rendered;
  try {
    rendered = await renderImage(ref);
  } catch (err) {
    console.warn('[mcp] get_photo read failed:', err.message);
    return fail('unavailable', 'The photo file could not be read right now — retry later.');
  }
  if (!rendered) {
    const src = imageSource(ref);
    if (src && src.kind === 'external') {
      return ok(`${caption} — hosted elsewhere`, {
        ...data, url: src.url,
        note: 'This picture is an external link, not a file this server holds, so it cannot be rendered over MCP.',
      }, marker);
    }
    return fail('unavailable', 'No image file is stored for this photo.');
  }
  return {
    content: [
      { type: 'text', text: JSON.stringify({ summary: caption, data: { ...data, bytes: rendered.bytes, max_edge: IMAGE_MAX_EDGE, guidance: PHOTO_TEXT_IS_DATA }, ...marker }) },
      { type: 'image', data: rendered.data, mimeType: rendered.mimeType },
    ],
  };
}

// set_photo_label: the "Adjust the label close-up" of the photo gallery, for
// any published photo and the user's own. Same body as PUT /api/images/:id/label
// (services/labelCropOps), which also writes the audit row.

const BOX = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0.05).max(1),
  h: z.number().min(0.05).max(1),
});

registerTool({
  name: 'set_photo_label',
  title: 'Set where the label is on a photo',
  description:
    'Sets the label crop of a photo: the part a bottle card shows when the user chose the label view ' +
    '(get_preferences → card_image). box = { x, y, w, h } as fractions of the photo, measured from its top-left ' +
    'corner, each side at least 0.05; box null = show the whole photo; auto true = let the automatic finder look ' +
    'again. The current crop is photos.items[].label on get_bottle. Look at the photo with get_photo first and ' +
    'confirm the crop with the user. Works on the user\'s own photos (mine:true) and on every PUBLISHED photo, the ' +
    'wine\'s picture included, whoever took it: there the change shows for EVERYONE at once (for_everyone:true in the ' +
    'answer) and a curator looks at it afterwards, so only move a crop that is wrong, onto the front label with the ' +
    'producer and the wine name whole. At most 100 published photos a day (budget_exhausted). A sommelier or admin ' +
    'may also fix a photo in list_image_queue, where review_image takes the crop as label_box and check_photo_label ' +
    'decides the label_crop queue. Reversible: set it again.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    image_id: objectId.describe('An image_id from get_bottle → photos, or from list_image_queue'),
    box: BOX.nullable().optional().describe('Where the label is, fractions of the photo; null = show the whole photo'),
    auto: z.boolean().optional().describe('true = let the automatic finder look again instead of giving a box'),
  },
  handler: async (args, ctx) => {
    if (!ctx?.user || ctx?.anonymous) return fail('forbidden_scope', 'set_photo_label needs a signed-in connection.');
    if ((args.box !== undefined) === (args.auto === true)) {
      return fail('invalid_input', 'Send box ({ x, y, w, h } or null for the whole photo) OR auto:true — exactly one.');
    }
    const { setPhotoLabel } = require('../../services/labelCropOps');
    const result = await setPhotoLabel({ req: ctx.req, user: ctx.user, via: 'mcp' }, args.image_id,
      args.auto === true ? { auto: true } : { box: args.box });
    if (result.error) {
      const code = { 404: 'not_found', 409: 'conflict', 429: 'budget_exhausted' }[result.error.status] || 'invalid_input';
      return fail(code, result.error.body.error);
    }
    const { label, forEveryone } = result;
    return ok(`Photo ${args.image_id} ${label.box ? 'now shows its label crop' : 'is shown whole'}${forEveryone ? ', for everyone' : ''}`, {
      image_id: args.image_id,
      label: { box: label.box, source: label.source, has_crop: !!label.url },
      for_everyone: !!forEveryone,
    });
  },
});

// set_photo_side: the "Front / Back label" mark of the bottle page. Same body
// as PUT /api/images/:id/side (services/photoSideOps), which also writes the
// audit row.

registerTool({
  name: 'set_photo_side',
  title: 'Mark a photo as the front or the back label',
  description:
    'Marks one of the user\'s own photos (get_bottle → photos.items[] with mine:true; its current mark is side) as ' +
    'showing the front or the back of the bottle. A back-label photo stays on the bottle for its details (ABV, ' +
    'producer text) but is never chosen as the bottle\'s picture on cards and lists while a front photo of the wine ' +
    'exists; a photo the user starred with set_bottle_default_image still comes first. Use it after attaching a ' +
    'back-label photo, or when the user says a card shows the back. The user\'s mark replaces the one a curator set. ' +
    'Reversible: set it again.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    image_id: objectId.describe('An image_id from get_bottle → photos (one of the user\'s own, mine:true)'),
    side: z.enum(['front', 'back']).describe('Which face of the bottle the photo shows'),
  },
  handler: async (args, ctx) => {
    if (!ctx?.user || ctx?.anonymous) return fail('forbidden_scope', 'set_photo_side needs a signed-in connection.');
    const { setPhotoSide } = require('../../services/photoSideOps');
    const result = await setPhotoSide({ req: ctx.req, user: ctx.user, via: 'mcp' }, args.image_id, args.side);
    if (result.error) {
      const code = { 404: 'not_found' }[result.error.status] || 'invalid_input';
      return fail(code, result.error.body.error);
    }
    return ok(result.side === 'back'
      ? `Photo ${args.image_id} is marked as the back label`
      : `Photo ${args.image_id} is marked as the front`, { image_id: args.image_id, side: result.side, changed: result.changed });
  },
});

// set_bottle_default_image / delete_bottle_image: the two photo actions the
// bottle page has and the MCP lacked. Both run services/imageOps, the same
// code as PUT /api/bottles/:id/default-image and DELETE /api/images/:id.

registerTool({
  name: 'set_bottle_default_image',
  title: 'Choose which photo a bottle shows',
  description:
    'Sets the photo a bottle shows by default (cards, lists, the bottle page) — one of its own photos or a ' +
    'published picture of its wine: an image_id from get_bottle → photos (photos.default_image_id is the current ' +
    'choice). image_id null clears the choice, so the bottle falls back to the usual picture. Confirm with the user ' +
    'first. Reversible via undo_last.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    bottle_id: objectId,
    image_id: objectId.nullable().describe('An image_id from get_bottle → photos, or null to clear the choice'),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    const replayed = await replay(ctx, args.idempotency_key, 'set_bottle_default_image');
    if (replayed) return replayed;
    const access = await resolveBottleAccess(ctx.user.id, args.bottle_id, 'editor');
    if (!access) return fail('not_found', MSG_BOTTLE_NOT_FOUND);
    const { bottle } = access;
    const { setBottleDefaultImage } = require('../../services/imageOps');
    const result = await setBottleDefaultImage(bottle, args.image_id || null, ctx.req);
    if (result.error) {
      return fail(result.error.status === 404 ? 'not_found' : 'invalid_input',
        result.error.status === 404 ? 'That photo is not one of this bottle\'s — use an image_id from get_bottle → photos.' : result.error.message);
    }
    const now = bottle.defaultImage ? String(bottle.defaultImage) : null;
    if (now === (result.prev || null)) {
      // Already the choice: no ledger row, so undo_last never spends a step
      // "restoring" what did not change (same as update_bottle's no-op path).
      await releaseClaim(ctx, args.idempotency_key, 'set_bottle_default_image');
      return ok('No change — that is already the bottle\'s default photo', { bottle_id: bottle._id, default_image_id: now });
    }
    const envelope = {
      summary: now ? `Bottle ${bottle._id} now shows photo ${now} by default` : `Bottle ${bottle._id} has no chosen default photo now`,
      data: { bottle_id: bottle._id, default_image_id: now, previous_image_id: result.prev, undo: 'undo_last restores the previous choice' },
    };
    await logAction(ctx, {
      tool: 'set_bottle_default_image',
      action: 'default_image',
      bottle: bottle._id,
      cellar: bottle.cellar,
      detail: { imageId: now },
      prev: { defaultImage: result.prev },
      idempotencyKey: args.idempotency_key || null,
      result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});

registerTool({
  name: 'delete_bottle_image',
  title: 'Delete one of the user\'s own photos (needs confirm)',
  description:
    'Deletes a photo the user uploaded (an image_id from get_bottle → photos with mine:true), for a wrong, ' +
    'duplicate or unwanted picture. It disappears from every bottle of the wine it showed on — and, if it was ' +
    'published for everyone (state published), from other users\' bottles too. NOT reversible — ' +
    'the file is deleted — so show the user which photo (get_photo lets you look at it) and get an explicit yes, ' +
    'then call with confirm:true. A photo that has become the wine\'s registry picture cannot be deleted here ' +
    '(other people\'s pages show it); the user reports it on the bottle page instead.',
  scope: 'write',
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  inputSchema: {
    image_id: objectId.describe('An image_id from get_bottle → photos (the user\'s own, mine:true)'),
    confirm: z.boolean().describe('Must be true — only after the user explicitly agreed to delete this photo'),
    idempotency_key: z.string().max(100).optional(),
  },
  handler: async (args, ctx) => {
    if (args.confirm !== true) {
      return fail('invalid_input', 'delete_bottle_image needs confirm:true — show the user the photo and ask before deleting. It cannot be undone.');
    }
    const replayed = await replay(ctx, args.idempotency_key, 'delete_bottle_image');
    if (replayed) return replayed;
    const { deleteOwnImage } = require('../../services/imageOps');
    const result = await deleteOwnImage(args.image_id, ctx.user.id, ctx.req);
    if (result.error) {
      if (result.error.status === 404) return fail('not_found', 'No photo of yours with that id. Use an image_id from get_bottle → photos with mine:true.');
      return fail('conflict', result.error.message);
    }
    const { image } = result;
    const envelope = {
      summary: `Deleted photo ${image._id}`,
      data: { image_id: image._id, bottle_id: image.bottle || null, wine_id: image.wineDefinition || null, undo: 'not reversible — the file is gone' },
    };
    await logAction(ctx, {
      tool: 'delete_bottle_image',
      action: 'delete_image',
      bottle: image.bottle || undefined,
      detail: { imageId: String(image._id) },
      idempotencyKey: args.idempotency_key || null,
      result: envelope,
    });
    return ok(envelope.summary, envelope.data);
  },
});

module.exports = {};
