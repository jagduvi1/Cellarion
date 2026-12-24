const PDFDocument = require('pdfkit');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');
const { entryKey } = require('./wineListData');
const { localizedName } = require('../utils/localizedName');
const { pdfText } = require('../utils/pdfText');
const { NO_OWN_FIELDS, isFieldRef, isHeadingKey, shownFields, fieldGroups, compareByField } = require('../utils/wineListFields');

// Page dimensions (points, 72pt = 1 inch)
const PAGE_SIZES = {
  A4: [595.28, 841.89],
  letter: [612, 792],
};

// Color schemes
const COLOR_SCHEMES = {
  classic:  { heading: '#2c1810', subheading: '#5c3a2e', text: '#333333', accent: '#8b0000', line: '#cccccc' },
  modern:   { heading: '#1a1a2e', subheading: '#16213e', text: '#2d2d2d', accent: '#0f3460', line: '#e0e0e0' },
  elegant:  { heading: '#2c2c2c', subheading: '#555555', text: '#444444', accent: '#8b6914', line: '#d4c5a9' },
  minimal:  { heading: '#000000', subheading: '#666666', text: '#333333', accent: '#999999', line: '#eeeeee' },
};

// Multi-language section titles for auto-grouped wine types
const TYPE_TITLES = {
  en: {
    red: 'Red Wines', white: 'White Wines', rosé: 'Rosé Wines',
    sparkling: 'Sparkling Wines', dessert: 'Dessert Wines', fortified: 'Fortified Wines',
    other: 'Other', unknown: 'Unknown',
  },
  sv: {
    red: 'Röda Viner', white: 'Vita Viner', rosé: 'Rosévin',
    sparkling: 'Mousserande Viner', dessert: 'Dessertviner', fortified: 'Starkvin',
    other: 'Övrigt', unknown: 'Okänd',
  },
  fr: {
    red: 'Vins Rouges', white: 'Vins Blancs', rosé: 'Vins Rosés',
    sparkling: 'Vins Effervescents', dessert: 'Vins de Dessert', fortified: 'Vins Fortifiés',
    other: 'Autres', unknown: 'Inconnu',
  },
  de: {
    red: 'Rotweine', white: 'Weißweine', rosé: 'Roséweine',
    sparkling: 'Schaumweine', dessert: 'Dessertweine', fortified: 'Likörweine',
    other: 'Sonstiges', unknown: 'Unbekannt',
  },
  es: {
    red: 'Vinos Tintos', white: 'Vinos Blancos', rosé: 'Vinos Rosados',
    sparkling: 'Vinos Espumosos', dessert: 'Vinos de Postre', fortified: 'Vinos Fortificados',
    other: 'Otros', unknown: 'Desconocido',
  },
  it: {
    red: 'Vini Rossi', white: 'Vini Bianchi', rosé: 'Vini Rosati',
    sparkling: 'Spumanti', dessert: 'Vini da Dessert', fortified: 'Vini Liquorosi',
    other: 'Altro', unknown: 'Sconosciuto',
  },
};

// Glass label translations
const GLASS_LABEL = {
  en: 'glass', sv: 'glas', fr: 'verre', de: 'Glas', es: 'copa', it: 'bicchiere',
};

// "Wines by the Glass" lead-section titles
const GLASS_SECTION_TITLE = {
  en: 'Wines by the Glass', sv: 'Viner på glas', fr: 'Vins au Verre',
  de: 'Offene Weine', es: 'Vinos por Copa', it: 'Vini al Calice',
};

// The "last bottle" marker (layout.markLastBottle), in the list's language.
// The PDF prints an asterisk after the wine and this text as a legend; the
// web menu shows it as a small badge.
const LAST_BOTTLE_LABEL = {
  en: 'Last bottle', sv: 'Sista flaskan', fr: 'Dernière bouteille',
  de: 'Letzte Flasche', es: 'Última botella', it: 'Ultima bottiglia',
};

// The bottle count (layout.showStock), in the list's language: [one, other].
// French counts 0 and 1 in the singular. Mirrored in the frontend
// (utils/wineListSections.js) — keep the two in sync.
const BOTTLE_COUNT_LABEL = {
  en: ['bottle', 'bottles'], sv: ['flaska', 'flaskor'], fr: ['bouteille', 'bouteilles'],
  de: ['Flasche', 'Flaschen'], es: ['botella', 'botellas'], it: ['bottiglia', 'bottiglie'],
};

/** "3 bottles", "1 flaska", "0 bouteille" — a count in the list's language. */
function bottleCountText(count, lang = 'en') {
  const [one, other] = BOTTLE_COUNT_LABEL[lang] || BOTTLE_COUNT_LABEL.en;
  const singular = lang === 'fr' ? count <= 1 : count === 1;
  return `${count} ${singular ? one : other}`;
}

// Suffix on a heading repeated after a page break
const CONTINUED_LABEL = {
  en: 'continued', sv: 'forts.', fr: 'suite', de: 'Fortsetzung', es: 'continuación', it: 'continua',
};

// Auto-mode grouping: the fields a heading level may group on, outermost
// first in the classic menu order, and the depth cap (a menu reads
// naturally at three).
const LEVEL_FIELDS = ['type', 'country', 'region', 'appellation'];
const MAX_LEVELS = 3;
const DEFAULT_TYPE_ORDER = ['sparkling', 'white', 'rosé', 'red', 'dessert', 'fortified', 'other', 'unknown'];

/**
 * The grouping levels in force for an auto-mode list: the explicit `levels`
 * (unknown fields and repeats dropped, capped at three) or, for lists saved
 * before nested grouping existed, the single legacy `groupBy`. An own field
 * counts when `ownKeys` (reference → key) has it and its type can be a heading;
 * without `ownKeys` none does.
 */
function groupingLevels(grouping = {}, ownKeys = NO_OWN_FIELDS.keys) {
  const wanted = Array.isArray(grouping.levels) && grouping.levels.length
    ? grouping.levels
    : [grouping.groupBy || 'type'];
  const out = [];
  for (const level of wanted) {
    const known = LEVEL_FIELDS.includes(level) || isHeadingKey(ownKeys.get(level));
    if (known && !out.includes(level)) out.push(level);
  }
  return out.length ? out.slice(0, MAX_LEVELS) : ['type'];
}

const DEFAULT_SORT = 'country-region-name';

/** The sort in force under the deepest heading: an own field that is gone falls back to the default. */
function sortInForce(withinGroup, ownKeys) {
  return isFieldRef(withinGroup) && !ownKeys.has(withinGroup) ? DEFAULT_SORT : withinGroup;
}

// A wine missing the field of a nested level falls back up the geography —
// but never to the heading it already sits under ("Italy › Italy"): that
// goes to "Other", which sorts last. `parentKey` is the nearest built-in
// heading above: a value of an own field that happens to read like a region
// is not that region.
function groupKeyOf(wine, level, parentKey) {
  // Mirrors frontend/src/utils/wineListSections.js: Other = a drink that is
  // not wine; a wine of unknown colour is its own group.
  if (level === 'type') return wine.nonWine ? 'other' : (wine.type || 'unknown');
  if (level === 'country') return wine.country || 'Other';
  const key = level === 'region'
    ? (wine.region || wine.country)
    : (wine.appellation || wine.region || wine.country);
  return key && key !== parentKey ? key : 'Other';
}

/** Split wines into ordered groups on one level: types in menu order, everything else A–Z, "Other" last. */
function orderedGroups(wines, level, typeOrder, parentKey) {
  const groups = new Map();
  for (const wine of wines) {
    const key = groupKeyOf(wine, level, parentKey);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(wine);
  }
  let keys;
  if (level === 'type') {
    keys = typeOrder.filter(t => groups.has(t));
    for (const key of groups.keys()) {
      if (!keys.includes(key)) keys.push(key);
    }
  } else {
    keys = [...groups.keys()].sort((a, b) =>
      (a === 'Other') - (b === 'Other') || a.localeCompare(b));
  }
  return keys.map(key => ({ key, wines: groups.get(key) }));
}

/**
 * Build structured sections from a WineList document and its wine map
 * (Map<entryKey, { wine, stock, avgPrice, note }> from wineListData.loadWineMap).
 *
 * Returns a flat, pre-ordered list of `{ title, level, wines }`: `level` is
 * the heading depth (0 = a section, 1 and 2 = nested headings under it) and
 * wines sit only under the deepest heading of their branch — a heading that
 * only introduces deeper headings has an empty `wines`. Custom-mode sections
 * and the by-the-glass lead section are always level 0.
 *
 * `ownFields` ({ keys, values }, wineListFieldValues.loadOwnFields) carries the
 * own data fields the list uses; without it they are left out. A wine then has
 * `fieldsBefore` / `fieldsBelow`, the printed texts of the
 * fields the list shows on it, each only when there is one. The note of a wine
 * is the last text in `fieldsBelow` when the list shows notes
 * (layout.showNotes), whatever the map carries.
 *
 * Twin: buildSections in frontend/src/utils/wineListSections.js. Both are held
 * to wineListSections.fixture.json.
 */
function buildSections(wineList, wineMap, ownFields = NO_OWN_FIELDS) {
  const sections = wineList.structureMode === 'custom'
    ? buildCustomSections(wineList, wineMap, ownFields)
    : buildAutoSections(wineList, wineMap, ownFields);

  // Optional lead section gathering everything served by the glass — the
  // standard format on restaurant lists. Wines stay in their regular
  // sections too.
  if (wineList.layout?.glassSectionFirst) {
    const seen = new Set();
    const glassWines = [];
    for (const section of sections) {
      for (const wine of section.wines) {
        if (wine.glassPrice == null || seen.has(wine.key)) continue;
        seen.add(wine.key);
        glassWines.push(wine);
      }
    }
    if (glassWines.length > 0) {
      const lang = wineList.language || 'en';
      sections.unshift({
        title: GLASS_SECTION_TITLE[lang] || GLASS_SECTION_TITLE.en,
        level: 0,
        wines: glassWines,
        isGlassSection: true,
      });
    }
  }

  return sections;
}

// `lang` is the LIST's language: country and region print in it where the
// taxonomy row carries that name, else the canonical name (Toskana, but
// Bordeaux stays Bordeaux).
function resolveEntry(entry, wineMap, layout = {}, lang = 'en', ownFields = NO_OWN_FIELDS) {
  const key = entryKey(entry);
  const info = wineMap.get(key);
  if (!info) return null; // wine no longer in the registry
  if (layout.hideOutOfStock && info.stock === 0) return null;

  const wine = info.wine;
  const fieldValues = ownFields.values.get(key);
  return {
    key,
    name: wine.name || 'Unknown Wine',
    producer: wine.producer || '',
    vintage: entry.vintage || 'NV',
    bottleSize: entry.bottleSize || '750ml',
    country: wine.country ? localizedName(wine.country, lang) : '',
    region: wine.region ? localizedName(wine.region, lang) : '',
    appellation: wine.appellation || '',
    grapes: (wine.grapes || []).map(g => g.name).filter(Boolean),
    type: wine.type || '',
    nonWine: wine.nonWine === true,
    price: entry.listPrice != null ? entry.listPrice : info.avgPrice,
    glassPrice: entry.byGlass && entry.glassPrice != null ? entry.glassPrice : null,
    // Kept apart from glassPrice so a hidden-price menu can still say
    // "by the glass" and still build the by-the-glass lead section.
    byGlass: !!entry.byGlass,
    // Live cellar stock of exactly one — the marker is only ever shown for
    // the last bottle, never a count.
    lastBottle: !!layout.markLastBottle && info.stock === 1,
    // The live count, only when the list shows counts (layout.showStock);
    // null otherwise, so no renderer and no payload carries it.
    bottleCount: layout.showStock ? info.stock : null,
    sortOrder: entry.sortOrder || 0,
    stock: info.stock,
    wineDefinitionId: wine._id?.toString(),
    // Raw values for grouping and sorting; only the two texts are for showing.
    ...(fieldValues ? { fieldValues } : {}),
    ...shownFields(layout.wineFields, ownFields.keys, fieldValues, lang, layout.showNotes ? info.note : null),
  };
}

function buildCustomSections(wineList, wineMap, ownFields) {
  const layout = wineList.layout || {};
  const sorted = [...(wineList.sections || [])].sort((a, b) => a.sortOrder - b.sortOrder);

  return sorted.map(section => {
    const wines = (section.entries || [])
      .map(e => resolveEntry(e, wineMap, layout, wineList.language || 'en', ownFields))
      .filter(Boolean)
      .sort((a, b) => a.sortOrder - b.sortOrder);

    return { title: section.title, level: 0, wines };
  }).filter(s => s.wines.length > 0);
}

/**
 * Auto mode: nested headings from the wine records — e.g. type › country ›
 * region — walked depth-first. A nested heading that would hold a single
 * group says nothing (one dessert wine → "Dessert" straight to the wine, not
 * Dessert › France › Sauternes), so it is skipped unless the list turns
 * `collapseSingle` off. The top level is never skipped: a list of only reds
 * still says "Red Wines".
 */
function buildAutoSections(wineList, wineMap, ownFields) {
  const layout = wineList.layout || {};
  const grouping = wineList.autoGrouping || {};
  const levels = groupingLevels(grouping, ownFields.keys);
  const typeOrder = grouping.typeOrder || DEFAULT_TYPE_ORDER;
  const collapse = grouping.collapseSingle !== false;
  const lang = wineList.language || 'en';
  const sort = sortInForce(grouping.withinGroup || DEFAULT_SORT, ownFields.keys);
  const sortFn = isFieldRef(sort)
    ? compareByField(sort, ownFields.keys.get(sort), lang, getSortFn(DEFAULT_SORT))
    : getSortFn(sort);

  const wines = (wineList.autoGroupEntries || [])
    .map(e => resolveEntry(e, wineMap, layout, lang, ownFields))
    .filter(Boolean);

  const groupsOf = (subset, level, parentKey) => {
    if (!isFieldRef(level)) return orderedGroups(subset, level, typeOrder, parentKey);
    const order = (grouping.headingOrder || []).find(o => o.field === level)?.values;
    return fieldGroups(subset, level, ownFields.keys.get(level), order, lang, formatTypeTitle('other', lang));
  };

  const out = [];
  // `depth` indexes `levels`; `level` is the rendered heading depth, which
  // falls behind `depth` once a singleton heading has been skipped.
  const walk = (subset, depth, level, parent, parentKey) => {
    if (depth >= levels.length) {
      parent.wines = [...subset].sort(sortFn);
      return;
    }
    const groups = groupsOf(subset, levels[depth], parentKey);
    if (collapse && depth > 0 && groups.length === 1) {
      walk(subset, depth + 1, level, parent, parentKey);
      return;
    }
    for (const group of groups) {
      const section = {
        title: group.title ?? (levels[depth] === 'type' ? formatTypeTitle(group.key, lang) : group.key),
        level,
        wines: [],
      };
      out.push(section);
      walk(group.wines, depth + 1, level + 1, section, isFieldRef(levels[depth]) ? parentKey : group.key);
    }
  };
  walk(wines, 0, 0, null, null);
  return out;
}

function getSortFn(withinGroup) {
  switch (withinGroup) {
    case 'price-asc':
      return (a, b) => (a.price || 0) - (b.price || 0);
    case 'price-desc':
      return (a, b) => (b.price || 0) - (a.price || 0);
    case 'vintage':
      return (a, b) => (a.vintage || '').localeCompare(b.vintage || '');
    case 'name':
      return (a, b) => a.name.localeCompare(b.name);
    case 'producer':
      return (a, b) =>
        (a.producer || '').localeCompare(b.producer || '') ||
        a.name.localeCompare(b.name) ||
        (a.vintage || '').localeCompare(b.vintage || '');
    case 'country-region-name':
    default:
      return (a, b) => {
        const cmp = (a.country || '').localeCompare(b.country || '');
        if (cmp !== 0) return cmp;
        const rcmp = (a.region || '').localeCompare(b.region || '');
        if (rcmp !== 0) return rcmp;
        return a.name.localeCompare(b.name);
      };
  }
}

function formatTypeTitle(type, lang = 'en') {
  const titles = TYPE_TITLES[lang] || TYPE_TITLES.en;
  return titles[type] || type.charAt(0).toUpperCase() + type.slice(1);
}

// The longest a render works before it lets other requests run. The public PDF
// needs no sign-in, and 500 wines with long texts are seconds of work.
const RENDER_SLICE_MS = 25;

/** Await it often: it gives way once `RENDER_SLICE_MS` have passed since it last did. */
function slices() {
  let since = Date.now();
  return async () => {
    if (Date.now() - since < RENDER_SLICE_MS) return;
    await new Promise((resolve) => { setImmediate(resolve); });
    since = Date.now();
  };
}

// Renders wait for each other: started together they would take turns, and all
// of them hold their pages in memory until the last is done. The public PDF
// needs no sign-in, so the line has an end: past MAX_WAITING a caller is told
// to come back, instead of everyone behind it waiting for minutes.
const MAX_WAITING = 20;
let rendering = Promise.resolve();
let waiting = 0;

/** For a caller that has work to do before the render: throws what generateWineListPdf would reject with now. */
function refuseWhenPdfLineIsFull() {
  if (waiting >= MAX_WAITING) throw Object.assign(new Error('Too many wine list PDFs are waiting'), { code: 'busy' });
}

/**
 * Generate a wine list PDF and return a readable stream.
 *
 * @param {Object} wineList - WineList document
 * @param {Map<string, Object>} wineMap - Map from wineListData.loadWineMap
 * @param {Object} [opts] - Optional: { publicUrl } for QR code, { ownFields } as
 *   buildSections, { isGone } a function that says whether whoever asked has left
 * @returns {Promise<PDFDocument|null>} - A PDFKit document (readable stream), null
 *   when whoever asked left before its turn; rejects with code 'busy' when
 *   MAX_WAITING others are waiting
 */
async function generateWineListPdf(wineList, wineMap, opts = {}) {
  refuseWhenPdfLineIsFull();
  waiting++;
  const render = rendering.then(() => {
    waiting--;
    return opts.isGone?.() ? null : renderWineListPdf(wineList, wineMap, opts);
  });
  const done = () => undefined; // a failed render is its caller's; the next one starts
  rendering = render.then(done, done);
  return render;
}

async function renderWineListPdf(wineList, wineMap, opts) {
  const layout = wineList.layout || {};
  const branding = wineList.branding || {};
  const lang = wineList.language || 'en';
  const scheme = COLOR_SCHEMES[layout.colorScheme] || COLOR_SCHEMES.classic;
  const pageSize = PAGE_SIZES[layout.pageSize] || PAGE_SIZES.A4;
  const font = layout.fontFamily === 'sans-serif' ? 'Helvetica' : 'Times-Roman';
  const fontBold = layout.fontFamily === 'sans-serif' ? 'Helvetica-Bold' : 'Times-Bold';
  const fontItalic = layout.fontFamily === 'sans-serif' ? 'Helvetica-Oblique' : 'Times-Italic';
  const currencySymbol = layout.currencySymbol || '$';
  const glassLabel = GLASS_LABEL[lang] || GLASS_LABEL.en;

  const margin = 50;
  const contentWidth = pageSize[0] - margin * 2;

  // Generate QR code buffer if we have a public URL
  let qrBuffer = null;
  if (opts.publicUrl) {
    try {
      qrBuffer = await QRCode.toBuffer(opts.publicUrl, {
        width: 60, margin: 1, color: { dark: scheme.text, light: '#ffffff00' },
      });
    } catch (e) {
      // Skip QR if generation fails
    }
  }

  const doc = new PDFDocument({
    size: pageSize,
    margins: { top: margin, bottom: margin, left: margin, right: margin },
    info: {
      Title: wineList.name || 'Wine List',
      Author: branding.restaurantName || 'Cellarion',
      Creator: 'Cellarion Wine Cellar Manager',
    },
    bufferPages: true,
  });

  const ownFields = opts.ownFields || NO_OWN_FIELDS;
  const sections = buildSections(wineList, wineMap, ownFields);
  const hidePrices = !!layout.hidePrices;
  const newPageEachSection = !!layout.newPageEachSection;
  const continuedLabel = CONTINUED_LABEL[lang] || CONTINUED_LABEL.en;
  // The legacy single-level "type, then country — region" run-in sub-headers
  // only make sense when there is no nested heading doing that job.
  const levelsInForce = wineList.structureMode === 'auto' ? groupingLevels(wineList.autoGrouping || {}, ownFields.keys) : [];
  const legacySubHeaders = levelsInForce.length === 1 && levelsInForce[0] === 'type' &&
    sortInForce(wineList.autoGrouping?.withinGroup, ownFields.keys) === DEFAULT_SORT;
  // A list that prints texts written in the cellar, own fields or notes, is
  // drawn with more care than one that does not: that one keeps the strings and
  // the pages it has.
  const ownTexts = ownFields.keys.size > 0 || !!layout.showNotes;
  let anyLastBottle = false;
  // A heading stack (type › country › region) breaks the page as ONE unit
  // so no heading is ever orphaned at the foot of a page. Heading heights
  // are measured with the font renderHeading uses plus its spacing; the
  // first entry gets the room of an entry with two lines, or its own height
  // when the members' own texts make it taller.
  const FIRST_ENTRY_HEIGHT = 26;
  /** A heading as printed. A field gives it any text a member wrote, a section made by hand too. */
  const headingTitle = (section, continued) => {
    let title = String(section.title);
    if (continued) title += ` (${continuedLabel})`;
    if (!section.level) title = title.toUpperCase();
    return ownTexts ? pdfText(title) : title;
  };
  const headingHeight = (section, { continued = false } = {}) => {
    const level = section.level || 0;
    const title = headingTitle(section, continued);
    if (level === 0) {
      doc.font(fontBold).fontSize(13);
      return doc.heightOfString(title, { width: contentWidth }) + 30;
    }
    if (level === 1) {
      doc.font(fontBold).fontSize(10.5);
      return doc.heightOfString(title, { width: contentWidth - 10 }) + 12;
    }
    doc.font(fontItalic).fontSize(9);
    return doc.heightOfString(title, { width: contentWidth - 20 }) + 8;
  };
  // Content must stay above this line: everything written below the bottom
  // margin makes PDFKit open a new page by itself.
  const bottomLimit = pageSize[1] - margin;

  const renderHeading = (section, { first = false, continued = false } = {}) => {
    const level = section.level || 0;
    const title = headingTitle(section, continued);
    if (level === 0) {
      doc.moveDown(first ? 0.5 : 1.2);
      doc.font(fontBold).fontSize(13).fillColor(scheme.accent);
      doc.text(title, margin, doc.y, { width: contentWidth });
      doc.moveDown(0.2);
      doc.moveTo(margin, doc.y).lineTo(margin + contentWidth, doc.y)
        .strokeColor(scheme.line).lineWidth(0.5).stroke();
      doc.moveDown(0.4);
    } else if (level === 1) {
      doc.moveDown(0.6);
      doc.font(fontBold).fontSize(10.5).fillColor(scheme.subheading);
      doc.text(title, margin + 10, doc.y, { width: contentWidth - 10 });
      doc.moveDown(0.25);
    } else {
      doc.moveDown(0.3);
      doc.font(fontItalic).fontSize(9).fillColor(scheme.subheading);
      doc.text(title, margin + 20, doc.y, { width: contentWidth - 20 });
      doc.moveDown(0.15);
    }
  };

  // The headings the current wines sit under (one per level). A page break
  // in the middle of a group repeats them, marked as continued, so a reader
  // turning the page still knows where the wines are from.
  const stack = [];
  const breakPage = ({ repeatHeadings }) => {
    doc.addPage();
    if (!repeatHeadings) return;
    stack.forEach((s, idx) => renderHeading(s, { first: idx === 0, continued: true }));
  };

  const entryStyle = {
    margin, contentWidth, font, fontBold, fontItalic,
    scheme, currencySymbol, glassLabel, hidePrices, lang,
    measureEvery: ownTexts,
  };

  // --- Header ---
  renderHeader(doc, branding, scheme, fontBold, fontItalic, contentWidth, margin, qrBuffer);

  // --- Sections ---
  const giveWay = slices();
  for (let i = 0; i < sections.length; i++) {
    await giveWay();
    const section = sections[i];
    const level = section.level || 0;
    // Ancestors only while deciding the break: a break placed between two
    // sibling groups repeats the parents ("RED WINES (continued) › Italy
    // (continued)") before the new sibling.
    stack.length = level;

    if (level === 0 && i > 0 && newPageEachSection) {
      breakPage({ repeatHeadings: false });
    } else {
      // Room for this heading, the deeper headings that follow it before the
      // first wine, and that wine — else start a new page here. Heights are
      // MEASURED (a long title wraps), not guessed.
      let last = i;
      while (!sections[last].wines.length && (sections[last + 1]?.level || 0) > level) last++;
      const [firstWine] = sections[last].wines;
      // The wine before the headings: renderHeading's spacing goes by the font
      // that was measured with last.
      let need = Math.max(FIRST_ENTRY_HEIGHT, firstWine ? entryLayout(doc, firstWine, entryStyle).height : 0);
      // Its run-in "country — region" line. A list without own texts
      // breaks its pages without counting that line, and keeps the pages it has.
      if (legacySubHeaders && ownTexts && !sections[last].isGlassSection) need += 20;
      for (let k = i; k <= last; k++) need += headingHeight(sections[k]);
      // Headings and a wine that together need more than a page has cannot be
      // kept whole; they start on an empty page without asking for another.
      need = Math.min(need, bottomLimit - margin);
      if (doc.y > bottomLimit - Math.max(need, level === 0 ? 80 : 0)) {
        breakPage({ repeatHeadings: level > 0 });
      }
    }
    stack[level] = section;

    renderHeading(section, { first: i === 0 || doc.y <= margin + 1 });

    let lastSubHeader = null;

    for (const wine of section.wines) {
      await giveWay();
      if (wine.lastBottle) anyLastBottle = true;

      let sub = null;
      if (!section.isGlassSection && legacySubHeaders) {
        sub = wine.region ? `${wine.country} — ${wine.region}` : wine.country;
        if (sub === lastSubHeader) sub = null;
      }

      // An entry is never split: name + price line, and the lines under it,
      // move to the next page together (with a pending run-in sub-header,
      // which would otherwise be orphaned). The headings are repeated above
      // it unless they leave it too little room there.
      const box = entryLayout(doc, wine, entryStyle);
      const need = box.height + (sub ? 20 : 0);
      if (doc.y + need > bottomLimit) {
        const repeatHeadings = box.height <= FIRST_ENTRY_HEIGHT ||
          margin + stack.reduce((sum, s) => sum + headingHeight(s, { continued: true }), 0) + 20 + need <= bottomLimit;
        breakPage({ repeatHeadings });
        lastSubHeader = null;
        if (legacySubHeaders && !section.isGlassSection) {
          sub = wine.region ? `${wine.country} — ${wine.region}` : wine.country;
        }
      }

      if (sub) {
        lastSubHeader = sub;
        doc.moveDown(0.2);
        doc.font(fontItalic).fontSize(9).fillColor(scheme.subheading);
        doc.text(sub, margin + 10, doc.y, { width: contentWidth - 10, lineBreak: false });
        doc.moveDown(0.2);
      }

      renderWineEntry(doc, wine, box, entryStyle);
    }
  }

  // Legend for the "last bottle" asterisk, once, under the last section
  if (anyLastBottle) {
    if (doc.y + 30 > bottomLimit) breakPage({ repeatHeadings: false });
    doc.moveDown(1);
    doc.font(fontItalic).fontSize(8).fillColor(scheme.subheading);
    doc.text(`* ${LAST_BOTTLE_LABEL[lang] || LAST_BOTTLE_LABEL.en}`, margin, doc.y, { width: contentWidth, lineBreak: false });
  }

  // Page numbers + footer on all pages. They sit INSIDE the bottom margin, so
  // the margin is lifted while they are stamped — otherwise PDFKit treats
  // each of them as overflow and appends a blank page per element per page
  // (a 4-page menu comes out as 12).
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(i);
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;

    if (branding.footerText) {
      doc.font(fontItalic).fontSize(7).fillColor(scheme.subheading);
      doc.text(branding.footerText, margin, pageSize[1] - margin + 5, {
        width: contentWidth, align: 'center', lineBreak: false,
      });
    }

    doc.font(font).fontSize(7).fillColor(scheme.subheading);
    doc.text(`${i + 1} / ${range.count}`, margin, pageSize[1] - margin + 16, {
      width: contentWidth, align: 'center', lineBreak: false,
    });

    doc.page.margins.bottom = savedBottom;
  }

  doc.end();
  return doc;
}

/**
 * The smaller second line of an entry: producer — region · grapes · bottle
 * count.
 */
function entryDetails(wine, lang = 'en') {
  const grapes = (wine.grapes || []).slice(0, 3).join(', ');
  const producerRegion = [wine.producer, wine.region].filter(Boolean).join(' — ');
  const count = wine.bottleCount != null ? bottleCountText(wine.bottleCount, lang) : '';
  return [producerRegion, grapes, count].filter(Boolean).join(' · ');
}

/** The first line of an entry: name, vintage and a bottle size that is not the usual one. */
function entryName(wine) {
  const vintage = wine.vintage && wine.vintage !== 'NV' ? wine.vintage : 'NV';
  const sizeSuffix = wine.bottleSize && wine.bottleSize !== '750ml' ? ` (${wine.bottleSize})` : '';
  // The last-bottle asterisk is explained by a legend under the last section
  return `${wine.name}, ${vintage}${sizeSuffix}${wine.lastBottle ? ' *' : ''}`;
}

const ENTRY_INDENT = 20;
const PRICE_COLUMN = 100;
// The most lines the own texts take of one entry: before the name, a text
// of the longest length a field holds; under the wine, three such texts in
// ordinary letters, for its fields and its note together. What is longer is cut
// with "…", so that an entry always fits on a page of its own and 500 of them
// stay affordable.
const MAX_BEFORE_LINES = 13;
const MAX_BELOW_LINES = 15;

/**
 * Break a text without line breaks into lines of at most `width` in the
 * current font; past `maxLines` the last line ends in "…". The lines are
 * printed as they are, so they are measured once: PDFKit's own wrapping would
 * do the work twice, on a public page, for up to 500 wines with long texts.
 */
function wrapLines(doc, text, width, maxLines) {
  const space = doc.widthOfString(' ');
  const lines = [];
  let line = '';
  let used = 0;
  for (let word of text.split(' ')) {
    let wordWidth = doc.widthOfString(word);
    if (line && used + space + wordWidth <= width) {
      line += ` ${word}`;
      used += space + wordWidth;
      continue;
    }
    if (line) lines.push(line);
    // A word wider than a line is cut where the line ends.
    while (wordWidth > width) {
      let n = Math.max(1, Math.floor((word.length * width) / wordWidth));
      while (n > 1 && doc.widthOfString(word.slice(0, n)) > width) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
      wordWidth = doc.widthOfString(word);
    }
    line = word;
    used = wordWidth;
    if (lines.length >= maxLines) break; // `line` is one too many: cut below
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    let last = lines[maxLines - 1];
    while (last && doc.widthOfString(`${last}…`) > width) last = last.slice(0, -1).trimEnd();
    lines.splice(maxLines - 1, lines.length, `${last}…`);
  }
  return lines;
}

/**
 * Where the parts of an entry go, from its top left corner, and how tall it
 * is. Both the page-break check and renderWineEntry use this one answer, so
 * what is measured is what is printed.
 *
 * An entry without own texts has fixed positions, made for a name of
 * one line, unless the list shows notes or own fields (`measureEvery`): there a
 * long name keeps clear of its producer line and stays on one page, with a text
 * under it or without. Else every line is measured: `before` stands left of the name, or
 * above it when it is too long for that, and each text in `below` follows the
 * producer line, wrapped. The texts in `below` share MAX_BELOW_LINES, at least
 * one line each. `before` and `below` are lines to print: [{ text, y }].
 */
function entryLayout(doc, wine, { contentWidth, fontBold, fontItalic, lang, measureEvery }) {
  const details = entryDetails(wine, lang);
  const width = contentWidth - ENTRY_INDENT;
  const nameColumn = width - PRICE_COLUMN;
  const box = { details, width, nameX: 0, nameY: 0, nameWidth: nameColumn, detailsY: 13, before: [], below: [], height: details ? 26 : 15 };
  if (!measureEvery && !wine.fieldsBefore && !wine.fieldsBelow) return box;

  doc.font(fontBold).fontSize(9.5);
  if (wine.fieldsBefore) {
    const text = pdfText(wine.fieldsBefore.join(' · '));
    const textWidth = doc.widthOfString(text);
    if (textWidth <= nameColumn * 0.4) {
      box.before.push({ text, y: 0 });
      box.nameX = textWidth + 8;
      box.nameWidth = nameColumn - box.nameX;
    } else {
      const lineHeight = doc.currentLineHeight(true);
      box.before = wrapLines(doc, text, nameColumn, MAX_BEFORE_LINES).map((line, i) => ({ text: line, y: i * lineHeight }));
      box.nameY = box.before.length * lineHeight;
    }
  }
  let y = box.nameY + doc.heightOfString(entryName(wine), { width: box.nameWidth }) + 2;

  doc.font(fontItalic).fontSize(8);
  box.detailsY = y;
  if (details) y += doc.heightOfString(details, { width }) + 1;
  const lineHeight = doc.currentLineHeight(true);
  const texts = wine.fieldsBelow || [];
  texts.forEach((text, i) => {
    const toFollow = texts.length - 1 - i;
    for (const line of wrapLines(doc, pdfText(text), width, MAX_BELOW_LINES - box.below.length - toFollow)) {
      box.below.push({ text: line, y });
      y += lineHeight;
    }
    y += 1;
  });
  // The lines of these texts stand as close as those of the entry itself: a
  // little more room under them shows where the next wine begins.
  box.height = y + (box.below.length ? 7 : 3);
  return box;
}

/** "CHF 16", "zł 160", "Fr. 16" but "$16": a space after a symbol ending in a letter (any script) or a dot, none after a sign. */
function priceWithSymbol(symbol, amount) {
  const sep = /[\p{L}.]$/u.test(symbol) ? ' ' : '';
  return `${symbol}${sep}${amount}`;
}

// Server-generated logo URLs are always `wine-list-logos/<uuid>.<ext>` — anything
// else (in particular anything with path separators or dots beyond the extension)
// is rejected before it reaches path.join, as defense in depth against traversal.
const LOGO_URL_PATTERN = /^wine-list-logos\/[a-f0-9-]+\.(jpg|png|webp)$/;

function renderHeader(doc, branding, scheme, fontBold, fontItalic, contentWidth, margin, qrBuffer) {
  // Logo
  if (branding.logoUrl && LOGO_URL_PATTERN.test(branding.logoUrl)) {
    try {
      const logoPath = path.join('/app/uploads', branding.logoUrl);
      if (fs.existsSync(logoPath)) {
        doc.image(logoPath, (doc.page.width - 80) / 2, margin, { fit: [80, 80] });
        doc.y = margin + 85;
      }
    } catch (e) {
      // Skip logo if invalid
    }
  }

  // Restaurant name
  if (branding.restaurantName) {
    doc.font(fontBold).fontSize(22).fillColor(scheme.heading);
    doc.text(branding.restaurantName, margin, doc.y, { width: contentWidth, align: 'center' });
  }

  // Tagline
  if (branding.tagline) {
    doc.moveDown(0.1);
    doc.font(fontItalic).fontSize(10).fillColor(scheme.subheading);
    doc.text(branding.tagline, { width: contentWidth, align: 'center' });
  }

  // QR code — top-right corner
  const qrSize = 50;
  if (qrBuffer) {
    const qrX = margin + contentWidth - qrSize;
    const qrY = margin;
    doc.image(qrBuffer, qrX, qrY, { width: qrSize, height: qrSize });
  }

  // Decorative line — below the QR code, never through it
  doc.moveDown(0.5);
  if (qrBuffer) doc.y = Math.max(doc.y, margin + qrSize + 8);
  doc.moveTo(margin, doc.y).lineTo(margin + contentWidth, doc.y)
    .strokeColor(scheme.accent).lineWidth(1).stroke();
  doc.moveDown(0.3);
}

/** Print one entry at doc.y and move past it. `box` is entryLayout's answer for the same wine and style. */
function renderWineEntry(doc, wine, box, style) {
  const { margin, contentWidth, font, fontBold, fontItalic, scheme, currencySymbol, glassLabel, hidePrices } = style;
  const indent = margin + ENTRY_INDENT;
  const priceColWidth = PRICE_COLUMN;
  const displayName = entryName(wine);

  const top = doc.y;
  const y = top + box.nameY;

  if (box.before.length) doc.font(fontBold).fontSize(9.5).fillColor(scheme.accent);
  for (const line of box.before) doc.text(line.text, indent, top + line.y, { lineBreak: false });

  doc.font(fontBold).fontSize(9.5).fillColor(scheme.text);
  doc.text(displayName, indent + box.nameX, y, { width: box.nameWidth, lineBreak: false });

  // A wine can be glass-only (no bottle price known) — render whichever
  // prices exist rather than gating the glass price on the bottle price.
  // With prices hidden, a by-the-glass wine still says so, without a figure.
  const priceParts = [];
  if (hidePrices) {
    if (wine.byGlass) priceParts.push(glassLabel);
  } else {
    if (wine.price != null) priceParts.push(priceWithSymbol(currencySymbol, wine.price.toFixed(0)));
    if (wine.glassPrice != null) priceParts.push(`${priceWithSymbol(currencySymbol, wine.glassPrice.toFixed(0))} ${glassLabel}`);
  }
  const priceText = priceParts.join(' / ');
  if (priceText) {
    doc.font(font).fontSize(9.5).fillColor(scheme.text);
    doc.text(priceText, margin + contentWidth - priceColWidth, y, {
      width: priceColWidth, align: 'right', lineBreak: false,
    });

    const nameW = Math.min(doc.widthOfString(displayName, { font: fontBold, fontSize: 9.5 }), box.nameWidth);
    const dotsStart = indent + box.nameX + nameW + 4;
    const dotsEnd = margin + contentWidth - priceColWidth - 4;
    if (dotsEnd > dotsStart + 8) {
      doc.font(font).fontSize(7).fillColor(scheme.line);
      let dx = dotsStart;
      const dotY = y + 2;
      while (dx < dotsEnd) {
        doc.text('.', dx, dotY, { lineBreak: false });
        dx += 3.5;
      }
    }
  }

  if (box.details || box.below.length) doc.font(fontItalic).fontSize(8).fillColor(scheme.subheading);
  if (box.details) doc.text(box.details, indent, top + box.detailsY, { width: box.width, lineBreak: false });
  for (const line of box.below) doc.text(line.text, indent, top + line.y, { lineBreak: false });

  doc.y = top + box.height;
}

module.exports = {
  generateWineListPdf, refuseWhenPdfLineIsFull, buildSections, resolveEntry, groupingLevels, priceWithSymbol,
  LEVEL_FIELDS, MAX_LEVELS, LAST_BOTTLE_LABEL, BOTTLE_COUNT_LABEL, bottleCountText,
};
