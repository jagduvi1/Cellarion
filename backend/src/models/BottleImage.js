const mongoose = require('mongoose');

const bottleImageSchema = new mongoose.Schema({
  bottle: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Bottle',
    default: null,
    index: true
  },
  wineDefinition: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'WineDefinition',
    default: null,
    index: true
  },
  uploadedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },
  // The sanitised (EXIF-stripped) upload as received. TRANSIENT for an
  // ordinary bottle photo: it exists only until background removal succeeds,
  // then services/imageProcessor.discardOriginal deletes the file and nulls
  // this — the processed image is the only copy Cellarion keeps (a raw
  // frame shows the kitchen, a hand, a face, and nothing needs it once
  // rembg has run). It STAYS where it is the only or the
  // intended file: a keepBackground row (processedUrl === originalUrl), a row
  // whose rembg run failed (the retry needs its source), an imported photo
  // that was never cropped, and kind:'label-scan' curation evidence, which has
  // its own bounded retention (services/scanImageRetentionJob).
  originalUrl: {
    type: String,
    default: null
  },
  processedUrl: {
    type: String,
    default: null
  },
  status: {
    type: String,
    enum: ['uploaded', 'processing', 'processed', 'approved', 'rejected'],
    default: 'uploaded',
    index: true
  },
  credit: {
    type: String,
    default: null,
    trim: true
  },
  reviewedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  reviewedAt: {
    type: Date,
    default: null
  },
  visibility: {
    type: String,
    enum: ['private', 'public'],
    default: 'public'
  },
  // The uploader asked us NOT to run background removal on this photo. rembg
  // assumes a bottle on a background: on a photo of just the label, or a
  // retailer product shot, it keeps whatever "figure" it finds on the label
  // and cuts the rest away, so label photos come back cropped. When true the original
  // IS the kept image (processedUrl = originalUrl): processImage / retry never
  // send it to rembg, and discardOriginal never deletes it.
  keepBackground: {
    type: Boolean,
    default: false
  },
  // What this image IS, so the one collection can hold two things that must
  // never be confused. 'bottle' (the default, also for a row without the
  // field) = a user's photo of their bottle: gallery-eligible, wine-image-
  // eligible, public once approved. 'label-scan' = the original frame handed to
  // the AI label scanner, kept ONLY so a curator working the pending-identity
  // queue can read the label the extraction got wrong. A label-scan row is
  // always visibility:'private', never has a `bottle`, is never assignedToWine,
  // and therefore appears in no gallery and no public listing. The public
  // { status:'approved', visibility:'public' } gates exclude it on their own,
  // but a lookup keyed on wineDefinition + uploader does NOT (unfiltered, the
  // cellar view's pending-photo lookup would serve scan frames as card
  // images) — every such query must filter `kind: { $ne: 'label-scan' }`
  // explicitly. That is what this field is for.
  kind: {
    type: String,
    enum: ['bottle', 'label-scan'],
    default: 'bottle',
    index: true
  },
  // WHICH FACE of the bottle this frame shows. Read for kind:'label-scan'
  // evidence, and for kind:'bottle' photos by the card picture
  // (services/bottleImageUrls): a back label is never a bottle's picture while
  // a front photo exists. Set by a curator on review (MCP review_image), on the
  // back label of an approved wine request (routes/admin/wineRequests.js), and
  // by the uploader (services/photoSideOps).
  //
  // Exists because the back label is the rescue path when the front scan came
  // back incomplete: both frames are kept as curation evidence on the same
  // pending wine (WineDefinition.scanImage / .scanImageBack), and a curator
  // being shown two photos must be told which is which — "the producer is not
  // on this one" is a different statement about a front label than about a
  // back label. Same data category, same retention, same sweeps as the front
  // scan: this field distinguishes evidence, it does not create a new class of
  // it.
  side: {
    type: String,
    enum: ['front', 'back'],
    default: 'front'
  },
  // true once the uploader chose `side` themselves: their mark stands, and a
  // curator's review no longer changes it.
  sideByOwner: {
    type: Boolean,
    default: undefined
  },
  // PURPOSE-BOUND retention deadline for a kind:'label-scan' row whose wine has
  // LEFT the pending-identity queue. Stamped on the TRANSITION itself — the
  // WineDefinition post('save') hook, via services/labelScanAccess
  // .stampPromotedScanRetention, so no promoting write path can forget — and
  // enforced by the daily sweep (services/scanImageRetentionJob): when it
  // passes, the file and this document are deleted and WineDefinition.scanImage
  // is nulled.
  //
  // Why a scan outlives its queue at all: a curator's completion can be WRONG,
  // and a label that became unreadable the instant the row promoted would take
  // with it the only evidence that could correct it (see
  // services/labelScanAccess for the full argument). The window is 7 days.
  //
  // null means NO CLOCK HAS STARTED, not "expired": every scan on a wine that
  // is still pending, and every row never stamped. Those are governed by their
  // wine's pending state and by the 30-day unattached sweep, never by this
  // field. GDPR: this REDUCES retention (without it a promoted wine's scan would
  // be kept indefinitely) — it never extends it.
  retainUntil: {
    type: Date,
    default: null
  },
  assignedToWine: {
    type: Boolean,
    default: false
  },
  // The vintage the photo was taken of — its bottle's vintage at upload, kept
  // in step when that bottle's vintage is edited (utils/imageVintage). null =
  // not tied to a vintage: a wine-level upload, an unknown year, or a label
  // scan. Lets a 2016 bottle show a 2016 label rather than the 2015 one.
  // A row without the key gets one from the boot-time backfill
  // (services/imageVintageBackfill).
  vintage: {
    type: String,
    trim: true,
    maxlength: 10,
    default: null
  },
  // An admin's choice of THE photo for this wine + vintage (PUT
  // /api/admin/images/:id/set-vintage-official). Without one, a vintage shows
  // the wine's official image when it is of that vintage, else the first
  // photo of it approved — derived on read (utils/imageVintage
  // .pickVintageOfficials), so this flag is only ever an override.
  assignedToVintage: {
    type: Boolean,
    default: false
  },
  // SHA-256 (hex) of the stored image file bytes (the cropped image, or the
  // original when there is no crop). Set on import so a cellar export re-imported
  // by the same user reuses an already-stored identical image instead of writing
  // a duplicate copy to disk (see services/cellarImport.js).
  contentHash: {
    type: String,
    default: null
  },
  // The front label on this photo, for the label view of bottle cards
  // (User.preferences.cardImage) — services/labelCrop. null = not looked at
  // yet: the backfill picks the row up. `box` is where the label is, as
  // fractions of the kept image (processedUrl); null means "show the whole
  // photo": no label found, a photo kept with its background (usually already
  // a picture of the label), or a person chose the whole bottle. `url` is the
  // rendered crop under /api/uploads/labels/, a new file name on every change
  // because that folder is cached as immutable. `source` 'auto' is the
  // finder's, stamped with its `finder` version and redone when the finder
  // improves; 'manual' is a person's and is never redone. The crop is cut from
  // the photo: same visibility, deleted with it (imageProcessor.unlinkImageFiles).
  label: {
    type: new mongoose.Schema({
      box: {
        type: new mongoose.Schema({ x: Number, y: Number, w: Number, h: Number }, { _id: false }),
        default: null,
      },
      url: { type: String, default: null },
      source: { type: String, enum: ['auto', 'manual'], required: true },
      finder: { type: String, default: null },
      confidence: { type: Number, default: null },
      setAt: { type: Date, default: Date.now },
    }, { _id: false }),
    default: null,
  },
  // A member moved the label close-up (services/labelCropOps) and no curator
  // has looked at it since. `before` is the close-up as it was before the first
  // unchecked change, so "put it back" returns to what was last in order,
  // however many changes came after. It names nobody: who changed it is in the
  // activity log. Recorded on a private photo too, but only published ones are
  // listed for the curator (services/labelCheckOps), so a photo published later
  // joins the list by itself. null = nothing to check.
  labelChange: {
    type: new mongoose.Schema({
      at: { type: Date, required: true },
      before: {
        type: new mongoose.Schema({
          box: {
            type: new mongoose.Schema({ x: Number, y: Number, w: Number, h: Number }, { _id: false }),
            default: null,
          },
          source: { type: String, enum: ['auto', 'manual'], required: true },
          finder: { type: String, default: null },
          confidence: { type: Number, default: null },
        }, { _id: false }),
        required: true,
      },
    }, { _id: false }),
    default: null,
  },
  // Reports raised by users who can SEE this image. Two populations need this
  // and only one of them is abuse:
  //   - someone else's photo on a shared wine page: the only lever a viewer has
  //   - the uploader's OWN photo once it has been assigned to a wine, which
  //     makes it registry content they can no longer simply delete
  // A report never removes anything; an admin decides, using the existing
  // reject flow. Bounded at REPORTS_MAX because this array rides along on
  // every gallery read, and one determined reporter must not grow a document.
  reports: {
    type: [{
      user:   { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
      reason: { type: String, required: true, trim: true, maxlength: 40 },
      detail: { type: String, default: null, trim: true, maxlength: 500 },
      createdAt: { type: Date, default: Date.now },
    }],
    default: [],
  },
  // First unresolved report — the admin queue sorts on it, and its presence is
  // the "needs a look" flag. Cleared when an admin approves the image as fine.
  reportedAt: {
    type: Date,
    default: null,
    index: true,
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

bottleImageSchema.index({ status: 1, createdAt: -1 });
bottleImageSchema.index({ bottle: 1, status: 1 });
bottleImageSchema.index({ wineDefinition: 1, assignedToWine: 1 });
// The same-vintage photo lookups (cellar list, bottle page, gallery order).
bottleImageSchema.index({ wineDefinition: 1, vintage: 1 });
// unlinkIfUnreferenced / discardOriginal ask "does any OTHER row point at this
// file?" — on every processed upload — so the answer must be
// an index seek, not a collection scan. Partial: only rows that carry a URL.
bottleImageSchema.index({ originalUrl: 1 }, { partialFilterExpression: { originalUrl: { $type: 'string' } } });
bottleImageSchema.index({ processedUrl: 1 }, { partialFilterExpression: { processedUrl: { $type: 'string' } } });
// Dedup lookup on import: "does this user already have this exact image?"
// `sparse` has no effect here: uploadedBy is always set, so every row is indexed.
bottleImageSchema.index({ uploadedBy: 1, contentHash: 1 }, { sparse: true });
// The 30-day unattached-scan sweep (services/scanImageRetentionJob.js) reads
// exactly this shape: label scans that never reached a wine.
bottleImageSchema.index({ kind: 1, wineDefinition: 1, createdAt: 1 });
// The 7-day promoted-scan expiry sweep: label scans whose grace window has run
// out.
//
// PARTIAL, not sparse: `retainUntil` has `default: null`, so every document
// HAS the field and a sparse index would index all of them. A
// partialFilterExpression on the value restricts it to the promoted scans that
// carry a real deadline, which is also the only shape the sweep queries
// ({ kind: 'label-scan', retainUntil: { $type: 'date', $lt: now } }).
bottleImageSchema.index(
  { kind: 1, retainUntil: 1 },
  { partialFilterExpression: { retainUntil: { $type: 'date' } } }
);

// The curator's list of close-ups members changed, oldest first. Partial: only
// the few rows waiting for a look.
bottleImageSchema.index(
  { 'labelChange.at': 1 },
  { partialFilterExpression: { 'labelChange.at': { $type: 'date' } } }
);

bottleImageSchema.pre('save', function(next) {
  this.updatedAt = Date.now();
  next();
});

module.exports = mongoose.model('BottleImage', bottleImageSchema);
