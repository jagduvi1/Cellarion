/**
 * The tasting grid: what a taster makes of a glass, field by field. A host
 * turns on the fields (config/tastings GRID_FIELDS): two lines in the taster's
 * own words, and levels on five steps.
 *
 * At its reveal a wine shows how many placed it on each step, and beside that
 * its reference: the steps its registry profile gives it, or the ones the host
 * set. Whose it is belongs to each level: a host fills in what the profile has
 * not, and that makes the rest of it, which a model may have written, no more
 * theirs than it was. The reference is a copy taken when the wine joined the
 * flight (services/tastingOps answerFrom), never read off the registry again, so
 * nothing of a hidden wine can reach a glass through it and a closed evening
 * reads the same whatever the registry says later.
 *
 * Pure. Read by services/tastingEntryOps (a grid being saved), tastingOps (the
 * settings, the reference, the counts a closing freezes), tastingView (who
 * reads what of it), journalOps (a grid saved with a member's notes) and, for
 * what is filled in of one of those, userData/community (the account export) and
 * mcp/tools/personal (list_journal).
 */
const { plainText } = require('../utils/plainText');
const { AXES, LEVEL_AXES, levelField, isLevel, levelFitsWord } = require('../config/profileLevels');
const { GRID_FIELDS, GRID_TEXTS, GRID_LEVELS, GRID_TEXT_MAX, CALIBRATION_MIN_WINES } = require('../config/tastings');

const fail = (message) => ({ error: message });
const round2 = (n) => Math.round(n * 100) / 100;
const isObject = (raw) => Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);

/** Of these grid fields, the levels: the ones that are counted and compared. */
const levelsAsked = (gridFields) => GRID_LEVELS.filter((field) => (gridFields || []).includes(field));

/** The grid fields a host sent, checked: once each, in the fixed order. → { gridFields } | { error } */
function parseGridFields(raw) {
  if (!Array.isArray(raw)) return fail('gridFields must be a list');
  if (raw.some((field) => !GRID_FIELDS.includes(field))) return fail(`gridFields: each field must be one of ${GRID_FIELDS.join(', ')}`);
  return { gridFields: GRID_FIELDS.filter((field) => raw.includes(field)) };
}

// ── What a taster fills in ──────────────────────────────────────────────────

const emptyOf = (field) => (GRID_TEXTS.includes(field) ? '' : null);

function valueOf(field, raw) {
  if (raw === null) return { value: emptyOf(field) };
  if (!GRID_TEXTS.includes(field)) return isLevel(raw) ? { value: raw } : fail(`grid: ${field} must be a whole number from 1 to 5`);
  if (typeof raw !== 'string') return fail(`grid: ${field} must be text`);
  const text = plainText(raw, GRID_TEXT_MAX[field]);
  return text === null ? fail(`grid: ${field} too long (max ${GRID_TEXT_MAX[field]} characters)`) : { value: text };
}

/**
 * The part of a grid that was sent, checked: null clears all of it, null for a
 * field clears that one, and a field that is not there is left as it was. One
 * the tasting does not ask for (`asked`) is dropped.
 * → { patch } | { error }
 */
function readGridPatch(raw, asked) {
  if (raw === null) return { patch: null };
  if (!isObject(raw)) return fail('grid must be an object');
  const patch = {};
  for (const [field, sent] of Object.entries(raw)) {
    if (!GRID_FIELDS.includes(field)) return fail(`grid: each field must be one of ${GRID_FIELDS.join(', ')}`);
    if (sent === undefined) continue;
    const read = valueOf(field, sent);
    if (read.error) return read;
    if (asked.includes(field)) patch[field] = read.value;
  }
  return { patch };
}

const holds = (grid, field) => (grid?.[field] ?? emptyOf(field)) !== emptyOf(field);

/** Has this grid nothing in it? */
const isEmptyGrid = (grid) => !GRID_FIELDS.some((field) => holds(grid, field));

/** Do two grids say the same, however each is written down? */
const sameGrid = (a, b) => GRID_FIELDS.every((field) => (a?.[field] ?? emptyOf(field)) === (b?.[field] ?? emptyOf(field)));

/**
 * The grid as it is stored once `patch` (readGridPatch) is laid over what was
 * there: every field, in the fixed order, with only the asked ones holding
 * anything. → the grid, or null with nothing in it
 */
function mergeGrid(before, patch, asked) {
  const laid = patch === null ? {} : { ...before, ...patch };
  const grid = Object.fromEntries(GRID_FIELDS.map((field) => [field, (asked.includes(field) ? laid[field] : null) ?? emptyOf(field)]));
  return isEmptyGrid(grid) ? null : grid;
}

/** A grid as it is sent: every field the tasting asks for, null or '' where it is not filled in; null for an empty one. */
const gridOut = (grid, asked) => (isEmptyGrid(grid) ? null : Object.fromEntries(asked.map((field) => [field, grid[field] ?? emptyOf(field)])));

/** The same with nothing but what is filled in, for a grid that has no tasting to say what was asked (a journal pairing's). */
const gridFilled = (grid) => (isEmptyGrid(grid) ? null : gridOut(grid, GRID_FIELDS.filter((field) => holds(grid, field))));

// ── What they are compared with ─────────────────────────────────────────────

const structureOf = (source, levels) => (Object.values(levels).some(Boolean)
  ? { source, ...Object.fromEntries(GRID_LEVELS.map((field) => [field, levels[field] || null])) }
  : null);

/**
 * What a registry profile says of a wine's levels, as models/Tasting keeps it:
 * for each axis with a word the steps that word covers, and the step itself
 * where the profile has one that fits it. None without a description, which is
 * how every page that shows a profile tells one that is published.
 */
function referenceFrom(aiProfile) {
  if (typeof aiProfile?.description !== 'string' || !aiProfile.description.trim()) return null;
  const levels = {};
  for (const axis of LEVEL_AXES) {
    const word = aiProfile[axis];
    if (typeof word !== 'string' || !Object.hasOwn(AXES[axis].ranges, word)) continue;
    const [from, to] = AXES[axis].ranges[word];
    const level = aiProfile[levelField(axis)];
    levels[axis] = { level: isLevel(level) && levelFitsWord(axis, level, word) ? level : null, from, to };
  }
  return structureOf(aiProfile.source === 'curator' ? 'curator' : 'ai', levels);
}

const sameReference = (a, b) => (a?.level ?? null) === (b?.level ?? null) && a?.from === b?.from && a?.to === b?.to && Boolean(a?.host) === Boolean(b?.host);

/**
 * The steps a host sent for a wine ({ <level>: 1 to 5, or null for none }) laid
 * over the reference it has. Each is marked as the host's, one that was already
 * is that one still, and the levels that were not sent keep whose they are.
 * → { structure: the reference, or null with no step left } | { error }
 */
function parseReference(raw, current) {
  if (!isObject(raw)) return fail('structure must be an object');
  const { source = null, ...levels } = current || {};
  for (const [field, sent] of Object.entries(raw)) {
    if (!GRID_LEVELS.includes(field)) return fail(`structure: each field must be one of ${GRID_LEVELS.join(', ')}`);
    if (sent !== null && !isLevel(sent)) return fail(`structure: ${field} must be a whole number from 1 to 5`);
    levels[field] = sent === null ? null : { level: sent, from: sent, to: sent, host: true };
  }
  if (current && Object.keys(raw).every((field) => sameReference(levels[field], current[field]))) return { structure: current };
  return { structure: structureOf(source, levels) };
}

/**
 * A reference as one person reads it, for the levels asked. The step itself
 * goes to a member; anybody else (a guest, a public demo session) reads the
 * range its word covers, which is what the wine's public page tells them
 * (services/registryTiering). A step the host set is a range of one, and reads
 * the same for everyone. `source` says whose the level is: 'ai' or 'curator' for
 * the registry's profile, 'host' for one the host set.
 * → { levels: { <level>: { from, to, source } | null } }, or null where no level asked has one
 */
function referenceOut(structure, asked, member = false) {
  const levels = Object.fromEntries(asked.map((field) => {
    const known = structure?.[field];
    if (!known) return [field, null];
    const [from, to] = member && known.level ? [known.level, known.level] : [known.from, known.to];
    return [field, { from, to, source: known.host ? 'host' : structure.source }];
  }));
  return Object.values(levels).some(Boolean) ? { levels } : null;
}

// ── How the group placed a wine ─────────────────────────────────────────────

/** How many of these entries, all of one wine, are on each step: { <level>: [on 1, … on 5] }. Frozen when a tasting closes (tastingOps resultWrites). */
function countLevels(entriesOfWine, asked) {
  return Object.fromEntries(asked.map((field) => {
    const counts = [0, 0, 0, 0, 0];
    for (const { grid } of entriesOfWine) if (holds(grid, field)) counts[grid[field] - 1]++;
    return [field, counts];
  }));
}

/** The counts of one wine: the ones frozen with its result, which stay when a taster's entries go, else counted now. */
function levelCounts(wine, entriesOfWine, asked) {
  const counted = countLevels(entriesOfWine, asked);
  const frozen = wine.result?.levels;
  return Object.fromEntries(asked.map((field) => [field, frozen?.[field]?.length === 5 ? frozen[field] : counted[field]]));
}

const sumOf = (counts) => counts.reduce((sum, n, i) => sum + n * (i + 1), 0);

/** → { answers, average }: how many placed it, and the mean of their steps (null with none) */
function levelFigures(counts) {
  const answers = counts.reduce((sum, n) => sum + n, 0);
  return { answers, average: answers ? round2(sumOf(counts) / answers) : null };
}

/** What a revealed wine's glass says of each level asked: { <level>: { counts, answers, average, mine } }. */
function levelsOut(wine, entriesOfWine, mine, asked) {
  const counts = levelCounts(wine, entriesOfWine, asked);
  return Object.fromEntries(asked.map((field) => [field, { counts: counts[field], ...levelFigures(counts[field]), mine: mine?.grid?.[field] ?? null }]));
}

/** How many steps a level lies outside a range, below it as a minus; 0 inside. */
const distance = (level, from, to) => (level < from ? level - from : level > to ? level - to : 0);

// The mean of the differences, and of how large they were.
function habitOf(differences) {
  const wines = differences.length;
  if (wines < CALIBRATION_MIN_WINES) return { wines, bias: null, off: null };
  const mean = (list) => round2(list.reduce((sum, d) => sum + d, 0) / wines);
  return { wines, bias: mean(differences), off: mean(differences.map(Math.abs)) };
}

/**
 * How one taster's steps lie to the others' and to the wines' references, over
 * the glasses given: revealed ones, each with its `levels` (levelsOut) and its
 * `reference` as that taster reads it. Against the others alone: with the
 * taster's own step in the mean, a table of two would halve every difference.
 * → [{ field, group: { wines, bias, off }, profile: { wines, bias, off } }], one
 * for each level asked. `bias` is the mean difference and `off` the mean of its
 * size; both null under CALIBRATION_MIN_WINES wines
 */
function calibrationOf(glasses, asked) {
  return asked.map((field) => {
    const placed = glasses.map(({ levels, reference }) => ({ ...levels[field], known: reference?.levels[field] })).filter(({ mine }) => mine !== null);
    return {
      field,
      group: habitOf(placed.filter(({ answers }) => answers > 1).map(({ mine, counts, answers }) => mine - (sumOf(counts) - mine) / (answers - 1))),
      profile: habitOf(placed.filter(({ known }) => known).map(({ mine, known }) => distance(mine, known.from, known.to))),
    };
  });
}

module.exports = {
  levelsAsked, parseGridFields, readGridPatch, mergeGrid, isEmptyGrid, sameGrid, gridOut, gridFilled,
  referenceFrom, parseReference, referenceOut, countLevels, levelCounts, levelFigures, levelsOut, distance, calibrationOf,
};
