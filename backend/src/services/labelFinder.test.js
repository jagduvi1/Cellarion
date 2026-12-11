const { findLabel, findLabelInImage } = require('./labelFinder');

const W = 200;
const H = 600;
const GLASS = [30, 60, 30];
const PAPER = [235, 230, 220];
const INK = [20, 20, 20];

// A cut-out bottle on a transparent background: neck, shoulder, body. `label`
// paints a band of the body [from, to) in paper with lines of print.
function bottle({ label = null, faint = false, opaque = false, width = W, height = H, bodyFrom = 40, bodyTo = 160 } = {}) {
  const data = Buffer.alloc(width * height * 4);
  const put = (x, y, [r, g, b]) => {
    const i = (y * width + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (opaque) put(x, y, (x + y) % 7 ? PAPER : INK);
    }
  }
  if (opaque) return { data, width, height };
  const mid = (bodyFrom + bodyTo) / 2;
  for (let y = 20; y < 580; y++) {
    let half;
    if (y < 150) half = 15;                                           // neck
    else if (y < 200) half = 15 + ((y - 150) / 50) * ((bodyTo - bodyFrom) / 2 - 15); // shoulder
    else half = (bodyTo - bodyFrom) / 2;                              // body
    for (let x = Math.round(mid - half); x < Math.round(mid + half); x++) {
      let colour = GLASS;
      if (label && y >= label[0] && y < label[1]) {
        // faint: paper on one column in three, glass between — a label that
        // hardly stands out from the glass.
        if (faint) colour = x % 3 === 0 ? PAPER : GLASS;
        else colour = (y % 10 < 2 && x > mid - half + 15 && x < mid + half - 15) ? INK : PAPER;
      }
      put(x, y, colour);
    }
  }
  return { data, width, height };
}

describe('findLabel', () => {
  test('finds the label band of a whole bottle, across the bottle\'s width', () => {
    const r = findLabel(bottle({ label: [330, 470] }));
    expect(r.mode).toBe('bottle');
    expect(r.box).not.toBeNull();
    // The band, with a small margin around it — not the whole body.
    expect(r.box.y).toBeLessThanOrEqual(330 / H);
    expect(r.box.y).toBeGreaterThan(300 / H);
    expect(r.box.y + r.box.h).toBeGreaterThanOrEqual(470 / H);
    expect(r.box.y + r.box.h).toBeLessThan(500 / H);
    expect(r.box.x).toBeLessThanOrEqual(40 / W);
    expect(r.box.x + r.box.w).toBeGreaterThanOrEqual(160 / W);
    expect(r.confidence).toBeGreaterThanOrEqual(0.3);
  });

  test('a label that stands out a little but under the floor is no crop, not a crash', () => {
    const r = findLabel(bottle({ label: [330, 470], faint: true }));
    expect(r.box).toBeNull();
  });

  test('a bottle with nothing on it is shown whole', () => {
    const r = findLabel(bottle());
    expect(r.box).toBeNull();
  });

  test('a strip far too thin to be a label is no crop: a wrong crop is worse than the whole bottle', () => {
    const r = findLabel(bottle({ label: [400, 410] }));
    expect(r.box).toBeNull();
  });

  test('a photo with its background kept is shown whole', () => {
    const r = findLabel(bottle({ opaque: true }));
    expect(r).toMatchObject({ box: null, mode: 'photo' });
  });

  test('a close-up (the outline is not bottle-shaped) is cropped to its outline', () => {
    // A wide body and no tall neck: under 2.2 × as tall as wide.
    const width = 400;
    const data = Buffer.alloc(width * H * 4);
    for (let y = 100; y < 500; y++) {
      for (let x = 50; x < 350; x++) {
        const i = (y * width + x) * 4;
        data[i] = 200; data[i + 1] = 200; data[i + 2] = 200; data[i + 3] = 255;
      }
    }
    const r = findLabel({ data, width, height: H });
    expect(r.mode).toBe('closeup');
    expect(r.box).toEqual({ x: 0.125, y: 0.1667, w: 0.75, h: 0.6667 });
  });

  test('an empty picture has no outline', () => {
    const r = findLabel({ data: Buffer.alloc(W * H * 4), width: W, height: H });
    expect(r).toMatchObject({ box: null, mode: 'none' });
  });
});

describe('findLabelInImage', () => {
  test('decodes a file with sharp at analysis size and finds the same band', async () => {
    const sharp = require('sharp');
    const { data, width, height } = bottle({ label: [330, 470] });
    // Twice the size: the finder scales it back down to its analysis height.
    const png = await sharp(data, { raw: { width, height, channels: 4 } })
      .resize({ width: width * 2, height: height * 2, kernel: 'nearest' }).png().toBuffer();
    const r = await findLabelInImage(png, sharp);
    expect(r.mode).toBe('bottle');
    expect(r.box.y).toBeLessThanOrEqual(330 / H);
    expect(r.box.y + r.box.h).toBeGreaterThanOrEqual(470 / H);
  });
});
