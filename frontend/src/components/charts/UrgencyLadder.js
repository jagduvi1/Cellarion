import { Link } from 'react-router-dom';
import { useBackHere } from '../../utils/useBackHere';
import { useTranslation } from 'react-i18next';
import { TYPE_COLORS, fmtCurrency } from './chartHelpers';
import { formatVintage } from '../../utils/vintage';

/**
 * "Drink These Now" — the urgency ladder: the window that ends first on top,
 * the dearer bottle first within a year (services/statsService). Each row says
 * the last year of its window.
 *
 * Each row links to its bottle when the payload carries BOTH ids, which is
 * where the owner finds the two things they actually need next: which rack and
 * slot it is in, and what the label looks like.
 *
 * Both ids are required because a bottle's page is
 * /cellars/:cellarId/bottles/:bottleId — there is no /bottles/:id route, so an
 * id-only link would 404. Rows missing either (an older server sends neither)
 * render as plain text.
 */
function UrgencyLadder({ bottles, currency }) {
  const { t } = useTranslation();
  // Handed to the bottle page so its back link returns here (BottleDetail).
  const backHere = useBackHere('statistics');
  if (!bottles || bottles.length === 0) {
    return (
      <p className="stats-empty">
        {t('statistics.urgency.noUrgent')}
      </p>
    );
  }

  return (
    <ol className="urgency-list">
      {bottles.map((b, i) => {
        const isDeclining = b.status === 'declining';
        const color       = isDeclining ? '#C94040' : '#D4A070';
        return (
          <li key={i} className="urgency-item">
            <span className="urgency-rank" style={{ color }}>{i + 1}</span>
            <span className="urgency-type-dot"
              style={{ background: TYPE_COLORS[b.type] || '#7A1E2D' }}
              title={t(`statistics.typeLabels.${b.type}`, { defaultValue: b.type })} />
            {b.id && b.cellarId ? (
              <Link to={`/cellars/${b.cellarId}/bottles/${b.id}`} state={backHere} className="urgency-info urgency-info--link" title={t('statistics.openBottle')}>
                <div className="urgency-name" title={b.name}>{b.name}</div>
                <div className="urgency-meta">
                  {b.producer}{b.producer && b.vintage ? ' \u00b7 ' : ''}{formatVintage(b.vintage, t)}
                </div>
              </Link>
            ) : (
              <div className="urgency-info">
                <div className="urgency-name" title={b.name}>{b.name}</div>
                <div className="urgency-meta">
                  {b.producer}{b.producer && b.vintage ? ' \u00b7 ' : ''}{formatVintage(b.vintage, t)}
                </div>
              </div>
            )}
            <div className="urgency-right">
              {b.drinkUntil && (
                <span className="urgency-days" style={{ color }}>
                  {isDeclining
                    ? t('statistics.urgency.ended', 'Ended {{year}}', { year: b.drinkUntil })
                    : t('statistics.urgency.until', 'Until {{year}}', { year: b.drinkUntil })}
                </span>
              )}
              {b.price > 0 && (
                <span className="urgency-price">{fmtCurrency(b.price, currency)}</span>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export default UrgencyLadder;
