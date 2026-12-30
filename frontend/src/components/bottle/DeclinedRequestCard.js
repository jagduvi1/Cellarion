import { useTranslation } from 'react-i18next';
import { wineRequestState } from '../../utils/wineRequestState';

/**
 * On the page of a bottle whose wine request was declined: that the registry
 * could not add the wine, the curator's reason, and the way to give the bottle
 * its wine ("Change wine", `onChangeWine`; left out for a viewer who cannot
 * edit). Renders nothing for any other bottle. A content card, like the
 * curator's question.
 */
export default function DeclinedRequestCard({ bottle, onChangeWine }) {
  const { t } = useTranslation();
  if (wineRequestState(bottle) !== 'declined') return null;
  const reason = bottle.pendingWineRequest.adminNotes;
  return (
    <div className="card oi-card" style={{ padding: '1rem 1.25rem', marginBottom: '1rem', borderLeft: '3px solid var(--color-primary, #7c2d3a)' }}>
      <h2 style={{ margin: '0 0 0.35rem', fontSize: '1rem' }}>{t('bottleDetail.declinedRequest.title')}</h2>
      {reason && (
        <blockquote style={{
          margin: '0 0 0.75rem', padding: '0.5rem 0.75rem',
          background: 'var(--color-surface, rgba(0,0,0,0.04))',
          borderRadius: 'var(--radius-sm)', fontSize: '0.95rem', whiteSpace: 'pre-wrap',
        }}
        >
          {reason}
        </blockquote>
      )}
      {onChangeWine && (
        <p style={{ margin: 0, fontSize: '0.85rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
          <span>{t('bottleDetail.declinedRequest.hint')}</span>
          <button type="button" className="btn btn-primary btn-small" onClick={onChangeWine}>
            {t('bottleDetail.declinedRequest.choose')}
          </button>
        </p>
      )}
    </div>
  );
}
