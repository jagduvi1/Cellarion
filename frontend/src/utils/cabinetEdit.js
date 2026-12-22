/**
 * Editing the shelves of a cabinet that is in use: the model behind the edit
 * dialog's shelf list (components/racks/EditRackModal + CabinetShapeFields).
 *
 * The form holds the cabinet as the new-rack form does, { rows, cols,
 * typeConfig }, plus `origins`: for each shelf, top first, the index of the
 * shelf it was when the dialog opened, or null for a shelf added since. The
 * server keeps every bottle on its shelf, in its row and in its place in the
 * row, and refuses an edit that would leave a bottle without a place (backend
 * utils/rackGeometry.planCabinetEdit decides); `origins` is how it knows which
 * shelf is which after shelves were moved, added or taken out. cabinetEditUsage
 * reads the same rule here, so the dialog can say which bottles would lose
 * their place before the save is tried.
 */
import {
  cabinetBays, cabinetBayOpts, cabinetRowWidth, cabinetShelfRows,
  cabinetShelfCols, cabinetShelfAlternate, cabinetShelfTwoDeep, cabinetShelfSideways,
} from './rackLayouts';
import { createRackTypeConfig } from './rackTypeConfig';

// The server's bound for the shelves of a cabinet (a rack's rows, backend models/Rack.js).
export const CABINET_MAX_SHELVES = 20;

// The form as one object per shelf, and back: a shelf that moves takes every
// one of its settings, and the shelf it was, along.
function shelvesOf(form) {
  const { rows, cols, typeConfig } = form;
  const widths = cabinetShelfCols(rows, cols, typeConfig);
  const patterns = cabinetShelfAlternate(rows, typeConfig);
  const depths = cabinetShelfTwoDeep(rows, typeConfig);
  const lies = cabinetShelfSideways(rows, typeConfig);
  return cabinetShelfRows(rows, typeConfig).map((shelfRows, i) => ({
    rows: shelfRows, cols: widths[i], alternate: patterns[i], twoDeep: depths[i], sideways: lies[i],
    origin: Number.isInteger(form.origins?.[i]) ? form.origins[i] : null,
  }));
}

// A list is kept only where the shelves differ: shelves that all agree are
// the cabinet's own setting, so its boxes and its width go on setting them
// all (the form the new-rack fields keep, utils/rackTypeConfig).
function withShelves(form, shelves) {
  const cols = Math.max(1, parseInt(form.cols, 10) || 1);
  const widths = shelves.map((s) => s.cols);
  const patterns = shelves.map((s) => s.alternate);
  const depths = shelves.map((s) => s.twoDeep);
  const lies = shelves.map((s) => s.sideways);
  const agree = (list) => list.every((v) => v === list[0]);
  return {
    ...form,
    rows: shelves.length,
    typeConfig: {
      ...form.typeConfig,
      shelfRows: shelves.map((s) => s.rows),
      shelfCols: widths.some((w) => w !== cols) ? widths : undefined,
      ...(agree(patterns) ? { alternate: patterns[0], shelfAlternate: undefined } : { shelfAlternate: patterns }),
      ...(agree(depths) ? { twoDeep: depths[0], shelfTwoDeep: undefined } : { shelfTwoDeep: depths }),
      shelfSideways: lies.some(Boolean) ? lies : undefined,
    },
    origins: shelves.map((s) => s.origin),
  };
}

/**
 * The form's state for a stored cabinet: its shape, every shelf continuing
 * itself. The lists are read into the form's own (a stored list in which every
 * shelf agrees shows as the cabinet's setting).
 */
export function cabinetFormFromRack(rack) {
  const rows = cabinetShelfRows(rack.rows, rack.typeConfig).length;
  const form = {
    rows,
    cols: rack.cols,
    typeConfig: { ...(rack.typeConfig || {}) },
    origins: Array.from({ length: rows }, (_, i) => i),
  };
  return withShelves(form, shelvesOf(form));
}

/** The form with shelf `index` moved one step up (`by` −1) or down (+1). */
export function moveShelf(form, index, by) {
  const shelves = shelvesOf(form);
  const to = index + by;
  if (index < 0 || index >= shelves.length || to < 0 || to >= shelves.length) return form;
  [shelves[index], shelves[to]] = [shelves[to], shelves[index]];
  return withShelves(form, shelves);
}

/** The form without shelf `index`. A cabinet keeps at least one shelf. */
export function removeShelf(form, index) {
  const shelves = shelvesOf(form);
  if (shelves.length <= 1 || index < 0 || index >= shelves.length) return form;
  shelves.splice(index, 1);
  return withShelves(form, shelves);
}

/**
 * The form with a new shelf at the bottom: one row, as wide as the cabinet,
 * following the cabinet's own settings for two deep and alternating rows.
 */
export function addShelf(form) {
  const shelves = shelvesOf(form);
  if (shelves.length >= CABINET_MAX_SHELVES) return form;
  shelves.push({
    rows: 1,
    cols: Math.max(1, parseInt(form.cols, 10) || 1),
    alternate: form.typeConfig?.alternate === true,
    twoDeep: form.typeConfig?.twoDeep !== false,
    sideways: '',
    origin: null,
  });
  return withShelves(form, shelves);
}

/**
 * `shelfOrigins` for the rack update: for each shelf of the form, the number
 * of the shelf it was (1 = the top shelf) or null for a new one. undefined
 * when every shelf is still where it was, which is what the server assumes
 * without the list.
 */
export function shelfOriginsOf(form, shelvesBefore) {
  const origins = shelvesOf(form).map((s) => s.origin);
  const unchanged = origins.length === shelvesBefore && origins.every((o, i) => o === i);
  return unchanged ? undefined : origins.map((o) => (o === null ? null : o + 1));
}

const sortedKeys = (v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys(v[k])]))
  : v);
// The shape a form would store, in one spelling whatever order its keys are in.
const storedShape = (form) => JSON.stringify(sortedKeys({
  rows: form.rows,
  cols: form.cols,
  typeConfig: createRackTypeConfig({ type: 'cabinet', rows: form.rows, cols: form.cols, typeConfig: form.typeConfig }),
}));

/**
 * Whether the form states another shape than the rack has: a shelf moved,
 * added or taken out, or any setting changed. The dialog sends the shape only
 * then. A save that changes nothing about the shelves (a rename) must not
 * send one: the page may hold an old copy of the rack, and a shape re-sent
 * from it would undo what was changed elsewhere since.
 */
export function cabinetShapeChanged(rack, form) {
  const opened = cabinetFormFromRack(rack);
  return shelfOriginsOf(form, opened.rows) !== undefined || storedShape(form) !== storedShape(opened);
}

// Every bottle row of a cabinet in position order, as { shelfIndex, row,
// start, width }: `start` is the position just before the row's first slot.
// Mirrors backend rackGeometry.cabinetRows.
function cabinetRows(rows, cols, typeConfig) {
  const out = [];
  let start = 0;
  cabinetBays(rows, cols, typeConfig).forEach((bay, shelfIndex) => {
    const opts = cabinetBayOpts(bay);
    for (let row = 1; row <= bay.rows; row++) {
      const width = cabinetRowWidth(row, bay.cols, opts);
      out.push({ shelfIndex, row, start, width });
      start += width;
    }
  });
  return out;
}

/**
 * What the form would do to the bottles in `rack`, for each shelf of the form:
 * { held, lost }. `held` is the number of bottles on the shelf it continues;
 * `lost` lists the slots (as numbered now) of those that would have no place:
 * their row is gone, or their row has become too short. A new shelf holds
 * nothing. Mirrors backend rackGeometry.planCabinetEdit; the server's answer
 * is the one that counts.
 */
export function cabinetEditUsage(rack, form) {
  const shelves = shelvesOf(form);
  const usage = shelves.map(() => ({ held: 0, lost: [] }));
  const slots = Array.isArray(rack?.slots) ? rack.slots : [];
  if (slots.length === 0) return usage;
  const before = cabinetRows(rack.rows, rack.cols, rack.typeConfig);
  const after = cabinetBays(form.rows, form.cols, form.typeConfig);
  const shelfNow = new Map();
  shelves.forEach((s, i) => { if (s.origin !== null) shelfNow.set(s.origin, i); });
  for (const { position } of slots) {
    const old = before.find((r) => position > r.start && position <= r.start + r.width);
    const i = old ? shelfNow.get(old.shelfIndex) : undefined;
    if (i === undefined) continue;
    usage[i].held += 1;
    const bay = after[i];
    const fits = old.row <= bay.rows && position - old.start <= cabinetRowWidth(old.row, bay.cols, cabinetBayOpts(bay));
    if (!fits) usage[i].lost.push(position);
  }
  for (const u of usage) u.lost.sort((a, b) => a - b);
  return usage;
}
