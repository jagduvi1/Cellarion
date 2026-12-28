// Where the front label is on a background-removed bottle photo.
//
// A heuristic on the photo's own pixels, no model and no outside service: the
// cut-out's alpha mask gives the bottle's outline, the bare glass gives its
// colour, and the label is the band of rows that differs most from that glass.
// services/labelCrop renders the crop and keeps the box on the photo's row
// (BottleImage.label); a member corrects it on the bottle page when it is
// wrong, so a miss costs one adjustment, never a wrong picture for good.
//
// Method, on the photo scaled to ANALYSIS_H rows:
//   1. Per row, the opaque run through the bottle's centre column gives the
//      bottle's width there.
//   2. An outline at least 2.2× as tall as the body is wide is a whole bottle:
//      the body is where the width is near its maximum, the shoulder is the bare
//      glass just above it. A shorter outline is a close-up, already mostly
//      label: the outline itself is the crop.
//   3. Two guesses at the glass colour: the shoulder, and the darkest quarter
//      of the body's rows (for a bottle with a white collar on its shoulder).
//      The guess that makes the label stand out more wins.
//   4. Each body row scores "label-ness" on its central 60 %: the share of
//      pixels far from the glass colour, plus print (brightness changes from
//      one row to the next, which reflections running down the glass do not
//      make). The strongest run of high-scoring rows, small gaps merged, is the
//      label; the crop is the bottle's width over those rows plus a margin.
//   5. Confidence = how much that band stands out from the rest of the body. A
//      band thinner than a label can be (a strip of print, a reflection) or a
//      weak one is no crop: a wrong crop is worse than the whole bottle.
// A photo with no transparency (its background kept) is left whole: it is
// usually already a picture of the label.

const { acceptedImageFormat, acceptedFileFormat } = require('../utils/imageFormat');

const ANALYSIS_H = 600;
const MIN_CONFIDENCE = 0.30;
// Bumped whenever the method changes, so the automatic crops it made can be
// redone (services/labelCrop) while a member's own crop is never touched.
const LABEL_FINDER_VERSION = '1';

const round4 = (n) => Math.round(n * 10000) / 10000;

/** The value at fraction q of a numeric array, interpolated like numpy.percentile. */
function percentile(values, q) {
  const a = Float64Array.from(values).sort();
  if (!a.length) return 0;
  const pos = q * (a.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(a.length - 1, lo + 1);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

const median = (values) => percentile(values, 0.5);

/** A moving average of k rows, centred, zero beyond the ends (numpy convolve 'same'). */
function smooth(v, k) {
  k = Math.max(1, Math.trunc(k));
  if (k === 1) return Float64Array.from(v);
  const n = v.length;
  const out = new Float64Array(n);
  const before = Math.trunc(k / 2);
  const after = Math.trunc((k - 1) / 2);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = Math.max(0, i - before); j <= Math.min(n - 1, i + after); j++) s += v[j];
    out[i] = s / k;
  }
  return out;
}

/**
 * Find the front label on decoded RGBA pixels ({ data, width, height }, the
 * photo already scaled to about ANALYSIS_H rows). Returns { box, confidence,
 * mode, reason }: box is { x, y, w, h } as fractions of the picture, or null
 * for "show the whole bottle"; `candidate` carries a band that was found but
 * not trusted. Pure: no I/O.
 */
function findLabel({ data, width: w, height: h }) {
  const n = w * h;
  const mask = new Uint8Array(n);
  let opaqueCount = 0;
  for (let i = 0; i < n; i++) {
    if (data[i * 4 + 3] > 128) { mask[i] = 1; opaqueCount++; }
  }
  if (opaqueCount / n > 0.97) {
    return { box: null, confidence: 0.5, mode: 'photo', reason: 'background kept: the photo itself is shown' };
  }

  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lum[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }

  // The centre column: the outline's horizontal centre of mass.
  let colWeighted = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (mask[y * w + x]) colWeighted += x;
  }
  const cx = Math.round(colWeighted / Math.max(opaqueCount, 1));

  // Per row: the opaque run through cx, or through the opaque pixel nearest it.
  const left = new Int32Array(h).fill(-1);
  const right = new Int32Array(h).fill(-1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let c = -1;
    if (mask[row + cx]) c = cx;
    else {
      let best = Infinity;
      for (let x = 0; x < w; x++) {
        if (mask[row + x] && Math.abs(x - cx) < best) { best = Math.abs(x - cx); c = x; }
      }
    }
    if (c < 0) continue;
    let l = c;
    while (l - 1 >= 0 && mask[row + l - 1]) l--;
    let r = c;
    while (r + 1 < w && mask[row + r + 1]) r++;
    left[y] = l;
    right[y] = r;
  }
  const width = new Int32Array(h);
  const rows = [];
  for (let y = 0; y < h; y++) {
    if (left[y] >= 0) { width[y] = right[y] - left[y] + 1; rows.push(y); }
  }
  if (rows.length < 20) return { box: null, confidence: 0, mode: 'none', reason: 'no outline' };

  const top = rows[0];
  const bottom = rows[rows.length - 1];
  const bodyW = percentile(rows.map((y) => width[y]), 0.95);
  const bottleH = bottom - top + 1;
  const aspect = bottleH / Math.max(bodyW, 1);

  if (aspect < 2.2) {
    // A close-up: searching it for a band cuts real labels in half, so the
    // outline itself is the label view.
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!mask[y * w + x]) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
    return {
      box: { x: round4(x0 / w), y: round4(y0 / h), w: round4((x1 + 1 - x0) / w), h: round4((y1 + 1 - y0) / h) },
      confidence: 0.6,
      mode: 'closeup',
      reason: `close-up (outline ${aspect.toFixed(1)} x as tall as wide): the outline is the label view`,
    };
  }

  // The central 60 % of a row, as [a0, a1) — or null when too narrow.
  const central = (y) => {
    const l = left[y];
    if (l < 0) return null;
    const m = (right[y] - l) * 0.2;
    const a0 = Math.trunc(l + m);
    const a1 = Math.trunc(right[y] - m) + 1;
    return a1 - a0 < 3 ? null : [a0, a1];
  };

  // The body: from the first row that reaches body width and mostly stays
  // there (a stray wide row higher up is a blob, not the body) to the bottom.
  const full = new Uint8Array(h);
  for (let y = 0; y < h; y++) full[y] = width[y] >= 0.85 * bodyW ? 1 : 0;
  const span = Math.max(3, Math.trunc(0.03 * bottleH));
  let bodyTop = -1;
  for (let y = 0; y < h; y++) {
    if (!full[y]) continue;
    if (bodyTop < 0) bodyTop = y;
    let on = 0;
    const end = Math.min(h, y + span);
    for (let k = y; k < end; k++) on += full[k];
    if (on / (end - y) > 0.8) { bodyTop = y; break; }
  }
  const bodyBot = bottom - Math.trunc(0.04 * bottleH);
  if (bodyTop < 0 || bodyBot < bodyTop) return { box: null, confidence: 0, mode: 'bottle', reason: 'no body' };
  const search = [];
  for (let y = bodyTop; y <= bodyBot; y++) search.push(y);
  const shoulderRows = [];
  for (let y = Math.max(top, bodyTop - Math.trunc(0.08 * bottleH)); y < bodyTop; y++) shoulderRows.push(y);

  // The opaque central pixels of some rows, as three channel arrays.
  const pixelsOf = (ys) => {
    const ch = [[], [], []];
    for (const y of ys) {
      const c = central(y);
      if (!c) continue;
      for (let x = c[0]; x < c[1]; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        ch[0].push(data[i * 4]); ch[1].push(data[i * 4 + 1]); ch[2].push(data[i * 4 + 2]);
      }
    }
    return ch;
  };

  const rowMean = search.map((y) => {
    if (left[y] < 0) return 1e9;
    let s = 0;
    for (let x = left[y]; x <= right[y]; x++) s += lum[y * w + x];
    return s / (right[y] - left[y] + 1);
  });
  const darkRows = search
    .map((y, i) => [y, rowMean[i]])
    .sort((a, b) => a[1] - b[1])
    .slice(0, Math.max(5, Math.trunc(search.length / 4)))
    .map(([y]) => y);

  const refs = [];
  for (const [name, ys] of [['shoulder', shoulderRows], ['darkest rows', darkRows]]) {
    const ch = pixelsOf(ys);
    if (ch[0].length >= 30) refs.push([name, ch.map(median)]);
  }
  if (!refs.length) return { box: null, confidence: 0, mode: 'bottle', reason: 'no glass to measure' };

  const gap = Math.max(2, Math.trunc(0.04 * bottleH));

  const score = (glass) => {
    const raw = new Float64Array(h);
    for (const y of search) {
      const c = central(y);
      if (!c) continue;
      let count = 0, far = 0, edge = 0;
      for (let x = c[0]; x < c[1]; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        count++;
        const dr = data[i * 4] - glass[0], dg = data[i * 4 + 1] - glass[1], db = data[i * 4 + 2] - glass[2];
        if (Math.sqrt(dr * dr + dg * dg + db * db) > 60) far++;
        if (y > 0) edge += Math.abs(lum[i] - lum[i - w]);
      }
      if (!count) continue;
      const d = far / count;
      const e = edge / count;
      raw[y] = 0.7 * d + 0.3 * Math.min(1, Math.max(0, e / 20));
    }
    const s = smooth(raw, 0.02 * bottleH);
    const sb = search.map((y) => s[y]);
    const smax = Math.max(...sb);
    if (smax < 0.2) return null;
    const threshold = Math.max(0.30, 0.5 * smax);
    const bands = [];
    for (let i = 0; i < sb.length;) {
      if (sb[i] <= threshold) { i++; continue; }
      let j = i;
      while (j + 1 < sb.length && sb[j + 1] > threshold) j++;
      if (bands.length && i - bands[bands.length - 1][1] <= gap) bands[bands.length - 1][1] = j;
      else bands.push([i, j]);
      i = j + 1;
    }
    // The strongest row can stand out (smax ≥ 0.2) and still stay under the
    // 0.30 floor: then no band crosses it, and this guess finds nothing.
    if (!bands.length) return null;
    let best = null, bestSum = -Infinity;
    for (const b of bands) {
      let sum = 0;
      for (let k = b[0]; k <= b[1]; k++) sum += sb[k];
      if (sum > bestSum) { bestSum = sum; best = b; }
    }
    const b0 = search[best[0]], b1 = search[best[1]];
    let inside = 0;
    for (let y = b0; y <= b1; y++) inside += s[y];
    let outside = 0, outsideCount = 0;
    for (const y of search) if (y < b0 || y > b1) { outside += s[y]; outsideCount++; }
    return { b0, b1, contrast: inside / (b1 - b0 + 1) - (outsideCount ? outside / outsideCount : 0) };
  };

  let chosen = null, chosenRef = null;
  for (const [name, glass] of refs) {
    const t = score(glass);
    if (t && (!chosen || t.contrast > chosen.contrast)) { chosen = t; chosenRef = name; }
  }
  if (!chosen) return { box: null, confidence: 0, mode: 'bottle', reason: 'nothing stands out from the glass' };

  const { b0, b1, contrast } = chosen;
  const frac = (b1 - b0 + 1) / search.length;
  let confidence = Math.min(1, Math.max(0, contrast / 0.5));
  let reason = `glass from ${chosenRef}; band ${Math.round(frac * 100)}% of the body, contrast ${contrast.toFixed(2)}`;
  if (frac < 0.08) {
    // A front label is never this thin: such a band is a strip of print or a
    // reflection.
    confidence = 0;
    reason += ', band too thin for a label';
  }
  if (frac > 0.9) {
    confidence *= 0.6;
    reason += ', whole body looks like label';
  }

  // The crop: the bottle's width over the band, with margins.
  const my = Math.trunc(0.02 * bottleH);
  const y0 = Math.max(top, b0 - my);
  const y1 = Math.min(bottom, b1 + my);
  let lMin = Infinity, rMax = -Infinity;
  for (let y = y0; y <= y1; y++) {
    if (left[y] < 0) continue;
    if (left[y] < lMin) lMin = left[y];
    if (right[y] > rMax) rMax = right[y];
  }
  const mx = Math.trunc(0.03 * bodyW);
  const x0 = Math.max(0, lMin - mx);
  const x1 = Math.min(w - 1, rMax + mx);
  const box = { x: round4(x0 / w), y: round4(y0 / h), w: round4((x1 + 1 - x0) / w), h: round4((y1 + 1 - y0) / h) };
  confidence = round4(confidence);
  if (confidence < MIN_CONFIDENCE) {
    return { box: null, candidate: box, confidence, mode: 'bottle', reason: `${reason} -> below threshold` };
  }
  return { box, confidence, mode: 'bottle', reason };
}

/**
 * Decode an image file (or buffer) with sharp at analysis size and find its
 * label. Returns findLabel's answer. Used by services/labelCrop for a new
 * photo, the backfill and "detect again". Throws for what is not a JPEG, PNG
 * or WebP by its first bytes, before sharp is given it.
 */
async function findLabelInImage(input, sharpImpl = require('sharp')) {
  const format = Buffer.isBuffer(input) ? acceptedImageFormat(input) : await acceptedFileFormat(input);
  if (!format) throw new Error('not a JPEG, PNG or WebP image');
  const { data, info } = await sharpImpl(input, { limitInputPixels: 8000 * 8000 })
    .rotate()
    .resize({ height: ANALYSIS_H, withoutEnlargement: true, kernel: 'linear' })
    .toColourspace('srgb')
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw new Error(`expected 4 channels, got ${info.channels}`);
  return findLabel({ data, width: info.width, height: info.height });
}

module.exports = { findLabel, findLabelInImage, LABEL_FINDER_VERSION, MIN_CONFIDENCE, ANALYSIS_H };
