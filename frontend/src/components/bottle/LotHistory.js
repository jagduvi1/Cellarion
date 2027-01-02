import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { fetchLotHistory } from '../../api/bottles';
import RatingDisplay from '../RatingDisplay';
import { CONSUMED_LABEL_KEYS } from '../BottleJourney';
import './LotHistory.css';
import { formatDate } from '../../utils/appLocale';
import { Coins, Gift, Package, Wine } from 'lucide-react';
import Icon from '../Icon';

const REASON_ICONS = { drank: Wine, gifted: Gift, sold: Coins, other: Package };

// One drunk bottle. `linkState`: router state for the link to its page, so that
// page leads back to the vintage page.
function EventRow({ event, linkState }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const reason = event.reason || 'drank';
  const date = event.date
    ? formatDate(event.date, { year: 'numeric', month: 'short', day: 'numeric' })
    : null;

  return (
    <li className="lot-history__event">
      <div className="lot-history__event-head">
        <Link className="lot-history__link" to={`/cellars/${event.cellar_id}/bottles/${event.bottle_id}`} state={linkState}>
          <Icon icon={REASON_ICONS[reason] || REASON_ICONS.other} size="sm" className="lot-history__icon" />
          <span className="lot-history__reason">
            {t(CONSUMED_LABEL_KEYS[reason] || CONSUMED_LABEL_KEYS.other)}
          </span>
          {date && <span className="lot-history__date">{date}</span>}
        </Link>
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

/**
 * "Drunk from this vintage" on the vintage page: the bottles of the vintage
 * already drunk, with their dates, ratings and notes, each linking to its page
 * with the way back here. The page itself says how many bottles are left, and
 * has buttons for the other vintages.
 *
 * Nothing is copied between bottles: the rows are computed on read by
 * GET /api/bottles/:id/lot-history (`bottleId`: any bottle of the vintage), so
 * each bottle stays the single truth about itself.
 *
 * The page belongs to one cellar, so the drunk bottles are this cellar's (the
 * lot spans all the owner's cellars). The rows are the latest few (the lot keeps
 * the last 20, and a bottle drunk without a date has no row): when the cellar
 * has drunk more (`consumedCount`), the card says so and leads to the cellar
 * history. With nothing drunk here there is no card.
 */
export default function LotHistory({ apiFetch, bottleId, vintage, isOwner = true, cellarId, fromPath = null, consumedCount = 0 }) {
  const { t } = useTranslation();
  const [lots, setLots] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setLots(null);
    // Owned cellars only (the route answers empty for anyone else), so a
    // shared-cellar bottle costs no request.
    if (!isOwner) return undefined;
    (async () => {
      try {
        const res = await fetchLotHistory(apiFetch, bottleId);
        const data = await res.json();
        if (!cancelled) setLots(res.ok && Array.isArray(data.lots) ? data.lots : []);
      } catch {
        // A side card must never take the page down.
        if (!cancelled) setLots([]);
      }
    })();
    return () => { cancelled = true; };
  }, [apiFetch, bottleId, isOwner]);

  const lot = (lots || []).find((l) => String(l.vintage) === String(vintage || 'NV'));
  const drunk = (lot?.consumed_events || []).filter((e) => String(e.cellar_id) === String(cellarId));
  if (drunk.length === 0) return null;

  return (
    <div className="lot-history card">
      <div className="lot-history__head">
        <h2>{t('lotHistory.drunkTitle', 'Drunk from this vintage')}</h2>
      </div>
      <ul className="lot-history__events">
        {drunk.map((e) => <EventRow key={String(e.bottle_id)} event={e} linkState={fromPath ? { fromVintage: fromPath } : undefined} />)}
      </ul>
      {consumedCount > drunk.length && (
        <Link to={`/cellars/${cellarId}/history`} className="lot-history__more">
          {t('lotHistory.allInHistory', 'All {{count}} in the cellar history', { count: consumedCount })} ›
        </Link>
      )}
    </div>
  );
}
