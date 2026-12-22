/**
 * Starting shapes for the `cabinet` rack type (wine fridges / climate
 * cabinets), grouped by maker and range.
 *
 * They are STARTING SHAPES, never the truth. Makers ship a cabinet with
 * sliding shelves and tell owners to pull shelves out and stack bottles to
 * reach the advertised capacity, so two owners of the same model end up with
 * different layouts — an imported Oeno file showed a "148" running 6 shelves
 * with up to 10 stacked rows. The create form says so and the user edits the
 * rows afterwards.
 *
 * WHAT IS PUBLISHED AND WHAT IS INFERRED: each model's bottle capacity (in
 * 0.75 l Bordeaux bottles) and, where the maker states it, its shelf count
 * come from the maker's own specifications. The width (`cols`) and the split
 * of rows across shelves are INFERRED so that cols × Σ shelfRows lands on the
 * advertised capacity, or within a bottle or two of it where no uniform grid
 * can hit it exactly (a real cabinet's bays are not uniform). `capacity` on
 * each entry is the maker's figure, shown next to the computed total so the
 * user can see the difference before they adjust.
 *
 * Shape: { key, group, shelves, cols, shelfRows, twoDeep, alternate, headToTail,
 * shelfCols, shelfAlternate, shelfSideways, shelfTwoDeep, capacity, feature } — see the cabinet contract in
 * rackLayouts.cabinetLayout for what each field means. `alternate` marks the
 * honeycomb shelf whose rows alternate cols / cols−1 (6 in front of 5, then 5
 * in front of 6); it changes capacity, so a preset carrying it is one whose
 * maker stacks that way. `shelfCols` / `shelfAlternate` give a shelf its own
 * width and pattern where the maker's layout is not uniform, and
 * `shelfTwoDeep` says which shelves lie two deep where they differ. `shelfSideways`
 * says how a shelf's bottles lie (drawing only, except a bottle across the
 * front of a stacked one-deep shelf: rackLayouts.cabinetRowWidth); `feature` names the early
 * access flag a preset needs to be listed (the create form hides it
 * without). Whatever the preset says, the owner then edits every shelf —
 * rows, width, pattern — exactly as for a custom shape.
 */

import { getTotalSlots } from './rackLayouts';

export const CABINET_PRESET_GROUPS = [
  'liebherrGrandCru', 'liebherrVinidor', 'liebherrVinothek', 'eurocave', 'vintec',
  'mquvee', 'dometic', 'temptech', 'boschSiemens', 'caso', 'kingsbottle', 'lecavist', 'generic',
];

export const CABINET_PRESETS = [
  // ── Vintec ───────────────────────────────────────────────────────────────
  { key: 'vintec50',  group: 'vintec', shelves: 5, cols: 5, shelfRows: [2, 2, 2, 2, 2], twoDeep: true, capacity: 50 },
  // V110SGE: 108 bottles on 11 sliding shelves — seven two deep, four single.
  { key: 'vintec110', group: 'vintec', shelves: 11, cols: 6, shelfRows: [2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1], twoDeep: true, capacity: 108 },
  { key: 'vintec148', group: 'vintec', shelves: 5, cols: 7, shelfRows: [5, 4, 4, 4, 4], twoDeep: true, capacity: 148 },

  // ── Liebherr GrandCru (single temperature, long-term storage) ────────────
  // Small built-ins hold one row per wooden shelf.
  { key: 'liebherrWkes653',  group: 'liebherrGrandCru', shelves: 3, cols: 4, shelfRows: [1, 1, 1],          twoDeep: false, capacity: 12 },
  { key: 'liebherrWkes553',  group: 'liebherrGrandCru', shelves: 3, cols: 6, shelfRows: [1, 1, 1],          twoDeep: false, capacity: 18 },
  { key: 'liebherrWkes4552', group: 'liebherrGrandCru', shelves: 6, cols: 8, shelfRows: [5, 5, 4, 4, 4, 3], twoDeep: true,  capacity: 201 },
  { key: 'liebherrWkt6451',  group: 'liebherrGrandCru', shelves: 6, cols: 8, shelfRows: [7, 7, 7, 6, 6, 6], twoDeep: true,  capacity: 312 },
  // The current 59.7 cm GrandCru range stacks its beech shelves as the 5001
  // below does — 6 in front of 5, then 5 in front of 6 — so these start as
  // alternating bays 6 across; only the 5001's split is the maker's own
  // diagram, the others are split to land on the maker's figure.
  { key: 'liebherrWpbl4201', group: 'liebherrGrandCru', shelves: 4, cols: 6, shelfRows: [7, 7, 6, 6],       twoDeep: true, alternate: true, capacity: 141 },
  { key: 'liebherrWpbl4601', group: 'liebherrGrandCru', shelves: 5, cols: 6, shelfRows: [5, 8, 8, 5, 4],    twoDeep: true, alternate: true, capacity: 166 },
  { key: 'liebherrWpbli5231', group: 'liebherrGrandCru', shelves: 6, cols: 6, shelfRows: [4, 7, 7, 8, 8, 8], twoDeep: true, alternate: true, capacity: 229 },
  // 74.7 cm wide: 8 across.
  { key: 'liebherrWsbli7731', group: 'liebherrGrandCru', shelves: 6, cols: 8, shelfRows: [8, 8, 8, 8, 6, 5], twoDeep: true, alternate: true, capacity: 324 },
  // WPbl 5001 (glass door) / WSbl 5001 (solid door): 196 bottles in five
  // compartments, front and back sections each — the maker's loading diagram
  // as mapped against the manual. The three middle shelves stack as a
  // honeycomb four levels
  // high, 6 in front of 5 then 5 in front of 6 (44 each); the top and bottom
  // shelves are four levels of 4 in front of 4, staggered (32 each):
  // 2 × 32 + 3 × 44 = 196 exactly.
  {
    key: 'liebherrWpbl5001', group: 'liebherrGrandCru', shelves: 5, cols: 6, twoDeep: true, alternate: true,
    shelfRows: [8, 8, 8, 8, 8], shelfCols: [4, 6, 6, 6, 4], shelfAlternate: [false, true, true, true, false], capacity: 196,
  },

  // ── Liebherr Vinidor (two or three zones, many single-row shelves) ───────
  { key: 'liebherrWtes1672', group: 'liebherrVinidor', shelves: 6,  cols: 6, shelfRows: [1, 1, 1, 1, 1, 1],                            twoDeep: false, capacity: 34 },
  { key: 'liebherrWtes4677', group: 'liebherrVinidor', shelves: 13, cols: 8, shelfRows: [2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1],       twoDeep: true,  capacity: 143 },
  { key: 'liebherrWtes5872', group: 'liebherrVinidor', shelves: 13, cols: 8, shelfRows: [2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1],       twoDeep: true,  capacity: 178 },
  { key: 'liebherrWtes5972', group: 'liebherrVinidor', shelves: 13, cols: 8, shelfRows: [2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2],       twoDeep: true,  capacity: 211 },
  // WPbsi 5252: 155 bottles in two zones on 8 shelves, 59.7 cm wide.
  { key: 'liebherrWpbsi5252', group: 'liebherrVinidor', shelves: 8, cols: 6, shelfRows: [4, 4, 3, 3, 3, 3, 3, 3], twoDeep: true, capacity: 155 },

  // ── Liebherr Vinothek (single temperature, stacked bays) ─────────────────
  { key: 'liebherrWkb4212', group: 'liebherrVinothek', shelves: 5, cols: 6, shelfRows: [7, 7, 7, 6, 6], twoDeep: true, capacity: 200 },

  // ── EuroCave (Pure and Première share sizes: S 74, M 141, L 178) ─────────
  // EuroCave sells shelves à la carte, so the shelf count is a typical fit,
  // not a maker's figure; the width (6 across, two deep) is inferred.
  { key: 'eurocaveS', group: 'eurocave', shelves: 5, cols: 6, shelfRows: [2, 2, 2, 3, 3],          twoDeep: true, capacity: 74 },
  { key: 'eurocaveM', group: 'eurocave', shelves: 6, cols: 6, shelfRows: [4, 4, 4, 4, 4, 4],       twoDeep: true, capacity: 141 },
  { key: 'eurocaveL', group: 'eurocave', shelves: 7, cols: 6, shelfRows: [5, 5, 4, 4, 4, 4, 4],    twoDeep: true, capacity: 178 },

  // ── mQuvée ───────────────────────────────────────────────────────────────
  // WineCave 700 60D: 45 bottles, four slide-out shelves, two zones.
  { key: 'mquveeWinecave70060d', group: 'mquvee', shelves: 4, cols: 5, shelfRows: [2, 2, 2, 3], twoDeep: true, capacity: 45 },

  // ── Dometic ──────────────────────────────────────────────────────────────
  // C46B / D46B: 46 bottles on six sliding shelves, two zones.
  { key: 'dometicC46', group: 'dometic', shelves: 6, cols: 5, shelfRows: [2, 2, 2, 1, 1, 1], twoDeep: true, capacity: 46 },

  // ── Temptech ─────────────────────────────────────────────────────────────
  // Collector COL150SD: up to 138 bottles on three movable shelves (four bays).
  { key: 'temptechCol150', group: 'temptech', shelves: 4, cols: 6, shelfRows: [6, 6, 6, 5], twoDeep: true, capacity: 138 },

  // ── Bosch / Siemens (built-under, oak shelves, neck to neck) ─────────────
  // KUW21AHG0 / KU21WAHG0: 44 bottles, two zones — four shelves of 6 in
  // front of 5 land on the figure exactly.
  { key: 'boschKuw21', group: 'boschSiemens', shelves: 4, cols: 6, shelfRows: [2, 2, 2, 2], twoDeep: true, alternate: true, capacity: 44 },

  // ── CASO ─────────────────────────────────────────────────────────────────
  // WineComfort 66 / 660: 66 bottles on seven pull-out shelves, two zones.
  { key: 'casoWinecomfort66', group: 'caso', shelves: 7, cols: 5, shelfRows: [2, 2, 2, 2, 2, 2, 1], twoDeep: true, capacity: 66 },

  // ── Kingsbottle ──────────────────────────────────────────────────────────
  // Atelier Duo (KB245DX), slim dual zone: 86 bottles, the maker's loading
  // diagram — top shelf 8 (one level on top), six Burgundy shelves of 5 (4
  // front to back + 1 lying across the front), the upper floor 5, six
  // Bordeaux shelves of 6 (5 + 1 across), and a bottom bin of 7 lying across
  // (piled 4 / 3). The top shelf is the diagram's own: 4 front to back + 1
  // across, with 3 in the grooves on top — 5 wide, alternating, the level
  // above counted from the 4 behind the bottle across (rackLayouts
  // .cabinetRowWidth).
  {
    key: 'kingsbottleAtelierDuo', group: 'kingsbottle', shelves: 15, cols: 6, twoDeep: false,
    shelfRows: [2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2],
    shelfCols: [5, 5, 5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 4],
    shelfAlternate: [true, false, false, false, false, false, false, false, false, false, false, false, false, false, true],
    shelfSideways: ['front', 'front', 'front', 'front', 'front', 'front', 'front', '', 'front', 'front', 'front', 'front', 'front', 'front', 'all'],
    capacity: 86,
  },

  // ── LeCavist ─────────────────────────────────────────────────────────────
  // Every shape below is the maker's own loading diagram (spec sheet or
  // manual), and each lands exactly on the maker's figure. Models whose
  // diagram is missing, or whose sheet contradicts its own total, are left
  // out rather than guessed.
  // The 54.5 cm Maison cabinets lay a level as 7 bottles head to tail (4 one
  // way, 3 the other, necks crossing) and stack levels straight on each
  // shelf; the floor bay holds 14 as 5 / 4 / 5. Shapes are the "standard"
  // loading the maker quotes as delivered.
  // Maison 168 (LEK168PV / LEK168PVX): 5 / 3 / 3 / 5 / 5 levels + the floor
  // bay = 161; with fewer shelves the maker quotes 168.
  {
    key: 'lecavistMaison168', group: 'lecavist', shelves: 6, cols: 7, twoDeep: false, headToTail: true,
    shelfRows: [5, 3, 3, 5, 5, 3], shelfCols: [7, 7, 7, 7, 7, 5], shelfAlternate: [false, false, false, false, false, true], capacity: 161,
  },
  // Maison 140, three zones (LEK1403ZPV / ZPVX): 4 / 3 | 7 | 1 / 3 levels + the floor bay.
  {
    key: 'lecavistMaison140', group: 'lecavist', shelves: 6, cols: 7, twoDeep: false, headToTail: true,
    shelfRows: [4, 3, 7, 1, 3, 3], shelfCols: [7, 7, 7, 7, 7, 5], shelfAlternate: [false, false, false, false, false, true], capacity: 140,
  },
  // Maison 105, two zones (LEK1052ZPV): 5 / 3 | 1 / 3 levels + the floor bay = 98; up to 105.
  {
    key: 'lecavistMaison105', group: 'lecavist', shelves: 5, cols: 7, twoDeep: false, headToTail: true,
    shelfRows: [5, 3, 1, 3, 3], shelfCols: [7, 7, 7, 7, 5], shelfAlternate: [false, false, false, false, true], capacity: 98,
  },
  // Précision (59.5 cm, under-bench): one level of 8 head to tail per shelf,
  // a floor of two levels of 6.
  {
    key: 'lecavistPrecision44', group: 'lecavist', shelves: 5, cols: 8, twoDeep: false, headToTail: true,
    shelfRows: [1, 1, 1, 1, 2], shelfCols: [8, 8, 8, 8, 6], capacity: 44,
  },
  {
    key: 'lecavistPrecision52', group: 'lecavist', shelves: 6, cols: 8, twoDeep: false, headToTail: true,
    shelfRows: [1, 1, 1, 1, 1, 2], shelfCols: [8, 8, 8, 8, 8, 6], capacity: 52,
  },
  // Oenophile LCS300VN2Z1D (75 cm, two zones), the seven-shelf loading:
  // 32 / 64 / 64 / 32 / 32 / 32 / 32 + a bottom of 15. A level is 16 (8
  // across, two deep), so 32 is two levels; the bottom is 8 in front of 7.
  {
    key: 'lecavistOenophile300', group: 'lecavist', shelves: 8, cols: 8, twoDeep: true,
    shelfRows: [4, 8, 8, 4, 4, 4, 4, 2], shelfAlternate: [false, false, false, false, false, false, false, true], capacity: 303,
  },
  // LCS140VN2Z2D (59.5 cm, wine above, beverage below), every section loaded
  // with wine: 44 / 66 / 55 / 44 / 11, a level being 6 in front of 5.
  { key: 'lecavistLcs140', group: 'lecavist', shelves: 5, cols: 6, twoDeep: true, alternate: true, shelfRows: [8, 12, 10, 8, 2], capacity: 220 },

  // ── Generic ──────────────────────────────────────────────────────────────
  { key: 'sliding', group: 'generic', shelves: 6, cols: 6, shelfRows: [2, 2, 2, 2, 2, 2], twoDeep: true },
];

/** Default shape when the user picks the cabinet type with no preset. */
export const CABINET_DEFAULT = { shelves: 5, cols: 6, shelfRows: [2, 2, 2, 2, 2], twoDeep: true, stagger: true, alternate: false };

export const CABINET_MAX_ROWS_PER_SHELF = 12;

/**
 * Normalise a shelfRows list against a shelf count: pads with 1s, trims,
 * clamps each entry to 1..CABINET_MAX_ROWS_PER_SHELF. Used by the create
 * form so the list always matches the shelves input.
 */
export function fitShelfRows(shelfRows, shelves) {
  const n = Math.max(1, Math.min(20, parseInt(shelves, 10) || 1));
  const src = Array.isArray(shelfRows) ? shelfRows : [];
  const out = [];
  for (let i = 0; i < n; i++) {
    const v = parseInt(src[i], 10);
    out.push(Number.isFinite(v) ? Math.max(1, Math.min(CABINET_MAX_ROWS_PER_SHELF, v)) : 1);
  }
  return out;
}

/**
 * Capacity of a cabinet shape. `typeConfig` carries twoDeep / alternate and
 * the per-shelf lists — an alternating or narrower shelf is not cols × rows,
 * so the count is the geometry's (rackLayouts.getTotalSlots).
 */
export function cabinetCapacity(cols, shelfRows, typeConfig) {
  const list = Array.isArray(shelfRows) ? shelfRows : [];
  return getTotalSlots('cabinet', list.length, parseInt(cols, 10) || 0, { ...(typeConfig || {}), shelfRows: list });
}
