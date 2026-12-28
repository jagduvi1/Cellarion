// renderImage with the real sharp: the `frames` a curator sees drawn on a photo,
// and what a removed background looks like.
jest.mock('./imageProcessor', () => ({ safeUploadPath: jest.fn((p) => p) }));

const sharp = require('sharp');
const { renderImage } = require('./photoBytes');

const pixel = async (jpeg, x, y) => {
  const { data, info } = await sharp(Buffer.from(jpeg, 'base64')).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return { rgb: [...data.subarray(i, i + 3)], info };
};

test('a removed background is white, with or without frames', async () => {
  const png = await sharp({ create: { width: 40, height: 80, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const out = await renderImage(`data:image/png;base64,${png.toString('base64')}`);
  expect(Math.min(...(await pixel(out.data, 20, 40)).rgb)).toBeGreaterThan(250);
});

test('draws the frames where the boxes say, over white, at the size the photo ends up with', async () => {
  // A see-through 400 × 800 picture, shown at 200 × 400.
  const png = await sharp({ create: { width: 400, height: 800, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const ref = `data:image/png;base64,${png.toString('base64')}`;
  const out = await renderImage(ref, { maxEdge: 400, frames: [
    { box: { x: 0.1, y: 0.5, w: 0.8, h: 0.25 }, color: '#ff00c8' },
    { box: { x: 0, y: 0, w: 1, h: 0.25 }, color: '#0090ff', dashed: true },
  ] });
  expect(out.mimeType).toBe('image/jpeg');
  // The middle of the pink frame's top edge, and bare photo inside it.
  const edge = await pixel(out.data, 100, 201);
  expect(edge.info).toMatchObject({ width: 200, height: 400 });
  expect(edge.rgb[0]).toBeGreaterThan(200);
  expect(edge.rgb[1]).toBeLessThan(110);
  const inside = await pixel(out.data, 100, 250);
  expect(Math.min(...inside.rgb)).toBeGreaterThan(240);
});
