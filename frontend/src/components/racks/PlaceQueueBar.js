import { useTranslation } from 'react-i18next';
import { DOT } from '../../utils/dot';

/**
 * The bar over the racks while bottles wait for their slots (pages/CellarRacks, the
 * placing mode): how many are placed, what a tap does, "auto-place" and the way out.
 * `existing`: one bottle that was in the cellar already, not a new one.
 */
export default function PlaceQueueBar({ left, total, existing, notice, busy, canEdit, onAutoPlace, onLeave }) {
  const { t } = useTranslation();
  const isOneExisting = existing && total === 1;
  const isPlacing = left > 0;
  const progress = isOneExisting
    ? t('racks.placeQueue.progressExisting', 'Placing the bottle')
    : t('racks.placeQueue.progress', { placed: total - left, total });
  const done = isOneExisting
    ? t('racks.placeQueue.placedExisting', 'The bottle is in its slot.')
    : t('racks.placeQueue.allPlaced', { count: total });

  return (
    <div className={`alert ${notice?.kind === 'error' ? 'alert-warning' : 'alert-info'} place-queue-bar`} role="status">
      <span>
        {isPlacing ? progress : done}
        {isPlacing && <>{DOT}{t('racks.placeQueue.tapHint')}</>}
        {notice?.text && <>{DOT}{notice.text}</>}
      </span>
      <span className="place-queue-bar__actions">
        {isPlacing && canEdit && (
          <button type="button" className="btn btn-secondary btn-small" onClick={onAutoPlace} disabled={busy}>
            {t('racks.placeQueue.autoPlace', { count: left })}
          </button>
        )}
        <button type="button" className="btn btn-small" onClick={onLeave} disabled={busy}>
          {isPlacing ? t('racks.placeQueue.leaveMode') : t('common.done', 'Done')}
        </button>
      </span>
    </div>
  );
}
