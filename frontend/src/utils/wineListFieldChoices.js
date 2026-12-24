/**
 * The owner's own data fields in the wine list editor: which of them its
 * selects offer, and what a choice writes to the list. How the fields order,
 * group and print the wines is utils/wineListFields.
 *
 * `ownKeys` is a Map from reference (`personal.<key id>`) to key; every
 * function that writes returns a new object.
 */
import { getPersonalDataKeys } from '../api/personalData';
import { fieldRef, isFieldRef, keyIdOf } from './wineListFields';

// The server's caps (backend models/WineList): a list over one is refused as a whole.
export const MAX_WINE_FIELDS = 3;
export const MAX_ORDERED_HEADINGS = 200;

/** The member's own fields as `ownKeys`, by name; null when they could not be read. */
export async function loadOwnKeys(apiFetch) {
  try {
    const res = await getPersonalDataKeys(apiFetch);
    if (!res.ok) return null;
    const { keys } = await res.json();
    return new Map((keys || []).map((key) => [fieldRef(key._id), key]));
  } catch {
    return null;
  }
}

/**
 * Does the list refer to an own field? Without `ownKeys` its selects cannot
 * show one, and the next change of a level or of the fields on each wine would
 * be saved without it.
 */
export function usesOwnFields({ autoGrouping, layout }) {
  return [
    ...(autoGrouping?.levels || []),
    autoGrouping?.withinGroup,
    ...(layout?.wineFields || []).map((f) => f.field),
  ].some(isFieldRef);
}

/** The fields with a value on at least one of the cellar's lines: the others would do nothing on a list. */
export function fieldsWithValues(ownKeys, wines) {
  const held = new Set(wines.flatMap((item) => Object.keys(item.fieldValues || {})));
  return [...ownKeys.keys()].filter((ref) => held.has(keyIdOf(ref)));
}

/** What one select offers: the fields in `offered` that are not `taken` by a select beside it, and always the one it holds. */
export function fieldChoices(ownKeys, offered, selected, taken = []) {
  return [...ownKeys.keys()].filter((ref) => ref === selected || (offered.includes(ref) && !taken.includes(ref)));
}

/**
 * The grouping with other levels. A field that is no longer a level loses its
 * heading order, as it does when the server saves the list (models/WineList).
 */
export function withLevels(grouping, levels) {
  const [first] = levels;
  return {
    ...grouping,
    levels,
    // The single-level field, for readers that know no nesting. It has no word
    // for an appellation or an own field.
    groupBy: isFieldRef(first) ? 'type' : first === 'appellation' ? 'region' : first,
    ...(grouping.headingOrder ? { headingOrder: grouping.headingOrder.filter((o) => levels.includes(o.field)) } : {}),
  };
}

export const headingOrderOf = (grouping, field) => (grouping.headingOrder || []).find((o) => o.field === field)?.values || [];

function withHeadingOrder(grouping, field, values) {
  const others = (grouping.headingOrder || []).filter((o) => o.field !== field && (grouping.levels || []).includes(o.field));
  return { ...grouping, headingOrder: values.length ? [...others, { field, values }] : others };
}

/** The grouping with the headings of `field` in the field's own order again. */
export const withoutHeadingOrder = (grouping, field) => withHeadingOrder(grouping, field, []);

/**
 * The grouping with one heading a step up (`dir` -1) or down (1). The whole
 * order is written, so a heading keeps its place whatever the others do; one
 * that was placed earlier and has no wine right now (sold out and hidden, say)
 * stays where it was.
 *
 * @param {string[]} shown  the headings as they stand, as headingOrder names them
 */
export function withHeadingMoved(grouping, field, shown, index, dir) {
  const target = index + dir;
  if (target < 0 || target >= shown.length) return grouping;
  const placed = headingOrderOf(grouping, field);
  const order = [...placed, ...shown.filter((v) => !placed.includes(v))];
  const [from, to] = [order.indexOf(shown[index]), order.indexOf(shown[target])];
  [order[from], order[to]] = [order[to], order[from]];
  return withHeadingOrder(grouping, field, order.length <= MAX_ORDERED_HEADINGS
    ? order
    : order.filter((v) => shown.includes(v)).slice(0, MAX_ORDERED_HEADINGS));
}
