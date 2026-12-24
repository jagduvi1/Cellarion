import { GLASS_LABEL, LAST_BOTTLE_LABEL, bottleCountText } from '../utils/wineListSections';
import './WineListMenu.css';
import { DOT } from '../utils/dot';

// Same palettes as the PDF generator (backend/src/services/wineListPdf.js)
const COLOR_SCHEMES = {
  classic:  { heading: '#2c1810', subheading: '#5c3a2e', text: '#333333', accent: '#8b0000', line: '#cccccc', bg: '#fdfbf7' },
  modern:   { heading: '#1a1a2e', subheading: '#16213e', text: '#2d2d2d', accent: '#0f3460', line: '#e0e0e0', bg: '#ffffff' },
  elegant:  { heading: '#2c2c2c', subheading: '#555555', text: '#444444', accent: '#8b6914', line: '#d4c5a9', bg: '#fbf9f4' },
  minimal:  { heading: '#000000', subheading: '#666666', text: '#333333', accent: '#999999', line: '#eeeeee', bg: '#ffffff' },
};

// Heading depth → element. Level 0 is a section; 1 and 2 are the nested
// auto-grouping headings (type › country › region).
const HEADINGS = ['h2', 'h3', 'h4'];

/**
 * Restaurant-facing wine list rendering — shared by the public /menu/:token
 * page and the editor's live preview tab.
 *
 * A wine's `fieldsBefore` and `fieldsBelow` are the owner's own data fields the
 * list shows, already printed in the list's language, and last below the note
 * on its bottles when the list shows notes: put there by the server for the
 * public page, by utils/wineListSections for the preview.
 */
function WineListMenu({ branding = {}, layout = {}, language = 'en', sections = [], logoSrc = null }) {
  const scheme = COLOR_SCHEMES[layout.colorScheme] || COLOR_SCHEMES.classic;
  const currencySymbol = layout.currencySymbol || '$';
  const hidePrices = !!layout.hidePrices;
  const glassLabel = GLASS_LABEL[language] || GLASS_LABEL.en;
  const lastBottleLabel = LAST_BOTTLE_LABEL[language] || LAST_BOTTLE_LABEL.en;
  const fontFamily = layout.fontFamily === 'sans-serif'
    ? "'Helvetica Neue', Helvetica, Arial, sans-serif"
    : "Georgia, 'Times New Roman', serif";

  const style = {
    '--wlm-heading': scheme.heading,
    '--wlm-subheading': scheme.subheading,
    '--wlm-text': scheme.text,
    '--wlm-accent': scheme.accent,
    '--wlm-line': scheme.line,
    '--wlm-bg': scheme.bg,
    fontFamily,
  };

  // A wine can be glass-only (no bottle price) — render whichever prices
  // exist. With prices hidden, a by-the-glass wine still says so.
  const renderPrice = (wine) => {
    if (hidePrices) return wine.byGlass ? glassLabel : null;
    // "CHF 16", "zł 160", "Fr. 16" but "$16": a space after a symbol ending in a letter (any script) or a dot
    const sym = /[\p{L}.]$/u.test(currencySymbol) ? `${currencySymbol} ` : currencySymbol;
    const parts = [];
    if (wine.price != null) parts.push(`${sym}${Math.round(wine.price)}`);
    if (wine.glassPrice != null) parts.push(`${sym}${Math.round(wine.glassPrice)} ${glassLabel}`);
    return parts.length ? parts.join(' / ') : null;
  };

  return (
    <div className="wlm" style={style}>
      <header className="wlm-header">
        {logoSrc && <img src={logoSrc} alt="" className="wlm-logo" />}
        {branding.restaurantName && <h1 className="wlm-restaurant">{branding.restaurantName}</h1>}
        {branding.tagline && <p className="wlm-tagline">{branding.tagline}</p>}
        <div className="wlm-rule" />
      </header>

      {sections.map((section, i) => {
        const level = Math.min(section.level || 0, HEADINGS.length - 1);
        const Heading = HEADINGS[level];
        return (
          <section key={i} className={`wlm-section wlm-level-${level}`}>
            <Heading className={level === 0 ? 'wlm-section-title' : `wlm-sub-title wlm-sub-title-${level}`}>
              {section.title}
            </Heading>
            {section.wines.length > 0 && (
              <ul className="wlm-wines">
                {section.wines.map((wine, j) => {
                  const sizeSuffix = wine.bottleSize && wine.bottleSize !== '750ml' ? ` (${wine.bottleSize})` : '';
                  const grapes = (wine.grapes || []).slice(0, 3).join(', ');
                  const producerRegion = [wine.producer, wine.region].filter(Boolean).join(' — ');
                  // The count is present only when the list shows it.
                  const count = wine.bottleCount != null ? bottleCountText(wine.bottleCount, language) : '';
                  const details = [producerRegion, grapes, count].filter(Boolean).join(DOT);
                  const priceText = renderPrice(wine);
                  return (
                    <li key={wine.key || j} className="wlm-wine">
                      <div className={`wlm-wine-row${wine.fieldsBefore ? ' wlm-wine-row-fields' : ''}`}>
                        <span className="wlm-wine-name">
                          {wine.fieldsBefore && <><span className="wlm-wine-before">{wine.fieldsBefore.join(DOT)}</span>{' '}</>}
                          {wine.name}, {wine.vintage || 'NV'}{sizeSuffix}
                          {wine.lastBottle && <span className="wlm-last-bottle">{lastBottleLabel}</span>}
                        </span>
                        <span className="wlm-wine-dots" aria-hidden="true" />
                        {priceText && <span className="wlm-wine-price">{priceText}</span>}
                      </div>
                      {details && <div className="wlm-wine-details">{details}</div>}
                      {(wine.fieldsBelow || []).map((text, k) => <div key={k} className="wlm-wine-details">{text}</div>)}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}

      {branding.footerText && <footer className="wlm-footer">{branding.footerText}</footer>}
    </div>
  );
}

export default WineListMenu;
