import { useTranslation } from 'react-i18next';

/**
 * The wine a curator thinks a bottle may be instead (`inquiry.moveTo`: named
 * with the question, or with the reply once there is one), under a question
 * card and beside an answered question. One of three lines:
 *   - on a bottle page whose bottle the viewer may move (`onMoveTo`): the wine,
 *     and one tap to "Change wine" with it chosen (`onMoveTo(wine)`);
 *   - they have moved a bottle there (`inquiry.movedAt`): said so;
 *   - anywhere else: the wine, and that the move is made from the bottle.
 *     `canOpenBottle` false leaves that sentence out where there is no bottle
 *     to open for it (the page is itself a bottle that cannot be moved, or the
 *     member has none of the wine left).
 * Renders nothing when the curator named no wine.
 */
export default function SuggestedWineLine({ inquiry, onMoveTo = null, canOpenBottle = true }) {
  const { t } = useTranslation();
  const target = inquiry?.moveTo || null;
  if (!target) return null;
  const label = [target.producer, target.name].filter(Boolean).join(' — ');
  const style = { margin: '0.6rem 0 0', fontSize: '0.85rem', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem' };

  if (onMoveTo) {
    return (
      <p style={style}>
        <span>{t('bottleDetail.ownerInquiry.suggestedWine', 'The curators think this bottle may be:')} <strong>{label}</strong></span>
        <button type="button" className="btn btn-primary btn-small" onClick={() => onMoveTo(target)}>
          {t('bottleDetail.ownerInquiry.moveTo', 'Move the bottle to this wine…')}
        </button>
      </p>
    );
  }
  if (inquiry.movedAt) {
    return (
      <p style={style} role="status">
        {t('bottleDetail.ownerInquiry.moved', 'You moved your bottle to {{wine}}. Thank you.', { wine: label })}
      </p>
    );
  }
  return (
    <p style={style}>
      <span>{t('bottleDetail.ownerInquiry.suggestedWineElsewhere', 'The curators think your bottle may be:')} <strong>{label}</strong></span>
      {canOpenBottle && <span>{t('bottleDetail.ownerInquiry.moveFromBottle', 'Open the bottle to move it there.')}</span>}
    </p>
  );
}
