/**
 * Where the values of the list owner's own data fields come from: which key
 * and which entries count for a line of a wine list. How a value is ordered
 * and printed is utils/wineListFields.
 *
 * Only entries the LIST OWNER wrote, under keys the list owner has, are ever
 * read: both queries name the owner. A published list is served without a
 * sign-in, so what another member of a shared cellar wrote about the same
 * bottle must not be in the result to begin with.
 */
const PersonalDataKey = require('../models/PersonalDataKey');
const PersonalDataEntry = require('../models/PersonalDataEntry');
const Bottle = require('../models/Bottle');
const { entryKey, allEntries } = require('./wineListData');
const { NO_OWN_FIELDS, isFieldRef, fieldRef, keyIdOf } = require('../utils/wineListFields');

/** The own fields a list renders with, in the mode it is in: headings and sort in auto mode, the fields shown on a wine in both. */
function fieldRefsInUse(wineList) {
  const grouping = (wineList.structureMode !== 'custom' && wineList.autoGrouping) || {};
  const refs = [
    ...(grouping.levels || []),
    grouping.withinGroup,
    ...(wineList.layout?.wineFields || []).map((f) => f.field),
  ];
  return [...new Set(refs.filter(isFieldRef))];
}

/** map[a][b] of nested Maps, made on the way; the leaf is a Set of values. */
function addValue(map, target, slot, value) {
  if (!map.has(target)) map.set(target, new Map());
  const slots = map.get(target);
  if (!slots.has(slot)) slots.set(slot, new Set());
  slots.get(slot).add(value);
}

/**
 * The values each line holds of the given keys. A line is wine + vintage +
 * bottle size; per ACTIVE bottle of it in the cellar the bottle's own entry
 * counts, else a wine entry for exactly that vintage, else a wine entry for
 * every vintage. A line without a bottle uses the two wine levels. A member
 * may write several entries for one key on one bottle or wine: all of them
 * count, as the bottle page shows all of them.
 *
 * Three queries whatever the number of lines, on the {author, wineDefinition},
 * {cellar, status} and {author, bottle} indexes.
 *
 * @returns {Promise<Map<string, Object>>} entryKey → `{ <key id>: [{ value, count }] }`,
 *   only lines that hold a value (see utils/wineListFields for the shape)
 */
async function valuesOfLines({ ownerId, cellarId, lines, keyIds }) {
  const out = new Map();
  const wineIds = [...new Set(lines.map((l) => l.wine && String(l.wine)).filter(Boolean))];
  if (!wineIds.length || !keyIds.length) return out;

  const lineKeys = new Set(lines.map(entryKey));
  const [wineEntries, bottles] = await Promise.all([
    PersonalDataEntry.find({
      author: ownerId, targetType: 'wine', wineDefinition: { $in: wineIds }, key: { $in: keyIds },
    }).select('key wineDefinition vintage value').lean(),
    Bottle.find({ cellar: cellarId, status: 'active', wineDefinition: { $in: wineIds } })
      .select('wineDefinition vintage bottleSize').lean(),
  ]);

  const bottlesOf = new Map(); // entryKey → [bottle id]
  for (const b of bottles) {
    const key = entryKey({ wine: b.wineDefinition, vintage: b.vintage, bottleSize: b.bottleSize });
    if (!lineKeys.has(key)) continue;
    if (!bottlesOf.has(key)) bottlesOf.set(key, []);
    bottlesOf.get(key).push(String(b._id));
  }
  const bottleIds = [...bottlesOf.values()].flat();
  const bottleEntries = bottleIds.length
    ? await PersonalDataEntry.find({
      author: ownerId, targetType: 'bottle', bottle: { $in: bottleIds }, key: { $in: keyIds },
    }).select('key bottle value').lean()
    : [];

  const EVERY_VINTAGE = '';
  const ofWine = new Map();   // "wine|vintage" → key id → values
  for (const e of wineEntries) {
    addValue(ofWine, `${e.wineDefinition}|${e.vintage || EVERY_VINTAGE}`, String(e.key), e.value);
  }
  const ofBottle = new Map(); // bottle id → key id → values
  for (const e of bottleEntries) addValue(ofBottle, String(e.bottle), String(e.key), e.value);

  for (const line of lines) {
    const id = entryKey(line);
    if (out.has(id)) continue;
    const vintageLevel = ofWine.get(`${line.wine}|${line.vintage || 'NV'}`);
    const wineLevel = ofWine.get(`${line.wine}|${EVERY_VINTAGE}`);
    const held = bottlesOf.get(id) || [];
    const candidates = new Set([vintageLevel, wineLevel, ...held.map((b) => ofBottle.get(b))]
      .flatMap((slots) => (slots ? [...slots.keys()] : [])));

    const values = {};
    for (const keyId of candidates) {
      const fromWine = vintageLevel?.get(keyId) || wineLevel?.get(keyId) || new Set();
      const count = new Map();
      if (!held.length) for (const v of fromWine) count.set(v, 0);
      for (const b of held) {
        for (const v of ofBottle.get(b)?.get(keyId) || fromWine) count.set(v, (count.get(v) || 0) + 1);
      }
      if (count.size) values[keyId] = [...count].map(([value, n]) => ({ value, count: n }));
    }
    if (Object.keys(values).length) out.set(id, values);
  }
  return out;
}

/**
 * The own fields a wine list is rendered with, for services/wineListPdf
 * (buildSections, generateWineListPdf). Callers: the public menu and PDF
 * (routes/wineListPublic), the PDF preview (routes/wineLists) and the MCP tool
 * get_wine_list. No query at all for a list that uses no own field; a
 * reference to a key that is gone, or that is not the list owner's, is absent
 * from the result.
 *
 * @returns {Promise<{ keys: Map<string, Object>, values: Map<string, Object> }>}
 *   reference → key definition, and entryKey → values (valuesOfLines)
 */
async function loadOwnFields(wineList) {
  const refs = fieldRefsInUse(wineList);
  if (!refs.length) return NO_OWN_FIELDS;
  const found = await PersonalDataKey.find({ user: wineList.user, _id: { $in: refs.map(keyIdOf) } })
    .select('name type unit enumOptions').lean();
  if (!found.length) return NO_OWN_FIELDS;
  const values = await valuesOfLines({
    ownerId: wineList.user,
    cellarId: wineList.cellar,
    lines: allEntries(wineList),
    keyIds: found.map((k) => k._id),
  });
  return { keys: new Map(found.map((k) => [fieldRef(k._id), k])), values };
}

/**
 * Every own field's values per line, for the list editor (GET
 * /api/wine-lists/cellar-wines and /:id): it shows choices that are not saved
 * yet, so it needs the fields the list does not use too. One query for a
 * member without own fields.
 *
 * @param {Array<{ wine, vintage, bottleSize }>} lines  wine as an id
 * @returns {Promise<Map<string, Object>>} as valuesOfLines
 */
async function loadAllFieldValues({ ownerId, cellarId, lines }) {
  if (!lines.length) return new Map();
  const keyIds = await PersonalDataKey.find({ user: ownerId }).distinct('_id');
  return valuesOfLines({ ownerId, cellarId, lines, keyIds });
}

module.exports = { loadOwnFields, loadAllFieldValues };
