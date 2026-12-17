import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { consumeBottle } from '../api/bottles';
import { ConsumeModal } from './ConsumeModal';
import { useDialogA11y } from '../utils/useDialogA11y';
import { useOverlayClose } from './Modal';
import { isReserved, reservationSummary } from '../utils/reservation';
import './DrinkOneModal.css';
import { slotLabel as slotWords } from '../utils/slotLabel';
import { bottleSizeLabel, DEFAULT_SIZE } from '../config/bottleSizes';
import { formatDay, formatPrice } from '../utils/appLocale';
import { DOT } from '../utils/dot';
import Icon from './Icon';
import { Bookmark } from 'lucide-react';

/**
 * "Drink one" from a grouped entry or the vintage page: pick WHICH bottle of
 * the group leaves — by rack slot, with
 * its purchase and reservation beside it — then the ordinary consume form.
 * One bottle, one request: the group's other bottles are never touched.
 *
 * `rackMap` (cellar list) or `bottle.rackInfo` (vintage page) names the slot.
 * With a single bottle the picker is skipped — and so it is when every row
 * would read the same (same place, purchase and reservation): three identical
 * rows are a choice with nothing to choose. onDone(bottle, reason) fires after
 * the server confirmed, so the caller can refresh and offer the journal
 * prompt as the bottle page does.
 */
export default function DrinkOneModal({ bottles, rackMap, wineName, onClose, onDone, placesKnown = true }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();

  const slotOf = (b) => b.rackInfo || rackMap?.get(String(b._id)) || null;
  const slotLabel = (b) => slotWords(slotOf(b), t);
  const purchaseLabel = (b) => {
    const parts = [];
    if (b.purchaseDate) parts.push(formatDay(b.purchaseDate, { year: 'numeric', month: 'short' }));
    if (b.price != null && b.price !== '') parts.push(`${formatPrice(b.price)} ${b.currency || ''}`.trim());
    if (b.purchaseLocation) parts.push(b.purchaseLocation);
    return parts.join(DOT);
  };
  // What a row of the picker shows — equal for every bottle means the picker
  // would offer identical rows, so any of them is the answer. Only when the
  // places are KNOWN: the cellar list fills rackMap after the racks load, and
  // until then (or if that load failed) every bottle reads "Not in a rack" —
  // skipping then could free the wrong slot. An opened bottle is never the
  // same as a sealed one.
  // The size too: the vintage page offers every size of the wine and year,
  // and a magnum must never go for a 75 cl.
  const sizeOf = (b) => b.bottleSize || DEFAULT_SIZE;
  const sizeLabel = (b) => (sizeOf(b) === DEFAULT_SIZE ? '' : bottleSizeLabel(sizeOf(b), t));
  const rowText = (b) => [slotLabel(b), sizeOf(b), purchaseLabel(b), isReserved(b) ? reservationSummary(b, t) : '', b.openedAt ? 'open' : ''].join('|');
  const nothingToChoose = bottles.length === 1
    || (placesKnown && bottles.every((b) => rowText(b) === rowText(bottles[0])));

  const [picked, setPicked] = useState(() => (nothingToChoose ? bottles[0] : null));
  const [error, setError] = useState(null);
  // Once the picker has been shown (a refusal sends a single bottle back to
  // it too), Cancel in the form returns to the picker, not out of the modal.
  const [pickerShown, setPickerShown] = useState(!nothingToChoose);
  const titleId = useId();
  const boxRef = useDialogA11y(onClose);
  const overlayClose = useOverlayClose(onClose);

  // A refusal goes back to the picker, which is where the error shows — the
  // consume form has no room for one. With a single bottle too: the picker
  // then lists that one bottle, so the error is read and the retry is a tap
  // (before, a failed single-bottle drink silently kept the form open).
  const handleConfirm = async (reason, note, rating, consumedRatingScale, consumedAt) => {
    try {
      const res = await consumeBottle(apiFetch, picked._id, { reason, note, rating, consumedRatingScale, consumedAt });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPicked(null);
        setPickerShown(true);
        setError(data.error || t('drinkOne.failed', 'Could not log the bottle. Please try again.'));
        return;
      }
      onDone(picked, reason);
    } catch {
      setPicked(null);
      setPickerShown(true);
      setError(t('drinkOne.failed', 'Could not log the bottle. Please try again.'));
    }
  };

  if (picked) {
    return (
      <ConsumeModal
        wineName={wineName}
        defaultRatingScale={user?.preferences?.ratingScale || '5'}
        reservationText={isReserved(picked) ? reservationSummary(picked, t) : undefined}
        onConfirm={handleConfirm}
        onCancel={pickerShown ? () => setPicked(null) : onClose}
      />
    );
  }

  return (
    <div className="modal-overlay" {...overlayClose}>
      <div className="modal-box drink-one" onClick={(e) => e.stopPropagation()} ref={boxRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <h2 id={titleId}>{t('drinkOne.title', 'Which bottle?')}</h2>
        {wineName && <p className="modal-wine-name">{wineName}</p>}
        <p className="drink-one__hint">{t('drinkOne.hint', 'Pick the bottle you are taking out. The others stay as they are.')}</p>
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        <ul className="drink-one__list">
          {bottles.map((b) => {
            const reserved = isReserved(b);
            return (
              <li key={b._id}>
                <button type="button" className="drink-one__row" onClick={() => setPicked(b)}>
                  <span className="drink-one__slot">{slotLabel(b)}</span>
                  <span className="drink-one__meta">
                    {b.openedAt && <span className="badge drink-one__opened">{t('drinkOne.opened', 'Opened')}</span>}
                    {sizeLabel(b) && <span className="drink-one__size">{sizeLabel(b)}</span>}
                    {purchaseLabel(b)}
                    {reserved && <span className="badge reserved-badge"><Icon icon={Bookmark} size={12} /> {reservationSummary(b, t)}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
        </div>
      </div>
    </div>
  );
}
