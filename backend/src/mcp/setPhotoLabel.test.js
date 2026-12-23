// set_photo_label — the MCP twin of PUT /api/images/:id/label: one of box or
// auto, the caller's roles passed to services/labelCropOps, its errors mapped.
jest.mock('../services/labelCropOps', () => ({ setPhotoLabel: jest.fn() }));

const { setPhotoLabel } = require('../services/labelCropOps');
const { allTools } = require('./registry');
require('./tools/images');

const ME = 'a'.repeat(24);
const IMG = 'c'.repeat(24);
const CTX = { user: { id: ME, roles: ['user'] }, scopes: ['write'], req: { headers: {} } };
const tool = () => allTools().find((t) => t.name === 'set_photo_label');
const parse = (res) => JSON.parse(res.content[0].text);

beforeEach(() => jest.clearAllMocks());

test('is a write tool that never claims to destroy anything', () => {
  expect(tool().scope).toBe('write');
  expect(tool().annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
});

test('a box goes to the shared op with the caller\'s user and via mcp', async () => {
  setPhotoLabel.mockResolvedValue({ label: { box: { x: 0.1, y: 0.4, w: 0.8, h: 0.3 }, url: '/api/uploads/labels/n.webp', source: 'manual' } });
  const res = await tool().handler({ image_id: IMG, box: { x: 0.1, y: 0.4, w: 0.8, h: 0.3 } }, CTX);
  expect(setPhotoLabel).toHaveBeenCalledWith({ req: CTX.req, user: CTX.user, via: 'mcp' }, IMG, { box: { x: 0.1, y: 0.4, w: 0.8, h: 0.3 } });
  expect(parse(res).data).toEqual({ image_id: IMG, label: { box: { x: 0.1, y: 0.4, w: 0.8, h: 0.3 }, source: 'manual', has_crop: true }, for_everyone: false });
});

test('says when the change shows for everyone', async () => {
  setPhotoLabel.mockResolvedValue({ label: { box: null, url: null, source: 'manual' }, forEveryone: true });
  const answer = parse(await tool().handler({ image_id: IMG, box: null }, CTX));
  expect(answer.data.for_everyone).toBe(true);
  expect(answer.summary).toMatch(/for everyone/);
});

test('exactly one of box and auto', async () => {
  expect(parse(await tool().handler({ image_id: IMG }, CTX)).error.code).toBe('invalid_input');
  expect(parse(await tool().handler({ image_id: IMG, box: null, auto: true }, CTX)).error.code).toBe('invalid_input');
  expect(setPhotoLabel).not.toHaveBeenCalled();
  setPhotoLabel.mockResolvedValue({ label: { box: null, url: null, source: 'manual' } });
  await tool().handler({ image_id: IMG, box: null }, CTX);
  expect(setPhotoLabel).toHaveBeenLastCalledWith(expect.anything(), IMG, { box: null });
  await tool().handler({ image_id: IMG, auto: true }, CTX);
  expect(setPhotoLabel).toHaveBeenLastCalledWith(expect.anything(), IMG, { auto: true });
});

test('the op\'s refusals keep their meaning, with the op\'s own words', async () => {
  for (const [status, code] of [[404, 'not_found'], [429, 'budget_exhausted'], [409, 'conflict'], [400, 'invalid_input']]) {
    setPhotoLabel.mockResolvedValueOnce({ error: { status, body: { error: 'the words', code: 'c' } } });
    const answer = parse(await tool().handler({ image_id: IMG, box: null }, CTX));
    expect(answer.error.code).toBe(code);
    expect(JSON.stringify(answer)).toContain('the words');
  }
});
