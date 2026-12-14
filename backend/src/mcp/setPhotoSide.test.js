// set_photo_side — the MCP twin of PUT /api/images/:id/side: the caller's user
// passed to services/photoSideOps, its refusals mapped with the op's words.
jest.mock('../services/photoSideOps', () => ({ setPhotoSide: jest.fn() }));

const { setPhotoSide } = require('../services/photoSideOps');
const { allTools } = require('./registry');
require('./tools/images');

const ME = 'a'.repeat(24);
const IMG = 'c'.repeat(24);
const CTX = { user: { id: ME, roles: ['user'] }, scopes: ['write'], req: { headers: {} } };
const tool = () => allTools().find((t) => t.name === 'set_photo_side');
const parse = (res) => JSON.parse(res.content[0].text);

beforeEach(() => jest.clearAllMocks());

test('is a write tool that never claims to destroy anything', () => {
  expect(tool().scope).toBe('write');
  expect(tool().annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
});

test('the side goes to the shared op with the caller\'s user and via mcp', async () => {
  setPhotoSide.mockResolvedValue({ side: 'back', changed: true });
  const res = await tool().handler({ image_id: IMG, side: 'back' }, CTX);
  expect(setPhotoSide).toHaveBeenCalledWith({ req: CTX.req, user: CTX.user, via: 'mcp' }, IMG, 'back');
  expect(parse(res).data).toEqual({ image_id: IMG, side: 'back', changed: true });
});

test('the op\'s refusals keep their meaning, with the op\'s own words', async () => {
  for (const [status, code] of [[404, 'not_found'], [403, 'invalid_input'], [400, 'invalid_input']]) {
    setPhotoSide.mockResolvedValueOnce({ error: { status, body: { error: 'the words', code: 'c' } } });
    const answer = parse(await tool().handler({ image_id: IMG, side: 'front' }, CTX));
    expect(answer.error.code).toBe(code);
    expect(JSON.stringify(answer)).toContain('the words');
  }
});
