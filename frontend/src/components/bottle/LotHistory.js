import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { fetchLotHistory } from '../../api/bottles';
import RatingDisplay from '../RatingDisplay';
import { CONSUMED_LABEL_KEYS } from '../BottleJourney';
import './LotHistory.css';
import { formatVintage } from '../../utils/vintage';
import { formatDate } from '../../utils/appLocale';
import { DOT } from '../../utils/dot';
import { Coins, Gift, Package, Wine } from 'lucide-react';
import Icon from '../Icon';

const REASON_ICONS = { drank: Wine, gifted: Gift, sold: Coins, other: Package };

/**
 * "This wine in your cellar" — what happened to the viewer's OTHER bottles of
 * the wine on screen, so drinking one bottle is visible from the others.
 * Each drunk sibling shows its
 * date, rating and note, and links to its own page.
 *
 * Nothing is copied between bottles: the rows are computed on read by
 * GET /api/bottles/:id/lot-history, so each bottle stays the single truth
 * about itself and a later correction is never stale on a copy.
 *
 * VINTAGES ARE NEVER MERGED. The bottle's own vintage is the card; the other
 * vintages of the same wine are a collapsed section below it, newest first,
 * because a rating of the 2015 says nothing about whether the 2020 is ready
 * (the drink window and the pace verdict are per vintage). Same shape as the
 * Reviews card's "this vintage / all vintages" filter further down the page.
 *
 * The whole card hides itself when there is nothing to say — one bottle, never
 * drunk, no other vintages — so a single-bottle cellar gains no empty box.
 */
// `linkState`: router state for the link to the drunk bottle's page (the
// vintage page passes { fromVintage } so that page leads back to it).
function EventRow({ event, currentBottleId, linkState }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const reason = event.reason || 'drank';
  const isCurrent = currentBottleId && String(event.bottle_id) === String(currentBottleId);
  const date = event.date
    ? formatDate(event.date, { year: 'numeric', month: 'short', day: 'numeric' })
    : null;

  const head = (
    <>
      <Icon icon={REASON_ICONS[reason] || REASON_ICONS.other} size="sm" className="lot-history__icon" />
      <span className="lot-history__reason">
        {t(CONSUMED_LABEL_KEYS[reason] || CONSUMED_LABEL_KEYS.other)}
      </span>
      {date && <span className="lot-history__date">{date}</span>}
    </>
  );

  return (
    <li className={`lot-history__event${isCurrent ? ' lot-history__event--current' : ''}`}>
      <div className="lot-history__event-head">
        {/* The bottle you are already looking at is listed for an honest count,
            but must not link to the page you are on. */}
        {isCurrent
          ? <span className="lot-history__self">{head} <em>{t('lotHistory.thisBottle', 'this bottle')}</em></span>
          : <Link className="lot-history__link" to={`/cellars/${event.cellar_id}/bottles/${event.bottle_id}`} state={linkState}>{head}</Link>}
        {event.rating != null && (
          <RatingDisplay
            value={event.rating}
            scale={event.rating_scale || '5'}
            preferredScale={user?.preferences?.ratingScale}
          />
        )}
      </div>
      {/* One text node, not entity + value + entity: the quoted note stays
          selectable and copyable as a single run of text. */}
      {event.note && <p className="lot-history__note">{`\u201C${event.note}\u201D`}</p>}
    </li>
  );
}

// "3 in your cellar · 2 drunk" — one wording for the card and the vintage rows.
function LotCounts({ lot }) {
  const { t } = useTranslation();
  const remaining = lot.counts?.remaining ?? 0;
  const consumed = lot.counts?.consumed ?? 0;
  return (
    <>
      <span>{t('lotHistory.remaining', '{{count}} in your cellar', { count: remaining })}</span>
      {consumed > 0 && (
        <>
          <span aria-hidden="true">{DOT}</span>
          <span>{t('lotHistory.consumed', '{{count}} drunk', { count: consumed })}</span>
        </>
      )}
    </>
  );
}

function LotBlock({ lot, currentBottleId, heading }) {
  const events = lot.consumed_events || [];

  return (
    <div className="lot-history__lot">
      {heading && <h3 className="lot-history__vintage">{heading}</h3>}
      <p className="lot-history__counts">
        <LotCounts lot={lot} />
      </p>
      {events.length > 0 && (
        <ul className="lot-history__events">
          {events.map((e) => (
            <EventRow key={String(e.bottle_id)} event={e} currentBottleId={currentBottleId} />
          ))}
        </ul>
      )}
    </div>
  );
}

// On the vintage page itself: the page already says how many bottles of the
// vintage there are, so the counts would only repeat it. What stays is what
// the page does not show — the bottles of this vintage already drunk, with
// their dates, ratings and notes — and the other vintages of the wine as
// rows that open their own vintage pages. Each
// opens in the cellar the lot names: where bottles of it are left, else
// where it was drunk; this cellar when it is one of them.
//
// The page belongs to one cellar, so the drunk bottles are this cellar's
// (the lot spans all the owner's cellars), each linking to its page with the
// way back here. The rows are the latest few (the lot keeps the last 20, and
// a bottle drunk without a date has no row): when the cellar has drunk more,
// the card says so and leads to the cellar history.
function VintagePageHistory({ thisLot, otherLots, cellarId, fromPath = null, consumedCount = 0 }) {
  const { t } = useTranslation();
  const drunk = (thisLot?.consumed_events || []).filter((e) => String(e.cellar_id) === String(cellarId));
  if (drunk.length === 0 && otherLots.length === 0) return null;
  const linkState = fromPath ? { fromVintage: fromPath } : undefined;
  const hrefOf = (lot) => {
    const ids = (lot.cellar_ids || []).map(String);
    const cid = ids.includes(String(cellarId)) ? cellarId : (ids[0] || cellarId);
    return `/cellars/${cid}/vintages/${lot.wine?.wine_id}/${encodeURIComponent(lot.vintage)}`;
  };

  return (
    <>
      {drunk.length > 0 && (
        <div className="lot-history card">
          <div className="lot-history__head">
            <h2>{t('lotHistory.drunkTitle', 'Drunk from this vintage')}</h2>
          </div>
          <ul className="lot-history__events">
            {drunk.map((e) => <EventRow key={String(e.bottle_id)} event={e} currentBottleId={null} linkState={linkState} />)}
          </ul>
          {consumedCount > drunk.length && (
            <Link to={`/cellars/${cellarId}/history`} className="lot-history__more">
              {t('lotHistory.allInHistory', 'All {{count}} in the cellar history', { count: consumedCount })} ›
            </Link>
          )}
        </div>
      )}
      {otherLots.length > 0 && (
        <div className="lot-history card">
          <div className="lot-history__head">
            <h2>{t('lotHistory.otherVintagesTitle', 'Other vintages')}</h2>
          </div>
          <ul className="lot-history__vintage-rows">
            {otherLots.map((lot) => (
              <li key={String(lot.vintage)}>
                <Link to={hrefOf(lot)} className="lot-history__vintage-row">
                  <span className="lot-history__vintage-year">{formatVintage(lot.vintage, t)}</span>
                  <span className="lot-history__vintage-counts"><LotCounts lot={lot} /></span>
                  <span className="lot-history__vintage-go" aria-hidden="true">›</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

// `vintageHref`: the vintage page for this bottle's wine and vintage.
// Offered from the card so the page stays reachable from
// a DRUNK bottle too — once the last bottle of a vintage is gone the cellar
// list has no group to open it from, and this card is where the history of
// that vintage already lives.
// `vintagePage` ({ cellarId, fromPath, consumedCount, drunkOnly }): rendered ON
// the vintage page — see VintagePageHistory above. `drunkOnly`: the page has
// buttons for the other vintages, so the card leaves them out.
export default function LotHistory({ apiFetch, bottleId, vintage, isOwner = true, vintageHref = null, vintagePage = null }) {
  const { t } = useTranslation();
  const [lots, setLots] = useState(null);
  const [showOthers, setShowOthers] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLots(null);
    setShowOthers(false);
    // Owned cellars only (the route answers empty for anyone else), so a
    // shared-cellar bottle costs no request; and it waits for the bottle
    // itself, so the card never renders against a vintage not yet loaded.
    if (!isOwner) return undefined;
    (async () => {
      try {
        // Every vintage in one call: the toggle below is then instant, and the
        // card knows whether it has anything to show before it renders.
        const res = await fetchLotHistory(apiFetch, bottleId, { vintages: 'all' });
        const data = await res.json();
        if (!cancelled) setLots(res.ok && Array.isArray(data.lots) ? data.lots : []);
      } catch {
        // A side card must never take the bottle page down.
        if (!cancelled) setLots([]);
      }
    })();
    return () => { cancelled = true; };
  }, [apiFetch, bottleId, isOwner]);

  if (!lots) return null;

  const own = String(vintage || 'NV');
  const thisLot = lots.find((l) => String(l.vintage) === own) || null;
  const otherLots = lots.filter((l) => String(l.vintage) !== own);

  if (vintagePage) {
    return (
      <VintagePageHistory
        thisLot={thisLot}
        otherLots={vintagePage.drunkOnly ? [] : otherLots}
        cellarId={vintagePage.cellarId}
        fromPath={vintagePage.fromPath}
        consumedCount={vintagePage.consumedCount}
      />
    );
  }

  // Nothing to say: this is the only bottle of its vintage (drunk or not — a
  // lone drunk bottle's row would only repeat the consumption card above it),
  // and there is no other vintage of the wine in the cellar. With a vintage
  // page to offer, the card still shows for the link alone.
  const thisLotSpeaks = !!thisLot && (thisLot.counts?.total ?? 0) > 1;
  if (!thisLotSpeaks && otherLots.length === 0 && !vintageHref) return null;

  return (
    <div className="lot-history card">
      <div className="lot-history__head">
        <h2>{t('lotHistory.title', 'This wine in your cellar')}</h2>
        {vintageHref && (
          <Link to={vintageHref} className="lot-history__vintage-link">
            {t('lotHistory.openVintage', 'Open the vintage page →')}
          </Link>
        )}
      </div>

      {thisLot
        ? <LotBlock lot={thisLot} currentBottleId={bottleId} />
        : <p className="lot-history__counts">{t('lotHistory.noneThisVintage', 'No bottles of this vintage.')}</p>}

      {otherLots.length > 0 && (
        <div className="lot-history__others">
          <button
            type="button"
            className="lot-history__toggle"
            aria-expanded={showOthers}
            onClick={() => setShowOthers((v) => !v)}
          >
            {showOthers
              ? t('lotHistory.hideOtherVintages', 'Hide other vintages')
              : t('lotHistory.showOtherVintages', 'Other vintages you have ({{count}})', { count: otherLots.length })}
          </button>
          {showOthers && (
            <>
              <p className="lot-history__hint">
                {t('lotHistory.otherVintagesHint', 'Kept apart on purpose: how a different vintage showed says nothing about when this one is ready.')}
              </p>
              {otherLots.map((lot) => (
                <LotBlock
                  key={String(lot.vintage)}
                  lot={lot}
                  currentBottleId={bottleId}
                  heading={formatVintage(lot.vintage, t)}
                />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
