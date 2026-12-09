import { lazy, Suspense, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatRating } from '../../utils/ratingUtils';
import { formatVintage } from '../../utils/vintage';
import { taxonomyName } from '../../utils/taxonomyName';
import { fmt, fmtCurrency } from '../charts/chartHelpers';
import { formatNumber } from '../../utils/appLocale';
import {
  bubblesOf, glassLayers, inWindowPercent, lengthOf, mapCountries, monthPeak, timeTravel, waitUnit, wallPlan, weightOf,
} from '../../utils/yearInWine';
import useCountUp from '../../hooks/useCountUp';
import {
  BottleLine, BottleWall, Bubbles, Confetti, MonthBars, Ring, Stars, Thing, TopBars, Track, TypeGlass, longMonth, starsOf, typeColor,
} from './YearGraphics';

// The map and its data weigh more than the rest of the page together, and
// most years have no map card: they are fetched when a year has one (the page
// calls loadWorldMap as soon as it knows), so the run-through reaches the card
// with the map there. A drawing that could not be fetched leaves its place
// empty: the words under it name the same countries.
const mapPlace = <div className="yiw-world" aria-hidden="true" />;
const NO_MAP = { default: () => mapPlace };
// One fetch for the whole visit, shared by the page's early call and the card.
// A failed fetch can also answer with nothing instead of an error (index.js
// reloads the app once for a missing code file and cancels the error), and a
// second try later in the run-through would reload the page mid-way.
let worldMap = null;
export const loadWorldMap = () => {
  if (!worldMap) worldMap = import('./YearWorldMap').then((mod) => mod || NO_MAP, () => NO_MAP);
  return worldMap;
};
const YearWorldMap = lazy(loadWorldMap);

// In the run-through a tap moves on, so a finger tapping through the cards
// can land on the cost card's buttons the moment it arrives. An answer counts
// once the card has been there this long.
export const MONEY_ANSWER_AFTER_MS = 600;

// One card of the year (pages/YearInWine): the same card in the run-through
// and on the full page, each with its own drawing (YearGraphics). `links`
// makes a wine open its bottle page (the run-through moves on with a tap
// instead); `animate` counts the big figures up (the run-through only).

function Wine({ bottle, links }) {
  const { t } = useTranslation();
  const meta = [bottle.producer, formatVintage(bottle.vintage, t)].filter(Boolean).join(' · ');
  const name = links && bottle.cellarId
    ? <Link to={`/cellars/${bottle.cellarId}/bottles/${bottle.id}`}>{bottle.name}</Link>
    : bottle.name;
  return (
    <p className="yiw-wine">
      <span className="yiw-wine-name">{name}</span>
      {meta && <span className="yiw-wine-meta">{meta}</span>}
    </p>
  );
}

// A figure that counts up does so for the eye. A screen reader gets the final
// figure, once: the card sits in a live region, which would read every step.
function Counted({ shown, final, counting }) {
  if (!counting) return final;
  return (
    <>
      <span aria-hidden="true">{shown}</span>
      <span className="yiw-sr">{final}</span>
    </>
  );
}

function Count({ value, animate }) {
  const counted = useCountUp(value, animate);
  return <Counted shown={fmt(counted)} final={fmt(value)} counting={animate} />;
}

// A length or a weight with its unit, as the reader's language writes it. A
// small one keeps a decimal and stands still; a large one counts up.
function Measure({ value, unit, animate }) {
  const small = value < 10;
  const counted = useCountUp(Math.round(value), animate && !small);
  const write = (n) => formatNumber(n, { style: 'unit', unit, maximumFractionDigits: small ? 1 : 0 });
  return <Counted shown={write(small ? value : counted)} final={write(small ? value : Math.round(value))} counting={animate && !small} />;
}

function Big({ children, label, small = false }) {
  return (
    <p className={`yiw-big${small ? ' is-small' : ''}`}>
      <span className="yiw-big-number">{children}</span>
      {label && <span className="yiw-big-label">{label}</span>}
    </p>
  );
}

// The colour key of a list line: a wine type's own colour, or the card's
// colour for a way a bottle left the cellar (`kind`, as on the wall).
function Swatch({ color, kind }) {
  return <span className={`yiw-swatch${kind ? ` is-${kind}` : ''}`} style={color ? { background: color } : undefined} aria-hidden="true" />;
}

function Priced({ figure }) {
  const { t } = useTranslation();
  if (!figure || figure.priced === figure.of) return null;
  return <span className="yiw-priced">{t('yearInWine.money.basedOn', { priced: figure.priced, of: figure.of })}</span>;
}

function MoneyRow({ label, figure, max, currency, children }) {
  return (
    <div className="yiw-moneyrow">
      <dt>{label}</dt>
      <dd>
        <span className="yiw-money-amount">{fmtCurrency(figure.amount, currency)}</span> <Priced figure={figure} />
        <span className="yiw-money-track" aria-hidden="true">
          <span className="yiw-money-fill" style={{ '--w': `${max > 0 ? (figure.amount / max) * 100 : 0}%` }} />
        </span>
        {children}
      </dd>
    </div>
  );
}

/**
 * The money card starts covered on every visit: "Show me" or "I'd rather not
 * know". `money` is 'covered', 'shown' or 'declined'. `guarded` (the
 * run-through) makes its buttons answer only after MONEY_ANSWER_AFTER_MS.
 */
function MoneyCard({ y, money, onReveal, onDecline, guarded = false }) {
  const { t } = useTranslation();
  const armed = useRef(!guarded);
  useEffect(() => {
    if (armed.current) return undefined;
    const timer = setTimeout(() => { armed.current = true; }, MONEY_ANSWER_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  const answer = (act) => () => { if (armed.current) act(); };
  if (money !== 'shown') {
    return (
      <>
        <h2 className="yiw-heading">{t('yearInWine.money.title')}</h2>
        {/* Bars with nothing behind them: the figures are not on the page until asked for. */}
        <div className="yiw-veil" aria-hidden="true"><span /><span /><span /></div>
        {money === 'covered' ? (
          <>
            <p className="yiw-lead">{t('yearInWine.money.dare')}</p>
            <div className="yiw-choice">
              <button type="button" className="btn btn-primary" onClick={answer(onReveal)}>{t('yearInWine.money.show')}</button>
              <button type="button" className="btn btn-secondary" onClick={answer(onDecline)}>{t('yearInWine.money.decline')}</button>
            </div>
          </>
        ) : (
          <>
            <p className="yiw-lead">{t('yearInWine.money.declined')}</p>
            <div className="yiw-choice">
              <button type="button" className="btn btn-small btn-secondary" onClick={answer(onReveal)}>{t('yearInWine.money.changedMind')}</button>
            </div>
          </>
        )}
      </>
    );
  }
  const { spent, drank, gifted, priciest } = y.money;
  const cur = y.currency;
  const max = Math.max(spent.amount, drank.amount, gifted.amount);
  return (
    <>
      <h2 className="yiw-heading">{t('yearInWine.money.title')}</h2>
      <dl className="yiw-money">
        {spent.priced > 0 && <MoneyRow label={t('yearInWine.money.spent')} figure={spent} max={max} currency={cur} />}
        {drank.priced > 0 && (
          <MoneyRow label={t('yearInWine.money.drank')} figure={drank} max={max} currency={cur}>
            <span className="yiw-sub">
              {t('yearInWine.money.perBottle', { amount: fmtCurrency(drank.perBottle, cur) })}
              {drank.perGlass != null && ` · ${t('yearInWine.money.perGlass', { amount: fmtCurrency(drank.perGlass, cur) })}`}
            </span>
          </MoneyRow>
        )}
        {gifted.priced > 0 && <MoneyRow label={t('yearInWine.money.gifted')} figure={gifted} max={max} currency={cur} />}
      </dl>
      {priciest && (
        <p className="yiw-sub">
          {t('yearInWine.money.priciest', { name: priciest.bottle.name, price: fmtCurrency(priciest.price, cur) })}
        </p>
      )}
    </>
  );
}

export default function YearCard({ id, y, names, links = false, animate = false, money = 'covered', onReveal, onDecline }) {
  const { t } = useTranslation();
  switch (id) {
    case 'intro':
      return (
        <>
          <p className="yiw-kicker">{t('yearInWine.title')}</p>
          <h2 className="yiw-year">{y.year}</h2>
          <p className="yiw-lead">
            {y.joinedThisYear ? t('yearInWine.intro.firstYear') : t('yearInWine.intro.lead')}
          </p>
        </>
      );
    case 'opened': {
      const { opened, added } = y;
      const { each } = wallPlan(opened);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.opened.title')}</h2>
          <Big label={t('yearInWine.opened.drank', { count: opened.drank })}><Count value={opened.drank} animate={animate} /></Big>
          <BottleWall opened={opened} />
          {each > 1 && <p className="yiw-sub">{t('yearInWine.opened.each', { n: each })}</p>}
          {opened.total > opened.drank && (
            <ul className="yiw-list yiw-list-key">
              {opened.gifted > 0 && <li><Swatch kind="gifted" />{t('yearInWine.opened.gifted', { count: opened.gifted })}</li>}
              {opened.sold > 0 && <li><Swatch kind="sold" />{t('yearInWine.opened.sold', { count: opened.sold })}</li>}
              {opened.other > 0 && <li><Swatch kind="other" />{t('yearInWine.opened.other', { count: opened.other })}</li>}
            </ul>
          )}
          <ul className="yiw-list">
            <li>{t('yearInWine.opened.added', { count: added.total })}</li>
            <li>
              {added.net > 0 ? t('yearInWine.opened.grew', { count: added.net })
                : added.net < 0 ? t('yearInWine.opened.shrank', { count: -added.net })
                  : t('yearInWine.opened.same')}
            </li>
          </ul>
        </>
      );
    }
    case 'length': {
      const { metres, than } = lengthOf(y.opened.drank);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.length.title')}</h2>
          <Big label={t('yearInWine.length.lead', { count: y.opened.drank })}><Measure value={metres} unit="meter" animate={animate} /></Big>
          <BottleLine bottles={y.opened.drank} />
          {than && <p className="yiw-than"><Thing name={than} />{t(`yearInWine.length.than.${than}`)}</p>}
        </>
      );
    }
    case 'bubbles': {
      const { bottles, bubbles } = bubblesOf(y.drankByType);
      return (
        <>
          <Bubbles />
          <h2 className="yiw-heading">{t('yearInWine.bubbles.title')}</h2>
          <Big label={t('yearInWine.bubbles.lead', { count: bottles })}>
            {formatNumber(bubbles, { notation: 'compact', compactDisplay: 'long', maximumSignificantDigits: 2 })}
          </Big>
          <p className="yiw-sub">{t('yearInWine.bubbles.note')}</p>
        </>
      );
    }
    case 'world': {
      const countries = mapCountries(y.drankByCountry);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.world.title')}</h2>
          <Suspense fallback={mapPlace}>
            <YearWorldMap codes={countries.map((country) => country.code)} />
          </Suspense>
          <p className="yiw-lead">{t('yearInWine.favourites.countries', { count: y.favourites.countries })}</p>
          <p className="yiw-sub">{countries.slice(0, 3).map((country) => taxonomyName(country.name, names)).join(' · ')}</p>
        </>
      );
    }
    case 'timeTravel': {
      const { years, to, bc } = timeTravel(y.vintageYears, y.year);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.timeTravel.title')}</h2>
          <Big label={t('yearInWine.timeTravel.years', { count: years })}><Count value={years} animate={animate} /></Big>
          <p className="yiw-sub">{t('yearInWine.timeTravel.lead')}</p>
          <Track from={bc ? t('yearInWine.timeTravel.bc', { year: to }) : to} to={y.year} />
          <p className="yiw-lead">{t(bc ? 'yearInWine.timeTravel.backBc' : 'yearInWine.timeTravel.back', { year: y.year, to })}</p>
        </>
      );
    }
    case 'weight': {
      const { kg, than } = weightOf(y.added.total);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.weight.title')}</h2>
          <Big label={t('yearInWine.weight.lead', { count: y.added.total })}><Measure value={kg} unit="kilogram" animate={animate} /></Big>
          <p className="yiw-than"><Thing name={than} />{t(`yearInWine.weight.than.${than}`)}</p>
        </>
      );
    }
    case 'colours': {
      // The legend reads from the top of the glass down, as the layers lie.
      const layers = glassLayers(y.drankByType).slice().reverse();
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.colours.title')}</h2>
          <div className="yiw-split">
            <TypeGlass byType={y.drankByType} />
            <ul className="yiw-legend">
              {layers.map((layer) => (
                <li key={layer.type}>
                  <Swatch color={typeColor(layer.type)} />
                  <span className="yiw-legend-name">{t(`statistics.typeLabels.${layer.type}`, { defaultValue: layer.type })}</span>
                  <span className="yiw-legend-value">{formatNumber(layer.share, { style: 'percent' })}</span>
                </li>
              ))}
            </ul>
          </div>
        </>
      );
    }
    case 'months': {
      const peak = monthPeak(y.drankByMonth);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.months.title')}</h2>
          <MonthBars byMonth={y.drankByMonth} />
          <p className="yiw-lead">{t('yearInWine.months.peak', { month: longMonth(peak), count: y.drankByMonth[peak] })}</p>
        </>
      );
    }
    case 'favourites': {
      const { grape, region, country, topGrapes } = y.favourites;
      const grapes = topGrapes && topGrapes.length > 0 ? topGrapes : (grape ? [grape] : []);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.favourites.title')}</h2>
          {grapes.length > 0 && (
            <>
              <p className="yiw-label">{t('yearInWine.favourites.grape')}</p>
              <TopBars items={grapes} />
            </>
          )}
          {(region || country) && (
            <dl className="yiw-chips">
              {region && <div><dt>{t('yearInWine.favourites.region')}</dt><dd>{taxonomyName(region.name, names)}</dd></div>}
              {country && <div><dt>{t('yearInWine.favourites.country')}</dt><dd>{taxonomyName(country.name, names)}</dd></div>}
            </dl>
          )}
        </>
      );
    }
    case 'best':
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.best.title')}</h2>
          <Stars value={starsOf(y.best.rating, y.best.ratingScale)} />
          <Big small>{formatRating(y.best.rating, y.best.ratingScale)}</Big>
          <Wine bottle={y.best.bottle} links={links} />
          {y.best.note && <blockquote className="yiw-note">{y.best.note}</blockquote>}
        </>
      );
    case 'patience': {
      const wait = y.longestHeld ? waitUnit(y.longestHeld.days) : null;
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.patience.title')}</h2>
          {y.oldest && (
            <div className="yiw-stat">
              <p className="yiw-label">{t('yearInWine.oldest.title')}</p>
              <Track from={y.oldest.vintage} to={y.year} />
              <p className="yiw-stat-line">{t('yearInWine.oldest.age', { count: y.oldest.age })}</p>
              <Wine bottle={y.oldest.bottle} links={links} />
            </div>
          )}
          {wait && (
            <div className="yiw-stat">
              <p className="yiw-label">{t('yearInWine.longest.title')}</p>
              <Big small label={t(`yearInWine.longest.${wait.unit}`, { count: wait.count })}><Count value={wait.count} animate={animate} /></Big>
              <Wine bottle={y.longestHeld.bottle} links={links} />
            </div>
          )}
        </>
      );
    }
    case 'window': {
      const w = y.window;
      const percent = inWindowPercent(w);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.window.title')}</h2>
          <Ring percent={percent}>
            <span className="yiw-ring-number">{formatNumber(percent / 100, { style: 'percent' })}</span>
          </Ring>
          <p className="yiw-sub">{t('yearInWine.window.share', { count: w.withWindow })}</p>
          <ul className="yiw-list">
            {w.atPeak > 0 && <li>{t('yearInWine.window.atPeak', { count: w.atPeak })}</li>}
            {w.tooYoung > 0 && <li>{t('yearInWine.window.tooYoung', { count: w.tooYoung })}</li>}
            {w.past > 0 && <li>{t('yearInWine.window.past', { count: w.past })}</li>}
          </ul>
        </>
      );
    }
    case 'money':
      return <MoneyCard y={y} money={money} onReveal={onReveal} onDecline={onDecline} guarded={animate} />;
    case 'outro':
      return (
        <>
          <Confetti />
          <h2 className="yiw-heading yiw-heading-large">{t('yearInWine.outro.cheers', { year: y.year + 1 })}</h2>
          <p className="yiw-lead">{t('yearInWine.outro.lead')}</p>
        </>
      );
    default:
      return null;
  }
}
