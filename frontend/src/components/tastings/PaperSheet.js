import { useRef } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import WineFacts from './WineFacts';
import { LIMITS, askedOf } from '../../config/tastings';

/**
 * What a taster on paper wrote beside their scores, for the host to type in:
 * for each glass still hidden the guess, in the form every taster fills in,
 * and the note. It is kept and sent like the scores (hooks/usePaperEntries).
 */
export default function PaperSheet({ tasting, taster, entries, vocabulary, onClose }) {
  const { t } = useTranslation();
  const sheet = useRef(null);
  // "Which wine" is picked from a line-up, which the host who types it in is not always shown.
  const asked = askedOf(tasting);
  const close = () => {
    // A field still being typed in is finished first: a tap on a button does not always take the focus from it.
    const typingIn = document.activeElement;
    if (typingIn && sheet.current && sheet.current.contains(typingIn)) typingIn.blur();
    entries.flush();
    onClose();
  };
  return (
    <Modal title={taster.name} onClose={close} showClose>
      <div ref={sheet}>
        {(tasting.glasses || []).filter((glass) => !glass.revealed).map(({ letter }) => {
          const entry = entries.entryOf(taster.id, letter);
          return (
            <fieldset key={letter} className="tasting-guess">
              <legend>{t('tastings.table.wine', { letter, defaultValue: 'Wine {{letter}}' })}</legend>
              {asked.length > 0 && (
                <WineFacts
                  fields={asked}
                  value={entry.guess}
                  onChange={(guess) => entries.edit(taster.id, letter, { guess })}
                  vocabulary={vocabulary}
                  lineup={tasting.flight || []}
                  currency={tasting.currency}
                />
              )}
              <label className="tasting-field">
                <span>{t('common.notes', 'Notes')}</span>
                <textarea
                  className="input"
                  rows={2}
                  maxLength={LIMITS.note}
                  value={entry.note || ''}
                  onChange={(e) => entries.edit(taster.id, letter, { note: e.target.value })}
                />
              </label>
            </fieldset>
          );
        })}
      </div>
      <div className="modal-actions">
        <button type="button" className="btn btn-primary" onClick={close}>{t('common.done', 'Done')}</button>
      </div>
    </Modal>
  );
}

PaperSheet.propTypes = {
  tasting: PropTypes.object.isRequired,
  taster: PropTypes.object.isRequired,
  entries: PropTypes.object.isRequired,
  vocabulary: PropTypes.object,
  onClose: PropTypes.func.isRequired,
};
