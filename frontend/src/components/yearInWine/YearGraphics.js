import { useId } from 'react';
import { TYPE_COLORS } from '../charts/chartHelpers';
import { WINE_TYPE_STRONG } from '../../utils/wineColour';
import { appLocale } from '../../utils/appLocale';
import { convertRating } from '../../utils/ratingUtils';
import { GLASS, glassHalfWidth, glassLayers, monthPeak, wallPlan } from '../../utils/yearInWine';

// The drawings on the cards of Your year in wine (components/yearInWine/
// YearCard, YearShareCard). Plain SVG and CSS: they take their colours from
// the card they sit on (--yiw-ink, --yiw-accent, --yiw-soft in
// pages/YearInWine.css) and scale with it. Each is decoration next to the
// same figures in words, so each is hidden from a screen reader.

const BOTTLE = 'M4.5 0h3v8c0 2 3.5 3 3.5 7v15a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V15c0-4 3.5-5 3.5-7z';
const STAR = 'M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z';

/**
 * The colour a wine type has on the Statistics page, so the glass reads like
 * its charts. A literal value, not the CSS token: the copy that becomes the
 * shared image has no stylesheet.
 */
export const typeColor = (type) => WINE_TYPE_STRONG.light[type] || TYPE_COLORS.unknown;

// Up to this many bottles the wall draws them larger.
const FEW_BOTTLES = 24;

/**
 * One drawn bottle per bottle opened (or per few, in a big year). How each
 * left the cellar (`is-drank`, `is-gifted`, `is-sold`, `is-other`) is a colour
 * of the card, the same one its line in the list under the wall has.
 */
export function BottleWall({ opened }) {
  const { bottles } = wallPlan(opened);
  return (
    <div className={`yiw-wall${bottles.length <= FEW_BOTTLES ? ' is-few' : ''}`} aria-hidden="true">
      {bottles.map((kind, i) => (
        <svg key={i} className={`yiw-bottle is-${kind}`} viewBox="0 0 12 32" style={{ '--i': i }}>
          <path d={BOTTLE} />
        </svg>
      ))}
    </div>
  );
}

// The inside of the glass as a closed outline, from utils/yearInWine's profile.
function bowlPath() {
  const { cx, rimY, bottomY } = GLASS;
  const left = [];
  const right = [];
  for (let y = rimY; y <= bottomY; y += 2) {
    const half = glassHalfWidth(y);
    left.push(`${(cx - half).toFixed(1)} ${y}`);
    right.unshift(`${(cx + half).toFixed(1)} ${y}`);
  }
  return `M${left.join('L')}L${cx} ${bottomY}L${right.join('L')}`;
}
const BOWL = bowlPath();

const GLASS_LINE = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.5, strokeLinecap: 'round', strokeLinejoin: 'round' };

/**
 * A wine glass filled in layers, one per wine type drunk, each as large as
 * its share of the bottles. Every shape carries its colours as attributes,
 * the glass itself in the card's text colour: the picture to share
 * (YearShareCard) is copied without the page's stylesheet, where a shape that
 * took its fill from a class comes out black.
 */
export function TypeGlass({ byType }) {
  const clip = useId();
  const { cx, bottomY } = GLASS;
  return (
    <svg className="yiw-glass" viewBox="0 0 120 160" aria-hidden="true">
      <defs>
        <clipPath id={clip}><path d={`${BOWL}Z`} /></clipPath>
      </defs>
      <path d={`${BOWL}Z`} fill="currentColor" fillOpacity="0.16" />
      <g clipPath={`url(#${clip})`}>
        <g className="yiw-glass-wine">
          {glassLayers(byType).map((layer) => (
            <rect key={layer.type} x="0" width="120" y={layer.top} height={layer.bottom - layer.top + 0.5} fill={typeColor(layer.type)} />
          ))}
        </g>
      </g>
      <path d={BOWL} {...GLASS_LINE} />
      <path d={`M${cx} ${bottomY}V148M${cx - 24} 150H${cx + 24}`} {...GLASS_LINE} />
    </svg>
  );
}

const monthName = (month, width) => new Intl.DateTimeFormat(appLocale(), { month: width, timeZone: 'UTC' })
  .format(new Date(Date.UTC(2024, month, 15)));

/** The name of a month (0-11) in the reader's language. */
export const longMonth = (month) => monthName(month, 'long');

/** Twelve bars, January first: the bottles drunk each month, the biggest month marked. */
export function MonthBars({ byMonth, compact = false }) {
  const peak = monthPeak(byMonth);
  const max = peak == null ? 0 : byMonth[peak];
  return (
    <ol className={`yiw-months${compact ? ' is-compact' : ''}`} aria-hidden="true">
      {(byMonth || []).map((count, month) => (
        <li key={month} className={month === peak ? 'is-peak' : undefined}>
          {!compact && <span className="yiw-month-count">{month === peak ? count : ''}</span>}
          <span className="yiw-month-bar" style={{ '--h': `${max ? (count / max) * 100 : 0}%`, '--i': month }} />
          <span className="yiw-month-name">{monthName(month, 'narrow')}</span>
        </li>
      ))}
    </ol>
  );
}

/** A short ranking as bars: `items` = [{ name, count }], most first; `nameOf` words a name for the reader. */
export function TopBars({ items, nameOf = (item) => item.name }) {
  const max = Math.max(1, ...items.map((item) => item.count));
  return (
    <ol className="yiw-topbars">
      {items.map((item, i) => (
        <li key={item.name}>
          <span className="yiw-topbar-name">{nameOf(item)}</span>
          <span className="yiw-topbar-count">{item.count}</span>
          <span className="yiw-topbar-track" aria-hidden="true">
            <span className="yiw-topbar-fill" style={{ '--w': `${(item.count / max) * 100}%`, '--i': i }} />
          </span>
        </li>
      ))}
    </ol>
  );
}

const FIVE = [0, 1, 2, 3, 4];
function StarRow({ className }) {
  return (
    <span className={className}>
      {FIVE.map((i) => <svg key={i} viewBox="0 0 24 24"><path d={STAR} /></svg>)}
    </span>
  );
}

/** A rating on any of the three scales as stars out of five, for `Stars`. */
export const starsOf = (rating, scale) => convertRating(rating, scale, '5') ?? 0;

/** Five stars filled up to `value` (0-5, fractions drawn). */
export function Stars({ value }) {
  const share = Math.max(0, Math.min(1, value / 5));
  return (
    <span className="yiw-stars" aria-hidden="true">
      <StarRow className="yiw-stars-base" />
      <span className="yiw-stars-fill" style={{ '--w': `${share * 100}%` }}><StarRow className="yiw-stars-row" /></span>
    </span>
  );
}

// The ring's line: its radius and its thickness (`stroke-width` in pages/YearInWine.css).
const RING = { r: 50, width: 12 };
const RING_LENGTH = 2 * Math.PI * RING.r;

/** A ring filled to `percent`, with what the card puts in its middle. */
export function Ring({ percent, children }) {
  const share = Math.max(0, Math.min(100, percent)) / 100;
  // A round end reaches half the line's thickness past the dash on each side.
  // The dash is that much shorter, so the arc with its ends is the share and
  // only a full ring closes.
  const dash = Math.max(0, share * RING_LENGTH - RING.width);
  return (
    <div className="yiw-ring">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <circle className="yiw-ring-track" cx="60" cy="60" r={RING.r} />
        {share > 0 && <circle className="yiw-ring-value" cx="60" cy="60" r={RING.r} style={{ '--dash': dash.toFixed(1) }} />}
      </svg>
      <div className="yiw-ring-middle">{children}</div>
    </div>
  );
}

/** A line between two years: from the vintage to the year it was opened. */
export function Track({ from, to }) {
  return (
    <div className="yiw-track" aria-hidden="true">
      <span className="yiw-track-end">{from}</span>
      <span className="yiw-track-line" />
      <span className="yiw-track-end">{to}</span>
    </div>
  );
}

// Where each piece of confetti falls from, how late, and which of the card's colours it has.
const CONFETTI = [
  [6, 0, 0], [14, 5, 1], [22, 2, 2], [31, 7, 0], [39, 1, 1], [47, 4, 2], [55, 8, 0], [63, 3, 1],
  [71, 6, 2], [79, 0, 0], [87, 5, 1], [94, 2, 2], [18, 9, 1], [51, 10, 2], [67, 11, 0], [83, 9, 1],
];

/** A few pieces of confetti for the closing card. */
export function Confetti() {
  return (
    <div className="yiw-confetti" aria-hidden="true">
      {CONFETTI.map(([x, delay, colour], i) => (
        <span key={i} className={`is-c${colour}`} style={{ '--x': `${x}%`, '--i': delay }} />
      ))}
    </div>
  );
}

/** A few bottles lying end to end, running off the edge of the card: the line goes on. */
export function BottleLine({ bottles }) {
  const drawn = Math.max(1, Math.min(14, bottles));
  return (
    <div className="yiw-line" aria-hidden="true">
      {Array.from({ length: drawn }, (_, i) => (
        <svg key={i} className="yiw-line-bottle" viewBox="0 0 32 12" style={{ '--i': i }}>
          <path d={BOTTLE} transform="translate(32 0) rotate(90)" />
        </svg>
      ))}
    </div>
  );
}

// Where each bubble sits, how large it is and how late it starts to rise.
const BUBBLES = [
  [8, 14, 0], [17, 8, 5], [26, 20, 2], [35, 10, 8], [44, 16, 1], [52, 7, 6], [61, 22, 3], [69, 11, 9],
  [77, 15, 4], [85, 9, 7], [92, 18, 10], [22, 6, 11], [57, 12, 12], [73, 7, 13],
  [13, 12, 3.5], [40, 9, 13.5], [65, 14, 6.5], [88, 7, 1.5], [31, 17, 10.5], [96, 10, 4.5],
];

/** Bubbles rising behind the text of the sparkling card. */
export function Bubbles() {
  return (
    <div className="yiw-bubbles" aria-hidden="true">
      {BUBBLES.map(([x, size, delay], i) => (
        <span key={i} style={{ '--x': `${x}%`, '--s': `${size}px`, '--i': delay }} />
      ))}
    </div>
  );
}

// The picture of each thing the bottles are compared with (utils/yearInWine
// LENGTHS and WEIGHTS name them). Emoji: each device draws its own.
const THINGS = {
  bicycle: '\u{1F6B2}', car: '\u{1F697}', bus: '\u{1F68C}', bowlingLane: '\u{1F3B3}', blueWhale: '\u{1F40B}',
  pool: '\u{1F3CA}', jumboJet: '\u2708\uFE0F', footballPitch: '\u26BD',
  watermelon: '\u{1F349}', dog: '\u{1F415}', panda: '\u{1F43C}', piano: '\u{1F3B9}', bear: '\u{1F43B}', horse: '\u{1F40E}',
};

/** The thing a figure is compared with, as a large picture beside the words that name it. */
export function Thing({ name }) {
  return <span className="yiw-thing" aria-hidden="true">{THINGS[name]}</span>;
}
