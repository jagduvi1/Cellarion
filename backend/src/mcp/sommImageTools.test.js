/**
 * Photo review MCP tools (list_image_queue / review_image).
 *
 * Pins: structural role gating (invisible to a plain member, visible to somm
 * and admin; a read-only somm token sees only the lister) and the in-handler
 * re-check; what the queue may contain (never a label scan, never an upload
 * abandoned before its bottle was saved); that the uploader is never named
 * (a pseudonymous uploader_ref only) and every read leaves an audit row; the
 * IMAGE block shape; and which shared-service call each decision makes —
 * including the two rules this queue exists for: a photo is only made the
 * wine's main picture on an explicit "public_main", and a reject always
 * carries a reason the uploader reads.
 *
 * services/imageModerationOps is mocked here — its behaviour is pinned by its
 * own suite and by routes/admin/images.*.test.js, which run through it.
 */

jest.mock('../models/BottleImage', () => ({
  find: jest.fn(), findById: jest.fn(), countDocuments: jest.fn(), aggregate: jest.fn(), updateOne: jest.fn(),
}));
jest.mock('../models/Bottle', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/WineDefinition', () => ({ find: jest.fn() }));
jest.mock('../models/McpActionLog', () => ({ create: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../services/audit', () => ({ logAudit: jest.fn() }));
jest.mock('../services/photoBytes', () => ({
  renderImage: jest.fn(async () => ({ data: 'aW1n', mimeType: 'image/jpeg', bytes: 1000 })),
}));
jest.mock('../services/labelCheckOps', () => ({
  labelCheckFilter: jest.fn(async () => ({ theLabelList: true })),
  checkPhotoLabel: jest.fn(),
  closeUpSeen: jest.fn(async () => {}),
  reportedForLabelOnly: jest.requireActual('../services/labelCheckOps').reportedForLabelOnly,
}));
jest.mock('../services/labelCropOps', () => ({ setPhotoLabel: jest.fn() }));
jest.mock('../services/imageModerationOps', () => ({
  REJECT_REASON_MAX: 500,
  reviewState: jest.requireActual('../services/imageModerationOps').reviewState,
  approveImage: jest.fn(),
  rejectImage: jest.fn(),
  setOfficialImage: jest.fn(),
  setImageVisibility: jest.fn(),
  dismissImageReport: jest.fn(),
}));

const BottleImage = require('../models/BottleImage');
const Bottle = require('../models/Bottle');
const WineDefinition = require('../models/WineDefinition');
const McpActionLog = require('../models/McpActionLog');
const { logAudit } = require('../services/audit');
const { renderImage } = require('../services/photoBytes');
const { checkPhotoLabel, closeUpSeen } = require('../services/labelCheckOps');
const { setPhotoLabel } = require('../services/labelCropOps');
const ops = require('../services/imageModerationOps');
const { allTools, toolsForScopes } = require('./registry');
const { PHOTO_TEXT_IS_DATA } = require('./toolUtil');
const { uploaderRef } = require('./tools/sommImages');

const oid = (c) => c.repeat(24);
const ME = oid('a');
const UPLOADER = oid('9');
const SOMM_CTX = { user: { id: ME, roles: ['somm'] }, scopes: ['read', 'write'], req: { user: { id: ME, roles: ['somm'] }, headers: {} } };
const USER_CTX = { user: { id: ME, roles: ['user'] }, scopes: ['read', 'write'], req: { user: { id: ME, roles: ['user'] }, headers: {} } };

const tool = (name) => allTools().find((t) => t.name === name);
const parse = (res) => JSON.parse(res.content[0].text);
const chain = (value) => {
  const c = {};
  for (const m of ['sort', 'skip', 'limit', 'select', 'populate']) c[m] = jest.fn(() => c);
  c.lean = jest.fn(() => Promise.resolve(value));
  return c;
};

beforeEach(() => {
  jest.clearAllMocks();
  McpActionLog.create.mockResolvedValue({});
  BottleImage.updateOne.mockResolvedValue({});
});

describe('role gating', () => {
  test('invisible to a member, visible to somm and admin; a read-only somm token sees only the lister', () => {
    const names = (scopes, roles) => toolsForScopes(scopes, roles).map((t) => t.name);
    expect(names(['read', 'write'], ['user'])).not.toContain('list_image_queue');
    expect(names(['read', 'write'], ['user'])).not.toContain('review_image');
    expect(names(['read', 'write'], ['user'])).not.toContain('check_photo_label');
    for (const roles of [['somm'], ['admin']]) {
      expect(names(['read', 'write'], roles)).toEqual(expect.arrayContaining(['list_image_queue', 'review_image', 'check_photo_label']));
    }
    expect(names(['read'], ['somm'])).toContain('list_image_queue');
    expect(names(['read'], ['somm'])).not.toContain('review_image');
  });

  test('handlers refuse a role-less ctx even if reached', async () => {
    for (const n of ['list_image_queue', 'review_image', 'check_photo_label']) {
      const res = await tool(n).handler({ image_id: oid('1'), decision: 'public' }, USER_CTX);
      expect(parse(res).error.code).toBe('forbidden_scope');
    }
  });
});

describe('list_image_queue', () => {
  const PHOTO = {
    _id: oid('1'), bottle: oid('b'), wineDefinition: null, uploadedBy: UPLOADER,
    processedUrl: '/api/uploads/processed/front.webp', originalUrl: null, status: 'processed',
    visibility: 'public', keepBackground: false, assignedToWine: false, vintage: '2019', createdAt: new Date('2026-10-16'),
  };

  function seedPage(rows) {
    BottleImage.find.mockImplementation((filter) => {
      if (filter.bottle) return chain([{ _id: oid('1'), bottle: oid('b') }, { _id: oid('2'), bottle: oid('b') }]); // same-bottle lookup
      if (filter.assignedToWine) return chain([]);
      return chain(rows);
    });
    BottleImage.countDocuments.mockImplementation(async (filter) => (filter.bottle === null ? 3 : rows.length));
    BottleImage.aggregate.mockImplementation(async (pipeline) => {
      const match = pipeline[0].$match;
      if (match.uploadedBy) return [{ _id: UPLOADER, n: 4 }];
      return [];
    });
    Bottle.find.mockReturnValue(chain([{ _id: oid('b'), wineDefinition: oid('f'), vintage: '2019' }]));
    WineDefinition.find.mockReturnValue(chain([{ _id: oid('f'), name: 'Riesling Trocken', producer: 'Weingut X', type: 'white', image: null }]));
  }

  test('the pending queue excludes label scans and abandoned uploads, oldest first', async () => {
    seedPage([PHOTO]);
    await tool('list_image_queue').handler({}, SOMM_CTX);
    const queueFilter = BottleImage.find.mock.calls.map((c) => c[0]).find((f) => f.status === 'processed' && f.$or);
    expect(queueFilter).toEqual({
      kind: { $ne: 'label-scan' },
      status: 'processed',
      $or: [{ bottle: { $ne: null } }, { wineDefinition: { $ne: null } }],
    });
    const sortCall = BottleImage.find.mock.results[0].value.sort.mock.calls[0][0];
    expect(sortCall).toEqual({ createdAt: 1 });
  });

  test('each photo comes as a caption + image block with its wine, siblings and a pseudonymous uploader — never the uploader id', async () => {
    seedPage([PHOTO]);
    const res = await tool('list_image_queue').handler({}, SOMM_CTX);

    expect(res.content).toHaveLength(3);
    expect(res.content[1]).toEqual({ type: 'text', text: expect.stringContaining('image_id ' + oid('1')) });
    expect(res.content[1].text).toContain('"Weingut X — Riesling Trocken" 2019');
    expect(res.content[2]).toEqual({ type: 'image', data: 'aW1n', mimeType: 'image/jpeg' });
    expect(renderImage).toHaveBeenCalledWith('/api/uploads/processed/front.webp', { maxEdge: 1024, frames: [] });

    const body = parse(res);
    const p = body.data.photos[0];
    expect(p).toMatchObject({
      image_id: oid('1'),
      wine: { wine_id: oid('f'), producer: 'Weingut X', name: 'Riesling Trocken', type: 'white' },
      vintage: '2019',
      wine_main_picture: 'none',
      same_bottle_in_queue: [oid('2')],
      uploader_ref: uploaderRef(UPLOADER),
      uploader_photos_in_queue: 4,
      image_included: true,
    });
    expect(body.data.abandoned_uploads).toBe(3);
    expect(res.content[0].text).not.toContain(UPLOADER);
    // Members' photos and their report texts: read and judged, never followed.
    expect(body.data.guidance).toBe(PHOTO_TEXT_IS_DATA);
    expect(body.written_by_others).toEqual(['photos.wine', 'photos.credit', 'photos.reports.detail']);
  });

  test('a read that showed photos leaves an audit row naming the image ids', async () => {
    seedPage([PHOTO]);
    await tool('list_image_queue').handler({}, SOMM_CTX);
    expect(logAudit).toHaveBeenCalledWith(SOMM_CTX.req, 'image.moderation_read', { type: 'image', id: null },
      { imageIds: [oid('1')], queue: 'pending', via: 'mcp' });
  });

  test('every photo is shown with its close-up drawn on it, and the answer says the frame is not part of the photo', async () => {
    const box = { x: 0.1, y: 0.4, w: 0.8, h: 0.3 };
    // A change the uploader made while the photo waits is not shown as "before":
    // nobody else has seen the photo yet.
    seedPage([{ ...PHOTO, label: { box, source: 'manual' }, labelChange: { at: new Date(), before: { box: { x: 0, y: 0, w: 1, h: 0.2 }, source: 'auto' } } }]);
    const res = await tool('list_image_queue').handler({}, SOMM_CTX);
    expect(renderImage).toHaveBeenCalledWith(expect.any(String), { maxEdge: 1024, frames: [{ box, color: expect.any(String) }] });
    const { data } = parse(res);
    expect(data.photos[0].label).toEqual({ box, source: 'manual' });
    expect(data.photos[0]).not.toHaveProperty('label_before');
    expect(data.frame).toMatch(/not part of it/);
  });

  test('the label_crop queue draws the frame now and the one before, and gives both as numbers', async () => {
    const now = { x: 0.1, y: 0.4, w: 0.8, h: 0.3 };
    const before = { x: 0.2, y: 0.1, w: 0.6, h: 0.2 };
    const at = new Date('2026-12-20');
    seedPage([
      { ...PHOTO, status: 'approved', label: { box: now, source: 'manual' }, labelChange: { at, before: { box: before, source: 'auto' } } },
      { ...PHOTO, _id: oid('2'), status: 'approved', label: { box: null, source: 'auto' }, labelChange: null, reportedAt: at, reports: [{ user: oid('7'), reason: 'label-crop', createdAt: at }] },
    ]);
    const res = await tool('list_image_queue').handler({ queue: 'label_crop' }, SOMM_CTX);
    expect(BottleImage.find.mock.calls[0][0]).toEqual({ theLabelList: true });
    expect(renderImage).toHaveBeenNthCalledWith(1, expect.any(String), { maxEdge: 1024, frames: [
      { box: before, color: expect.any(String), dashed: true }, { box: now, color: expect.any(String) },
    ] });
    // Shown whole and never changed: nothing to draw.
    expect(renderImage).toHaveBeenNthCalledWith(2, expect.any(String), { maxEdge: 1024, frames: [] });
    const [changed, reported] = parse(res).data.photos;
    expect(changed).toMatchObject({ label: { box: now }, label_before: { box: before }, reported: false });
    expect(reported).toMatchObject({ label: { box: null }, reported: true });
    expect(reported).not.toHaveProperty('label_before');
    expect(JSON.stringify(parse(res))).not.toContain(oid('7'));
  });

  test('the reported queue lists published photos with an open report, with the reasons but not the reporters', async () => {
    const reported = { ...PHOTO, status: 'approved', reportedAt: new Date(), reports: [{ user: oid('7'), reason: 'not-this-wine', detail: 'This is the rosé', createdAt: new Date() }] };
    seedPage([reported]);
    const res = await tool('list_image_queue').handler({ queue: 'reported' }, SOMM_CTX);

    const filter = BottleImage.find.mock.calls[0][0];
    expect(filter).toEqual({ kind: { $ne: 'label-scan' }, reportedAt: { $ne: null }, status: { $ne: 'rejected' } });
    const p = parse(res).data.photos[0];
    expect(p.reports).toEqual([{ reason: 'not-this-wine', detail: 'This is the rosé', at: expect.any(String) }]);
    expect(res.content[0].text).not.toContain(oid('7'));
    expect(res.content[1].text).toContain('reported: not-this-wine');
  });

  test('an empty queue says so, and names the abandoned uploads left to the cleanup', async () => {
    seedPage([]);
    const body = parse(await tool('list_image_queue').handler({}, SOMM_CTX));
    expect(body.summary).toMatch(/empty .*3 abandoned/);
    expect(logAudit).not.toHaveBeenCalled();
  });
});

describe('review_image', () => {
  const pendingPhoto = (overrides = {}) => BottleImage.findById.mockReturnValue(chain({
    _id: oid('1'), kind: 'bottle', status: 'processed', visibility: 'public', reportedAt: null, bottle: oid('b'), wineDefinition: null, ...overrides,
  }));
  const approved = (extra = {}) => ({ ok: true, image: { _id: oid('1'), wineDefinition: oid('f') }, ...extra });

  test('a reject needs a reason; replace_main only goes with public_main', async () => {
    let res = await tool('review_image').handler({ image_id: oid('1'), decision: 'reject' }, SOMM_CTX);
    expect(parse(res).error.code).toBe('invalid_input');
    res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public', replace_main: true }, SOMM_CTX);
    expect(parse(res).error.code).toBe('invalid_input');
    expect(BottleImage.findById).not.toHaveBeenCalled();
  });

  test('a label scan, an abandoned upload or a missing id is not in the queue', async () => {
    for (const doc of [null, { _id: oid('1'), kind: 'label-scan', status: 'uploaded' }, { _id: oid('1'), kind: 'bottle', status: 'processed', bottle: null, wineDefinition: null }]) {
      BottleImage.findById.mockReturnValue(chain(doc));
      const res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public' }, SOMM_CTX);
      expect(parse(res).error.code).toBe('not_found');
    }
  });

  test('an already-decided photo without a report is a conflict, nothing called', async () => {
    pendingPhoto({ status: 'approved' });
    const res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public' }, SOMM_CTX);
    expect(parse(res).error.code).toBe('conflict');
    expect(ops.approveImage).not.toHaveBeenCalled();
  });

  test('"public" publishes WITHOUT making it the main picture; side is recorded; the ledger row is written', async () => {
    pendingPhoto();
    ops.approveImage.mockResolvedValue(approved({ madeOfficial: false, replacedImage: null }));

    const res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public', side: 'back' }, SOMM_CTX);

    expect(ops.approveImage).toHaveBeenCalledWith(expect.objectContaining({
      imageId: oid('1'), actorId: ME, visibility: 'public', official: false, replaceMain: false, via: 'mcp',
    }));
    expect(BottleImage.updateOne).toHaveBeenCalledWith({ _id: oid('1'), sideByOwner: { $ne: true } }, { $set: { side: 'back' } });
    const body = parse(res);
    expect(body.data).toMatchObject({ decision: 'public', was: 'pending', main_picture: false, side: 'back', uploader_notified: true });
    expect(McpActionLog.create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'review_image', action: 'somm_image_review' }));
  });

  test('a side the uploader marked themselves stands: the review says so and does not claim a side', async () => {
    pendingPhoto();
    ops.approveImage.mockResolvedValue(approved({ madeOfficial: false, replacedImage: null }));
    BottleImage.updateOne.mockResolvedValueOnce({ matchedCount: 0 });

    const res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public', side: 'front' }, SOMM_CTX);

    const data = parse(res).data;
    expect(data.side).toBeUndefined();
    expect(data.side_kept).toMatch(/uploader marked/);
  });

  test('"public_main" asks for the main picture, and a wine that has one comes back as a conflict with a hint', async () => {
    pendingPhoto();
    ops.approveImage.mockResolvedValue({ ok: false, code: 'conflict', message: 'The wine already has a picture', currentPicture: '/x.webp' });
    Bottle.findById.mockReturnValue(chain({ wineDefinition: oid('f') }));

    const res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public_main' }, SOMM_CTX);

    expect(ops.approveImage).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'public', official: true, replaceMain: false }));
    const err = parse(res).error;
    expect(err.code).toBe('conflict');
    expect(err.message).toContain(`get_photo (wine_id ${oid('f')})`);
    expect(err.message).toContain('Nothing was changed');
    expect(McpActionLog.create).not.toHaveBeenCalled();
  });

  test('"private" approves for the uploader only', async () => {
    pendingPhoto();
    ops.approveImage.mockResolvedValue(approved({ madeOfficial: false }));
    await tool('review_image').handler({ image_id: oid('1'), decision: 'private' }, SOMM_CTX);
    expect(ops.approveImage).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'private', official: false }));
  });

  test('"reject" passes the reason through and never records a side', async () => {
    pendingPhoto();
    ops.rejectImage.mockResolvedValue(approved());
    await tool('review_image').handler({ image_id: oid('1'), decision: 'reject', reason: 'This is a different wine.', side: 'front' }, SOMM_CTX);
    expect(ops.rejectImage).toHaveBeenCalledWith(expect.objectContaining({ reason: 'This is a different wine.', via: 'mcp' }));
    expect(BottleImage.updateOne).not.toHaveBeenCalled();
  });

  describe('the label close-up', () => {
    const box = { x: 0.1, y: 0.5, w: 0.8, h: 0.3 };
    const review = (args) => tool('review_image').handler({ image_id: oid('1'), ...args }, SOMM_CTX);
    beforeEach(() => {
      pendingPhoto();
      ops.approveImage.mockResolvedValue(approved({ madeOfficial: false, replacedImage: null }));
    });

    test('label_box corrects it once the photo is published, as the curator', async () => {
      setPhotoLabel.mockImplementation(async () => {
        expect(ops.approveImage).toHaveBeenCalled();
        return { label: { box, url: '/api/uploads/labels/n.webp', source: 'manual' }, forEveryone: true };
      });
      const res = await review({ decision: 'public_main', side: 'front', label_box: box });
      expect(setPhotoLabel).toHaveBeenCalledWith({ req: SOMM_CTX.req, user: SOMM_CTX.user, via: 'mcp' }, oid('1'), { box });
      expect(parse(res).data).toMatchObject({ decision: 'public_main', label: { box } });
      expect(closeUpSeen).not.toHaveBeenCalled();
    });

    test('left out, the close-up stays and counts as looked at; a private photo\'s does not', async () => {
      expect(parse(await review({ decision: 'public' })).data).not.toHaveProperty('label');
      expect(setPhotoLabel).not.toHaveBeenCalled();
      expect(closeUpSeen).toHaveBeenCalledTimes(1);
      expect(closeUpSeen).toHaveBeenCalledWith({ req: SOMM_CTX.req, via: 'mcp' }, oid('1'));
      closeUpSeen.mockClear();
      await review({ decision: 'private' });
      expect(closeUpSeen).not.toHaveBeenCalled();
    });

    test('a box outside the photo, or on a photo that is not published, is refused before anything is decided', async () => {
      expect(parse(await review({ decision: 'private', label_box: box })).error.code).toBe('invalid_input');
      expect(parse(await review({ decision: 'reject', reason: 'x', label_box: null })).error.code).toBe('invalid_input');
      expect(parse(await review({ decision: 'public', label_box: { x: 0.99, y: 0, w: 0.5, h: 0.5 } })).error.code).toBe('invalid_input');
      expect(ops.approveImage).not.toHaveBeenCalled();
      expect(ops.rejectImage).not.toHaveBeenCalled();
      expect(setPhotoLabel).not.toHaveBeenCalled();
    });

    test('when the crop cannot be cut the decision stands and the answer says what is left', async () => {
      setPhotoLabel.mockResolvedValue({ error: { status: 409, body: { error: 'This photo is not ready yet.', code: 'photo_not_ready' } } });
      const { data } = parse(await review({ decision: 'public', label_box: null }));
      expect(data).toMatchObject({ decision: 'public', label_not_set: expect.stringContaining('not ready') });
      expect(data).not.toHaveProperty('label');
    });
  });

  describe('on a reported photo', () => {
    const reportedPhoto = (visibility = 'public') => pendingPhoto({ status: 'approved', visibility, reportedAt: new Date() });

    test('"public" on a published photo dismisses the report', async () => {
      reportedPhoto();
      ops.dismissImageReport.mockResolvedValue(approved());
      const res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public' }, SOMM_CTX);
      expect(ops.dismissImageReport).toHaveBeenCalled();
      expect(parse(res).data).toMatchObject({ was: 'reported', uploader_notified: false });
    });

    test('a waiting close-up change stays for the label_crop list, whichever way it is published', async () => {
      reportedPhoto();
      ops.dismissImageReport.mockResolvedValue(approved());
      ops.setOfficialImage.mockResolvedValue(approved({ replacedImage: null }));
      for (const decision of ['public', 'public_main']) {
        const res = await tool('review_image').handler({ image_id: oid('1'), decision }, SOMM_CTX);
        expect(parse(res).data).toMatchObject({ decision, was: 'reported' });
      }
      reportedPhoto('private');
      ops.setImageVisibility.mockResolvedValue(approved());
      const res = await tool('review_image').handler({ image_id: oid('1'), decision: 'public' }, SOMM_CTX);
      expect(parse(res).data).toMatchObject({ decision: 'public', was: 'reported' });
      expect(ops.setImageVisibility).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'public', clearReport: true }));
      expect(closeUpSeen).not.toHaveBeenCalled();
      expect(BottleImage.updateOne).not.toHaveBeenCalled();
    });

    test('"private" takes it out of the gallery and answers the report', async () => {
      reportedPhoto();
      ops.setImageVisibility.mockResolvedValue(approved());
      await tool('review_image').handler({ image_id: oid('1'), decision: 'private' }, SOMM_CTX);
      expect(ops.setImageVisibility).toHaveBeenCalledWith(expect.objectContaining({ visibility: 'private', clearReport: true }));
    });

    test('"public_main" makes it the picture without replacing one unless asked', async () => {
      reportedPhoto();
      ops.setOfficialImage.mockResolvedValue(approved({ replacedImage: null }));
      await tool('review_image').handler({ image_id: oid('1'), decision: 'public_main' }, SOMM_CTX);
      expect(ops.setOfficialImage).toHaveBeenCalledWith(expect.objectContaining({ replaceMain: false, clearReport: true }));
    });
  });
});

describe('check_photo_label', () => {
  const check = (args) => tool('check_photo_label').handler({ image_id: oid('1'), ...args }, SOMM_CTX);

  test('hands the decision to the shared service and logs it', async () => {
    const box = { x: 0.1, y: 0.4, w: 0.8, h: 0.3 };
    checkPhotoLabel.mockResolvedValue({ ok: true, label: { box, url: '/api/uploads/labels/f.webp', source: 'manual' }, reportAnswered: true });
    const res = await check({ decision: 'fix', box });
    expect(checkPhotoLabel).toHaveBeenCalledWith({ req: SOMM_CTX.req, user: SOMM_CTX.user, via: 'mcp' }, oid('1'), { decision: 'fix', box });
    expect(parse(res).data).toEqual({ image_id: oid('1'), decision: 'fix', label: { box }, report_answered: true });
    expect(McpActionLog.create).toHaveBeenCalledWith(expect.objectContaining({ tool: 'check_photo_label', action: 'somm_label_check' }));
  });

  test('a box goes with "fix" and only with "fix"; null there means the whole photo', async () => {
    expect(parse(await check({ decision: 'fix' })).error.code).toBe('invalid_input');
    expect(parse(await check({ decision: 'keep', box: null })).error.code).toBe('invalid_input');
    expect(checkPhotoLabel).not.toHaveBeenCalled();
    checkPhotoLabel.mockResolvedValue({ ok: true, label: { box: null, url: null, source: 'manual' }, reportAnswered: false });
    expect(parse(await check({ decision: 'fix', box: null })).data.label).toEqual({ box: null });
  });

  test('a refusal keeps its code and words, and nothing is logged', async () => {
    checkPhotoLabel.mockResolvedValue({ ok: false, code: 'conflict', message: 'already checked' });
    expect(parse(await check({ decision: 'keep' })).error).toEqual({ code: 'conflict', message: 'already checked' });
    expect(McpActionLog.create).not.toHaveBeenCalled();
  });
});
