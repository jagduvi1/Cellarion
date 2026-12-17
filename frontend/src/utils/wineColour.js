/**
 * A wine's COLOUR, kept apart from its TYPE. Mirrors
 * backend/src/utils/wineColour.js.
 *
 * `wine.type` is one value, and three of its values — sparkling, dessert,
 * fortified — are styles that say nothing about colour. `wine.colour` records
 * it for exactly those three (a Trento DOC rosé is type 'sparkling', colour
 * 'rosé'); for red/white/rosé the type already is the colour and the field is
 * null.
 */

export const WINE_COLOURS = ['red', 'white', 'rosé'];
export const STYLE_TYPES = ['sparkling', 'dessert', 'fortified'];

export const isStyleType = (type) => STYLE_TYPES.includes(type);

/** The colour recorded for a style-typed wine, or null. */
export function recordedColour(wine) {
  if (!wine || !isStyleType(wine.type)) return null;
  return WINE_COLOURS.includes(wine.colour) ? wine.colour : null;
}

/**
 * The key every SWATCH is drawn with — bottle placeholders, type pills, rack
 * slots, 3D bottles, list dots. The wine's type, except that a sparkling rosé
 * or sparkling red takes its colour: the sparkling swatch is what a white
 * sparkling wine looks like, and drawing a rosé that way would be wrong.
 * Dessert and fortified keep their own swatches — those
 * already read as the style — and show their colour in the label instead.
 *
 * `fallback` is what the caller drew for an untyped wine before this helper
 * (racks default to 'red', pills to nothing), so no untyped swatch changes.
 */
export function swatchType(wine, fallback = null) {
  if (!wine) return fallback;
  // A drink that is not wine (the Other category) draws its own neutral swatch,
  // whatever type it was typed with before it was moved.
  if (wine.nonWine === true) return 'other';
  const colour = recordedColour(wine);
  if (wine.type === 'sparkling' && (colour === 'rosé' || colour === 'red')) return colour;
  return wine.type || fallback;
}

const CAP = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// English fallbacks for the combined labels (the t() default, like every other
// call site in the app). One whole phrase per combination, so each language
// can order the words its own way ("Mousserande rosé", "Rosé effervescent").
const COMBINED_FALLBACK = {
  sparkling: { red: 'Sparkling red', white: 'Sparkling white', 'rosé': 'Sparkling rosé' },
  dessert: { red: 'Red dessert wine', white: 'White dessert wine', 'rosé': 'Rosé dessert wine' },
  fortified: { red: 'Red fortified wine', white: 'White fortified wine', 'rosé': 'Rosé fortified wine' },
};

/**
 * The type as a reader should see it: "Sparkling rosé" when a colour is
 * recorded, otherwise the plain translated type. Null for an untyped wine.
 */
export function wineTypeLabel(wine, t) {
  if (wine?.nonWine === true) return t('statistics.typeLabels.other', 'Other');
  const type = wine?.type;
  if (!type) return null;
  const colour = recordedColour(wine);
  if (colour) {
    return t(`wineColour.combined.${type}.${colour}`, COMBINED_FALLBACK[type][colour]);
  }
  return t(`statistics.typeLabels.${type}`, CAP(type));
}

/** A colour on its own ("Rosé"), for pickers — reuses the type labels. */
export const colourLabel = (colour, t) => t(`statistics.typeLabels.${colour}`, CAP(colour));

/**
 * The strong colour of each wine type, per theme: the same values as the
 * --wine-<type>-strong tokens in index.css (wineColour.test.js checks that
 * they match). For views drawn in JavaScript, where a CSS variable can't
 * reach: the racks, the shelf view, the print map, the rack lens legend and
 * the 3D room.
 */
export const WINE_TYPE_STRONG = {
  light: {
    red: '#911e33', white: '#d9b156', 'rosé': '#e46f8f',
    sparkling: '#4087de', dessert: '#a17000', fortified: '#573898',
    other: '#9A9A9A', // not wine: unchanged grey
  },
  dark: {
    red: '#a2274f', white: '#b09f47', 'rosé': '#ce84a7',
    sparkling: '#4893ef', dessert: '#a6610d', fortified: '#755ca6',
    other: '#9A9A9A',
  },
};

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
const luminance = (hex) => {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const LABEL_LIGHT = '#ffffff';
const LABEL_DARK = '#2B2B2B';

/**
 * A slot's colours in the racks: the strong fill, an outline a quarter
 * darker, and whichever label colour reads better on the fill. The racks sit
 * on wood and the print map on paper, which keep their colour in dark theme,
 * so they always use the light set.
 */
export const RACK_COLOURS = Object.fromEntries(
  Object.entries(WINE_TYPE_STRONG.light).map(([type, fill]) => [type, {
    fill,
    stroke: toHex(channels(fill).map((c) => c * 0.75)),
    text: contrast(fill, LABEL_LIGHT) >= contrast(fill, LABEL_DARK) ? LABEL_LIGHT : LABEL_DARK,
  }]),
);
