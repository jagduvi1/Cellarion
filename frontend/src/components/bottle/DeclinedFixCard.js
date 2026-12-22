import { useTranslation } from 'react-i18next';

// As long as a curator's reply stays on the question card.
const VISIBLE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The viewer's newest correction on the wine, when it was not applied and the
 * curator named the wine their bottle belongs to instead; else null. A newer
 * suggestion of theirs (waiting, or decided) is the live one, and an old
 * rejection stops being news. `proposals` is the caller's own list for the
 * wine, newest first (GET /api/wine-proposals/mine). MCP get_bottle applies
 * the same rule on the server (backend services/wineProposalOps
 * declinedFixWithOtherWine): keep the two alike.
 */
export function declinedWithOtherWine(proposals, now = Date.now()) {
  const newest = Array.isArray(proposals) ? proposals[0] : null;
  if (!newest || newest.status !== 'rejected' || !newest.moveTo) return null;
  const decided = newest.decidedAt ? new Date(newest.decidedAt).getTime() : NaN;
  if (!(now - decided < VISIBLE_MS)) return null;
  return newest;
}

/**
 * On a bottle page: a fix the viewer suggested for this wine was not applied
 * because their bottle is another wine. Shows the curator's reason and that
 * wine, with one tap to "Change wine" with it chosen (`onMoveTo(wine)`); the
 * member confirms there. The notification about the decision opens this page.
 * Renders nothing without such a fix. A content card, like the curator's
 * question above it.
 */
export default function DeclinedFixCard({ proposals, onMoveTo }) {
  const { t } = useTranslation();
  const declined = declinedWithOtherWine(proposals);
  if (!declined || !onMoveTo) return null;
  const target = declined.moveTo;
  const targetLabel = [target.producer, target.name].filter(Boolean).join(' — ');
  return (
    <div className="card oi-card" style={{ padding: '1rem 1.25rem', borderLeft: '3px solid var(--color-primary, #7c2d3a)' }}>
      <h2 style={{ margin: '0 0 0.35rem', fontSize: '1rem' }}>
        {t('bottleDetail.declinedFix.title', 'Your suggested fix was not applied')}
      </h2>
      {declined.rejectReason && (
        <blockquote style={{
          margin: '0 0 0.75rem', padding: '0.5rem 0.75rem',
          background: 'var(--color-surface, rgba(0,0,0,0.04))',
          borderRadius: 'var(--radius-sm)', fontSize: '0.95rem', whiteSpace: 'pre-wrap',
        }}
        >
          {declined.rejectReason}
        </blockquote>
      )}
      <p style={{ margin: 0, fontSize: '0.85rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' }}>
        <span>{t('bottleDetail.declinedFix.otherWine', 'The curators think this bottle is:')} <strong>{targetLabel}</strong></span>
        <button type="button" className="btn btn-primary btn-small" onClick={() => onMoveTo(target)}>
          {t('bottleDetail.ownerInquiry.moveTo', 'Move the bottle to this wine…')}
        </button>
      </p>
    </div>
  );
}
