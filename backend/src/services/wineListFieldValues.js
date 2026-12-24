/**
 * Where the values of the members' own data fields on a wine list come from:
 * which key and which entries count for a line. How a value is ordered and
 * printed is utils/wineListFields.
 *
 * A list may use the fields of everyone who has access to its cellar NOW, as the
 * bottle page shows their entries to all of them. A key has one owner, and only
 * what that owner wrote under it counts. The field of somebody who has left is a
 * field that is gone. A published list is served without a sign-in, so all of
 * this is in the queries: what must not be read is not in their result.
 */
const PersonalDataKey = require('../models/PersonalDataKey');
const PersonalDataEntry = require('../models/PersonalDataEntry');
const Bottle = require('../models/Bottle');
const User = require('../models/User');
const { cellarMemberIds } = require('./personalData');
const { entryKey, allEntries, loadStockMap } = require('./wineListData');
const { NO_OWN_FIELDS, isFieldRef, fieldRef, keyIdOf, listText } = require('../utils/wineListFields');

const KEY_FIELDS = 'user name nameKey type unit enumOptions';

/** The own fields a list refers to: in its headings and sort (`grouping`), and shown on a wine. */
function fieldRefs({ layout }, grouping) {
  const refs = [
    ...(grouping?.levels || []),
    grouping?.withinGroup,
    ...(layout?.wineFields || []).map((f) => f.field),
  ];
  return [...new Set(refs.filter(isFieldRef))];
}

/** Those it renders with: a list whose sections are made by hand uses no grouping, stored or not. */
const fieldRefsInUse = (wineList) => fieldRefs(wineList, wineList.structureMode === 'custom' ? null : wineList.autoGrouping);

/** map[a][b] of nested Maps, made on the way; the leaf is a Set of values. */
function addValue(map, target, slot, value) {
  if (!map.has(target)) map.set(target, new Map());
  const slots = map.get(target);
  if (!slots.has(slot)) slots.set(slot, new Set());
  slots.get(slot).add(value);
}

/** A value as the list handles it: two texts that print the same are one value. */
const listValue = (key, value) => (key.type === 'text' ? listText(value) : value);

/**
 * The values each line holds of the given keys. A line is wine + vintage +
 * bottle size; per ACTIVE bottle of it in the cellar the bottle's own entry
 * counts, else a wine entry for exactly that vintage, else a wine entry for
 * every vintage. A line without a bottle uses the two wine levels. A member
 * may write several entries for one key on one bottle or wine: all of them
 * count, as the bottle page shows all of them.
 *
 * A wine entry counts only when a bottle in this cellar, drunk or not, has it on
 * its page: one for every vintage needs a bottle of the wine, one for a vintage a
 * bottle of that vintage. Any wine can be put on a list, and what a member wrote
 * about a wine they keep somewhere else is not this cellar's to read or publish.
 *
 * Three queries whatever the number of lines: the entries on the {author,
 * wineDefinition} and {author, bottle} indexes, the bottles on one that starts
 * with the cellar or the wine. The entries are asked for with
 * one arm per owner of a key: their entries, under their keys.
 *
 * @param {Array<{ _id, user, type }>} keys
 * @returns {Promise<Map<string, Object>>} entryKey → `{ <key id>: [{ value, count }] }`,
 *   only lines that hold a value (see utils/wineListFields for the shape)
 */
async function valuesOfLines({ cellarId, lines, keys }) {
  const out = new Map();
  const keyById = new Map(keys.map((k) => [String(k._id), k]));
  const valueOf = (entry) => listValue(keyById.get(String(entry.key)), entry.value);
  const wineIds = [...new Set(lines.map((l) => l.wine && String(l.wine)).filter(Boolean))];
  if (!wineIds.length || !keys.length) return out;
  const keyIdsOf = new Map(); // owner → their key ids
  for (const k of keys) keyIdsOf.set(String(k.user), [...(keyIdsOf.get(String(k.user)) || []), k._id]);
  const entriesByOwner = (target) => PersonalDataEntry.find({
    $or: [...keyIdsOf].map(([author, keyIds]) => ({ author, ...target, key: { $in: keyIds } })),
  });

  const lineKeys = new Set(lines.map(entryKey));
  const [wineEntries, bottles] = await Promise.all([
    entriesByOwner({ targetType: 'wine', wineDefinition: { $in: wineIds } })
      .select('key wineDefinition vintage value').lean(),
    Bottle.find({ cellar: cellarId, wineDefinition: { $in: wineIds } })
      .select('wineDefinition vintage bottleSize status').lean(),
  ]);

  const EVERY_VINTAGE = '';
  const wineSlot = (wine, vintage) => `${wine}|${vintage || EVERY_VINTAGE}`;
  const onAPage = new Set();   // the wineSlots a bottle of this cellar has on its page
  const bottlesOf = new Map(); // entryKey → [id of an active bottle]
  for (const b of bottles) {
    onAPage.add(wineSlot(b.wineDefinition)).add(wineSlot(b.wineDefinition, b.vintage || 'NV'));
    if (b.status !== 'active') continue;
    const key = entryKey({ wine: b.wineDefinition, vintage: b.vintage, bottleSize: b.bottleSize });
    if (!lineKeys.has(key)) continue;
    if (!bottlesOf.has(key)) bottlesOf.set(key, []);
    bottlesOf.get(key).push(String(b._id));
  }
  const bottleIds = [...bottlesOf.values()].flat();
  const bottleEntries = bottleIds.length
    ? await entriesByOwner({ targetType: 'bottle', bottle: { $in: bottleIds } })
      .select('key bottle value').lean()
    : [];

  const ofWine = new Map();   // wineSlot → key id → values
  for (const e of wineEntries) {
    const slot = wineSlot(e.wineDefinition, e.vintage);
    if (onAPage.has(slot)) addValue(ofWine, slot, String(e.key), valueOf(e));
  }
  const ofBottle = new Map(); // bottle id → key id → values
  for (const e of bottleEntries) addValue(ofBottle, String(e.bottle), String(e.key), valueOf(e));

  for (const line of lines) {
    const id = entryKey(line);
    if (out.has(id)) continue;
    const vintageLevel = ofWine.get(wineSlot(line.wine, line.vintage || 'NV'));
    const wineLevel = ofWine.get(wineSlot(line.wine));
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

/** The own fields of everyone with access to the cellar; with `ids`, only those of them. */
const membersKeys = (cellar, ids) => PersonalDataKey
  .find({ user: { $in: cellarMemberIds(cellar) }, ...(ids ? { _id: { $in: ids } } : {}) })
  .select(KEY_FIELDS).sort({ nameKey: 1, _id: 1 }).lean();

/**
 * The own fields a wine list is rendered with, for services/wineListPdf
 * (buildSections, generateWineListPdf). Callers: the public menu and PDF
 * (routes/wineListPublic), the PDF preview (routes/wineLists) and the MCP tool
 * get_wine_list. No query at all for a list that uses no own field; a
 * reference to a key that is gone, or whose owner has no access to the cellar
 * any more, is absent from the result.
 *
 * @param {Object} wineList
 * @param {{ _id: any, user: any, members?: Array }} cellar  the list's cellar
 * @returns {Promise<{ keys: Map<string, Object>, values: Map<string, Object> }>}
 *   reference → key definition, and entryKey → values (valuesOfLines)
 */
async function loadOwnFields(wineList, cellar) {
  const refs = fieldRefsInUse(wineList);
  if (!refs.length) return NO_OWN_FIELDS;
  const found = await membersKeys(cellar, refs.map(keyIdOf));
  if (!found.length) return NO_OWN_FIELDS;
  const values = await valuesOfLines({ cellarId: cellar._id, lines: allEntries(wineList), keys: found });
  return { keys: new Map(found.map((k) => [fieldRef(k._id), k])), values };
}

/**
 * Every own field's values per line, for the list editor (GET
 * /api/wine-lists/cellar-wines and /:id): it shows choices that are not saved
 * yet, so it needs the fields the list does not use too. One query for a cellar
 * whose members have no own fields.
 *
 * @param {Object} cellar
 * @param {Array<{ wine, vintage, bottleSize }>} lines  wine as an id
 * @returns {Promise<Map<string, Object>>} as valuesOfLines
 */
async function loadAllFieldValues(cellar, lines) {
  if (!lines.length) return new Map();
  return valuesOfLines({ cellarId: cellar._id, lines, keys: await membersKeys(cellar) });
}

/**
 * `keys` with `member`, the name of the member whose field it is, on those that
 * share their name with a field of somebody else: the only ones that cannot be
 * told apart without it. One query when there are any.
 */
async function withMemberNames(keys) {
  const named = new Map();
  for (const k of keys) named.set(k.nameKey, (named.get(k.nameKey) || 0) + 1);
  const alike = keys.filter((k) => named.get(k.nameKey) > 1);
  if (!alike.length) return keys;
  const users = await User.find({ _id: { $in: alike.map((k) => k.user) } }).select('username displayName').lean();
  const nameOf = new Map(users.map((u) => [String(u._id), u.displayName || u.username]));
  return keys.map((k) => (alike.includes(k) ? { ...k, member: nameOf.get(String(k.user)) || null } : k));
}

/**
 * The definitions of the own fields the list's editor can work with (GET
 * /api/wine-lists/:id/own-fields), by name: those with a value on a line of the
 * cellar or of the list, and those the list refers to. A field with neither is
 * not among them: its name would say something about its owner's other cellars,
 * and it would do nothing on this list.
 *
 * @returns {Promise<Array<{ _id, name, type, unit, enumOptions, member? }>>}
 *   `member` as withMemberNames
 */
async function loadFieldDefinitions(wineList, cellar) {
  const keys = await membersKeys(cellar);
  if (!keys.length) return [];
  const inCellar = [...(await loadStockMap(cellar._id)).keys()].map((line) => {
    const [wine, vintage, bottleSize] = line.split('|');
    return { wine, vintage, bottleSize };
  });
  const values = await valuesOfLines({ cellarId: cellar._id, lines: [...allEntries(wineList), ...inCellar], keys });
  const wanted = new Set([
    ...[...values.values()].flatMap((slots) => Object.keys(slots)),
    ...fieldRefs(wineList, wineList.autoGrouping).map(keyIdOf),
  ]);
  const shown = await withMemberNames(keys.filter((k) => wanted.has(String(k._id))));
  return shown.map(({ _id, name, type, unit, enumOptions, member }) => (
    { _id, name, type, unit: unit || null, enumOptions: enumOptions || null, ...(member ? { member } : {}) }));
}

module.exports = { loadOwnFields, loadAllFieldValues, loadFieldDefinitions, withMemberNames };
