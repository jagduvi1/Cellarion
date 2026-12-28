import { Fragment, useRef } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import FlavourPick from './FlavourPick';
import GridInput from './GridInput';
import WineFacts from './WineFacts';
import { ownFlavours, tableFlavours } from '../../utils/tastingFlavours';
import { LIMITS, asksForFlavours, glassOrder, gridFieldsOf, lineupOf } from '../../config/tastings';

/**
 * What a taster on paper wrote beside their scores or places, for the host to
 * type in: for each glass still hidden the tasting grid, the flavours, the guess
 * and the note, in the forms every taster fills in and in the same order
 * (config/tastings glassOrder). It is kept and sent like the scores (hooks/
 * usePaperEntries).
 */
export default function PaperSheet({ tasting, taster, entries, vocabulary, flavourWords, onClose }) {
  const { t } = useTranslation();
  const sheet = useRef(null);
  const asked = tasting.guessFields.map((f) => f.field);
  const gridFields = gridFieldsOf(tasting);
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
          // Their score, or their place, stands in the table the sheet was opened from (PaperPanel).
          const parts = {
            grid: gridFields.length > 0 && (
              <GridInput fields={gridFields} value={entry.grid} onChange={(grid) => entries.edit(taster.id, letter, { grid })} />
            ),
            flavours: asksForFlavours(tasting) && (
              <FlavourPick
                value={entry.flavours}
                own={ownFlavours(tasting.glasses, (other) => entries.entryOf(taster.id, other), letter)}
                table={tableFlavours(tasting.glasses)}
                words={flavourWords}
                typed={entries.flavourTextOf(taster.id, letter)}
                onTyped={(text) => entries.keepFlavourText(taster.id, letter, text)}
                onChange={(flavours) => entries.edit(taster.id, letter, { flavours })}
              />
            ),
            guess: asked.length > 0 && (
              <WineFacts
                fields={asked}
                value={entry.guess}
                onChange={(guess) => entries.edit(taster.id, letter, { guess })}
                vocabulary={vocabulary}
                lineup={lineupOf(tasting)}
                currency={tasting.currency}
              />
            ),
            note: (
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
            ),
          };
          return (
            <fieldset key={letter} className="tasting-guess">
              <legend>{t('tastings.table.wine', { letter, defaultValue: 'Wine {{letter}}' })}</legend>
              {glassOrder(tasting).map((part) => <Fragment key={part}>{parts[part]}</Fragment>)}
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
  flavourWords: PropTypes.object,
  onClose: PropTypes.func.isRequired,
};
