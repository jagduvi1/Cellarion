/**
 * The list owner's own data fields on a wine list: which reference is a
 * field, which field may be a heading, how several values of one line are
 * ordered, and how a value is printed. Pure rules, no database: the values
 * come from services/wineListFieldValues, the sections are built in
 * services/wineListPdf.
 *
 * Twin: frontend/src/utils/wineListFields.js, for the editor's live preview.
 * services/wineListSections.fixture.json is asserted from both packages, so a
 * rule changed here and not there fails a test.
 *
 * A field is referred to as `personal.<key id>`, the form saved analytics
 * uses. A KEY is the definition ({ name, type, unit, enumOptions }); `keys`
 * is a Map from reference to key, holding only keys the list owner has. The
 * VALUES of a line are `{ <key id>: [{ value, count }] }`: each distinct value
 * once, with the number of the line's bottles that hold it (0 when the line
 * has no bottle in the cellar). Their order in the array means nothing.
 */

const FIELD_REF = /^personal\.[0-9a-f]{24}$/;

/** True for a well-formed reference to one of a member's own fields. */
const isFieldRef = (v) => typeof v === 'string' && FIELD_REF.test(v);
const fieldRef = (keyId) => `personal.${String(keyId)}`;
const keyIdOf = (ref) => ref.slice('personal.'.length);

// A number or a date gives nearly every wine a heading of its own.
const HEADING_TYPES = ['text', 'enum', 'boolean'];
/** Can this key be a heading level? False for a key that is gone. */
const isHeadingKey = (key) => !!key && HEADING_TYPES.includes(key.type);

const YES_NO = {
  en: ['yes', 'no'], sv: ['ja', 'nej'], fr: ['oui', 'non'],
  de: ['ja', 'nein'], es: ['sí', 'no'], it: ['sì', 'no'],
};
const localeOf = (lang) => (Object.hasOwn(YES_NO, lang) ? lang : 'en');

// Building an Intl object is slow next to using one, and a list of 500 lines
// uses them thousands of times.
const perLocale = (make) => {
  const made = new Map();
  return (lang) => {
    const locale = localeOf(lang);
    if (!made.has(locale)) made.set(locale, make(locale));
    return made.get(locale);
  };
};
const collatorFor = perLocale((locale) => new Intl.Collator(locale, { numeric: true }));
// No grouping: bin number 1203 must not print as 1,203. The digits are the
// ones entered; the default would round to three decimals.
const numberFormatFor = perLocale((locale) => new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 20 }));
// A stored date is a calendar day without a time: read and printed in UTC, it
// is the same day everywhere.
const dateFormatFor = perLocale((locale) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }));

/** What a list is rendered with when it uses no own field: { keys, values } as services/wineListFieldValues.loadOwnFields. */
const NO_OWN_FIELDS = Object.freeze({ keys: new Map(), values: new Map() });

const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();
/**
 * A text its owner wrote, as a list compares it: two that print the same are
 * equal. White space between words is one space, and an accent typed on its
 * own is part of its letter.
 */
const listText = (text) => oneLine(String(text).normalize('NFC'));

const compareText = (a, b, lang) => collatorFor(lang).compare(a, b) || (a < b ? -1 : Number(a > b));

/**
 * A field's own order: numbers by size, text A–Z with numbers inside it by
 * size ("Bin 2" before "Bin 10"), an enum as its choices are listed, yes
 * before no, dates by date.
 */
function compareValues(key, a, b, lang) {
  switch (key.type) {
    case 'integer':
    case 'decimal':
      return a - b;
    case 'boolean':
      return Number(b === true) - Number(a === true);
    case 'enum': {
      const options = key.enumOptions || [];
      const rank = (v) => { const i = options.indexOf(v); return i === -1 ? options.length : i; };
      return rank(a) - rank(b) || compareText(String(a), String(b), lang);
    }
    case 'date': // YYYY-MM-DD
      return a < b ? -1 : Number(a > b);
    default:
      return compareText(String(a), String(b), lang);
  }
}

/** One value as the menu prints it, in the list's language. */
function formatValue(key, value, lang) {
  switch (key.type) {
    case 'integer':
    case 'decimal': {
      // Swedish writes a minus sign the PDF's built-in fonts do not have.
      const number = numberFormatFor(lang).format(value).replace('\u2212', '-');
      return key.unit ? `${number} ${oneLine(key.unit)}` : number;
    }
    case 'boolean':
      return YES_NO[localeOf(lang)][value === true ? 0 : 1];
    case 'date': {
      const day = new Date(`${value}T00:00:00Z`);
      return Number.isNaN(day.getTime()) ? String(value) : dateFormatFor(lang).format(day);
    }
    default:
      return oneLine(value);
  }
}

const MAX_SHOWN_VALUES = 3;
const withName = (key, text) => `${oneLine(key.name)}: ${text}`;

/** A line's values of one field, lowest first: "13 %, 13.5 %", at most three and then "…". '' when it has none. */
function valuesText(key, values, lang) {
  const sorted = (values || []).map((v) => v.value).sort((a, b) => compareValues(key, a, b, lang));
  const shown = sorted.slice(0, MAX_SHOWN_VALUES).map((v) => formatValue(key, v, lang));
  if (sorted.length > MAX_SHOWN_VALUES) shown.push('…');
  return shown.join(', ');
}

/**
 * The owner's own texts on one wine, as printed: the fields the list shows
 * (layout.wineFields) and, last under the wine and without a label, `note`:
 * the note on its bottles, given only when the list shows notes.
 * `{ fieldsBefore: [String], fieldsBelow: [String] }`, each present only when
 * it has something. A yes/no says nothing without its field's name; under the
 * wine a number or a date does not either.
 */
function shownFields(wineFields, keys, values, lang, note) {
  const before = [];
  const below = [];
  for (const { field, place } of wineFields || []) {
    const key = keys.get(field);
    const text = key ? valuesText(key, values?.[keyIdOf(field)], lang) : '';
    if (!text) continue;
    const named = place === 'before' ? key.type === 'boolean' : !['text', 'enum'].includes(key.type);
    (place === 'before' ? before : below).push(named ? withName(key, text) : text);
  }
  if (note) below.push(note);
  return {
    ...(before.length ? { fieldsBefore: before } : {}),
    ...(below.length ? { fieldsBelow: below } : {}),
  };
}

/** Heading order: the values the owner placed, as placed, then the field's own order. `order` holds String(value). */
function compareHeadings(key, order, lang) {
  const placed = [...(order || [])];
  const rank = (v) => { const i = placed.indexOf(String(v)); return i === -1 ? placed.length : i; };
  return (a, b) => rank(a) - rank(b) || compareValues(key, a, b, lang);
}

/**
 * The headings one own field gives a set of wines, in order:
 * `[{ key, title, wines }]`. A wine sits under the value most of its bottles
 * hold; when two are as common, under the one whose heading comes first. Wines
 * without a value come last under `otherTitle`; when one of the field's values
 * reads just that, the two are one heading, never two of the same name.
 *
 * @param {Array<{ fieldValues }>} wines
 * @param {string} ref    the level, `personal.<id>`
 * @param {Object} key    its definition
 * @param {string[]} order  the owner's own order (autoGrouping.headingOrder), String(value)
 */
function fieldGroups(wines, ref, key, order, lang, otherTitle) {
  const byHeading = compareHeadings(key, order, lang);
  const groups = new Map();
  const without = [];
  for (const wine of wines) {
    const values = wine.fieldValues?.[keyIdOf(ref)] || [];
    if (!values.length) { without.push(wine); continue; }
    const [{ value }] = [...values].sort((a, b) => b.count - a.count || byHeading(a.value, b.value));
    const id = String(value);
    if (!groups.has(id)) groups.set(id, { value, wines: [] });
    groups.get(id).wines.push(wine);
  }
  const headings = [...groups.values()]
    .sort((a, b) => byHeading(a.value, b.value))
    .map(({ value, wines: held }) => {
      const text = formatValue(key, value, lang);
      return { key: String(value), title: key.type === 'boolean' ? withName(key, text) : text, wines: held };
    });
  if (without.length) {
    const at = headings.findIndex((h) => h.title === otherTitle);
    const other = at === -1 ? { key: otherTitle, title: otherTitle, wines: [] } : headings[at];
    other.wines.push(...without);
    // Where the owner placed it, when they did; else at the end.
    if (at === -1) headings.push(other);
    else if (!(order || []).includes(other.key)) headings.push(...headings.splice(at, 1));
  }
  return headings;
}

/**
 * Sort wines by an own field: the lowest value of each line, lines without one
 * last, and `fallback` between equals.
 */
function compareByField(ref, key, lang, fallback) {
  const lowest = (wine) => (wine.fieldValues?.[keyIdOf(ref)] || [])
    .map((v) => v.value)
    .sort((a, b) => compareValues(key, a, b, lang))[0];
  return (a, b) => {
    const [x, y] = [lowest(a), lowest(b)];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined) || fallback(a, b);
    return compareValues(key, x, y, lang) || fallback(a, b);
  };
}

module.exports = {
  NO_OWN_FIELDS, isFieldRef, fieldRef, keyIdOf, isHeadingKey, listText,
  valuesText, shownFields, fieldGroups, compareByField,
};
