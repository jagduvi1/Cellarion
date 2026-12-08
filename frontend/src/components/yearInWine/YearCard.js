import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { formatRating } from '../../utils/ratingUtils';
import { formatVintage } from '../../utils/vintage';
import { taxonomyName } from '../../utils/taxonomyName';
import { fmt, fmtCurrency } from '../charts/chartHelpers';
import { formatNumber } from '../../utils/appLocale';
import { waitUnit, inWindowPercent } from '../../utils/yearInWine';

// One card of the year (pages/YearInWine): the same card in the run-through
// and on the full page. `links` makes a wine open its bottle page (the
// run-through moves on with a tap instead).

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

function Big({ children, label }) {
  return (
    <p className="yiw-big">
      <span className="yiw-big-number">{children}</span>
      {label && <span className="yiw-big-label">{label}</span>}
    </p>
  );
}

function Priced({ figure }) {
  const { t } = useTranslation();
  if (!figure || figure.priced === figure.of) return null;
  return <span className="yiw-priced">{t('yearInWine.money.basedOn', { priced: figure.priced, of: figure.of })}</span>;
}

/**
 * The money card starts covered on every visit: "Show me" or "I'd rather not
 * know". `money` is 'covered', 'shown' or 'declined'.
 */
function MoneyCard({ y, money, onReveal, onDecline }) {
  const { t } = useTranslation();
  if (money === 'covered') {
    return (
      <>
        <h2 className="yiw-heading">{t('yearInWine.money.title')}</h2>
        <p className="yiw-lead">{t('yearInWine.money.dare')}</p>
        <div className="yiw-choice">
          <button type="button" className="btn btn-primary" onClick={onReveal}>{t('yearInWine.money.show')}</button>
          <button type="button" className="btn btn-secondary" onClick={onDecline}>{t('yearInWine.money.decline')}</button>
        </div>
      </>
    );
  }
  if (money === 'declined') {
    return (
      <>
        <h2 className="yiw-heading">{t('yearInWine.money.title')}</h2>
        <p className="yiw-lead">{t('yearInWine.money.declined')}</p>
        <button type="button" className="btn btn-small btn-secondary" onClick={onReveal}>{t('yearInWine.money.changedMind')}</button>
      </>
    );
  }
  const { spent, drank, gifted, priciest } = y.money;
  const cur = y.currency;
  return (
    <>
      <h2 className="yiw-heading">{t('yearInWine.money.title')}</h2>
      <dl className="yiw-money">
        {spent.priced > 0 && (
          <div>
            <dt>{t('yearInWine.money.spent')}</dt>
            <dd>{fmtCurrency(spent.amount, cur)} <Priced figure={spent} /></dd>
          </div>
        )}
        {drank.priced > 0 && (
          <div>
            <dt>{t('yearInWine.money.drank')}</dt>
            <dd>
              {fmtCurrency(drank.amount, cur)} <Priced figure={drank} />
              <span className="yiw-sub">
                {t('yearInWine.money.perBottle', { amount: fmtCurrency(drank.perBottle, cur) })}
                {drank.perGlass != null && ` · ${t('yearInWine.money.perGlass', { amount: fmtCurrency(drank.perGlass, cur) })}`}
              </span>
            </dd>
          </div>
        )}
        {gifted.priced > 0 && (
          <div>
            <dt>{t('yearInWine.money.gifted')}</dt>
            <dd>{fmtCurrency(gifted.amount, cur)} <Priced figure={gifted} /></dd>
          </div>
        )}
      </dl>
      {priciest && (
        <p className="yiw-lead">
          {t('yearInWine.money.priciest', { name: priciest.bottle.name, price: fmtCurrency(priciest.price, cur) })}
        </p>
      )}
    </>
  );
}

export default function YearCard({ id, y, names, links = false, money = 'covered', onReveal, onDecline }) {
  const { t } = useTranslation();
  switch (id) {
    case 'intro':
      return (
        <>
          <p className="yiw-kicker">{t('yearInWine.title')}</p>
          <h2 className="yiw-year">{y.year}</h2>
          <p className="yiw-lead">
            {!y.complete ? t('yearInWine.intro.soFar')
              : y.joinedThisYear ? t('yearInWine.intro.firstYear') : t('yearInWine.intro.lead')}
          </p>
        </>
      );
    case 'opened': {
      const { opened, added } = y;
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.opened.title')}</h2>
          <Big label={t('yearInWine.opened.drank', { count: opened.drank })}>{fmt(opened.drank)}</Big>
          <ul className="yiw-list">
            {opened.gifted > 0 && <li>{t('yearInWine.opened.gifted', { count: opened.gifted })}</li>}
            {opened.sold > 0 && <li>{t('yearInWine.opened.sold', { count: opened.sold })}</li>}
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
    case 'favourites': {
      const { grape, region, country, countries } = y.favourites;
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.favourites.title')}</h2>
          <dl className="yiw-favourites">
            {grape && <div><dt>{t('yearInWine.favourites.grape')}</dt><dd>{grape.name}</dd></div>}
            {region && <div><dt>{t('yearInWine.favourites.region')}</dt><dd>{taxonomyName(region.name, names)}</dd></div>}
            {country && <div><dt>{t('yearInWine.favourites.country')}</dt><dd>{taxonomyName(country.name, names)}</dd></div>}
          </dl>
          {countries > 1 && <p className="yiw-sub">{t('yearInWine.favourites.countries', { count: countries })}</p>}
        </>
      );
    }
    case 'best':
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.best.title')}</h2>
          <Wine bottle={y.best.bottle} links={links} />
          <Big>{formatRating(y.best.rating, y.best.ratingScale)}</Big>
          {y.best.note && <blockquote className="yiw-note">{y.best.note}</blockquote>}
        </>
      );
    case 'oldest':
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.oldest.title')}</h2>
          <Big label={t('yearInWine.oldest.age', { count: y.oldest.age })}>{y.oldest.vintage}</Big>
          <Wine bottle={y.oldest.bottle} links={links} />
        </>
      );
    case 'longest': {
      const wait = waitUnit(y.longestHeld.days);
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.longest.title')}</h2>
          <Big label={t(`yearInWine.longest.${wait.unit}`, { count: wait.count })}>{fmt(wait.count)}</Big>
          <Wine bottle={y.longestHeld.bottle} links={links} />
        </>
      );
    }
    case 'window': {
      const w = y.window;
      return (
        <>
          <h2 className="yiw-heading">{t('yearInWine.window.title')}</h2>
          <Big label={t('yearInWine.window.share', { count: w.withWindow })}>{formatNumber(inWindowPercent(w) / 100, { style: 'percent' })}</Big>
          <ul className="yiw-list">
            {w.atPeak > 0 && <li>{t('yearInWine.window.atPeak', { count: w.atPeak })}</li>}
            {w.tooYoung > 0 && <li>{t('yearInWine.window.tooYoung', { count: w.tooYoung })}</li>}
            {w.past > 0 && <li>{t('yearInWine.window.past', { count: w.past })}</li>}
          </ul>
        </>
      );
    }
    case 'money':
      return <MoneyCard y={y} money={money} onReveal={onReveal} onDecline={onDecline} />;
    case 'outro':
      return (
        <>
          <h2 className="yiw-heading">{y.complete ? t('yearInWine.outro.cheers', { year: y.year + 1 }) : t('yearInWine.outro.rest', { year: y.year })}</h2>
          <p className="yiw-lead">{t('yearInWine.outro.lead')}</p>
        </>
      );
    default:
      return null;
  }
}
