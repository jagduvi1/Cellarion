import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import ConfirmModal from '../ConfirmModal';
import WinePicker from '../WinePicker';
import { guessFieldText, isVintage, typedVintage } from '../../config/tastings';

const EMPTY_PICK = { bottle: null, wine: null, wineName: '', vintage: '' };

/**
 * Find a wine and put it in a tasting: the host's flight (FlightEditor) and a
 * taster's own bottle (YourBottle). A bottle is added the moment it is picked;
 * what was typed waits for the return key or its button, which is the last row
 * of the list while that is open. A wine of the registry waits for a button too.
 * It is kept there without its vintage: the year is asked for first, since the
 * line-up of a semi-blind tasting takes two bottles for one wine only when
 * they are of the same year (backend services/tastingLineup), and a wine that
 * is in keeps the label it came with. It can be left empty. A guest has no
 * cellar and no account to search with, so for them it is a text field, which
 * says what to write: two typed bottles are one wine only if they read alike.
 *
 * `onAdd(wine, { waits })` sends { bottleId }, { wineId, vintage } or { name }
 * and resolves to the server's answer, or to null when it was not added and
 * what was picked stays in the field. A picked bottle `waits` for a change that
 * is on its way: the search stays within reach meanwhile, and what is picked
 * from it must not be dropped.
 *
 * `asks` says why a wine added now is asked about first. In a running tasting it
 * gets its letter at once, and the others see the new glass, and in a semi-blind
 * one the line-up grows by its wine in the same moment.
 *   'stays'  it cannot be taken out again either: the question says both, and
 *            by the `mode` of the tasting whether the others read which wine it is
 *   'told'   it can, by the host who holds the key, but not from what the others
 *            have read: which wine the new glass is
 */
export default function AddWine({ onAdd, busy, guest = false, asks = null, mode }) {
  const { t } = useTranslation();
  const [pick, setPick] = useState(EMPTY_PICK);
  const [pickerKey, setPickerKey] = useState(0);
  // The list of found wines lies over the button for what was typed, and has a row for it.
  const [listOpen, setListOpen] = useState(false);
  const [notice, setNotice] = useState('');
  // The wine being asked about: { wine, called }.
  const [asking, setAsking] = useState(null);
  const typed = pick.bottle || pick.wine ? '' : pick.wineName.trim();
  // A wine of the registry, waiting for its year. Half a one is not sent as none.
  const askYear = Boolean(pick.wine) && !pick.bottle;
  const yearStands = !pick.vintage || isVintage(pick.vintage);

  const empty = () => {
    setPick(EMPTY_PICK);
    // WinePicker copies its value into its own state when it mounts: a new key empties it.
    setPickerKey((k) => k + 1);
  };
  const send = async (wine, options) => {
    setNotice('');
    const body = await onAdd(wine, options);
    if (!body) return;
    if (body.skipped && body.skipped.length) {
      setNotice(body.skipped[0].reason === 'already_in_flight'
        ? t('tastings.flight.alreadyIn', 'That bottle is already in the flight.')
        : t('tastings.flight.notFound', 'That wine could not be added.'));
    }
    empty();
  };
  const add = (wine, called, options) => {
    if (asks) setAsking({ wine, called });
    else send(wine, options);
  };
  const onPick = (next) => {
    setPick(next);
    if (next.bottle) add({ bottleId: next.bottle }, next.wineName, { waits: true });
  };
  const addWithYear = () => {
    if (busy || !yearStands) return;
    const { wine, wineName, vintage } = pick;
    add({ wineId: wine, ...(vintage ? { vintage } : {}) }, [wineName, vintage].filter(Boolean).join(' '));
  };
  const addTyped = () => { if (typed && !busy) add({ name: typed }, typed); };

  return (
    <>
      <div className="tasting-flight-add">
        {guest ? (
          <input
            className="input"
            type="text"
            maxLength={200}
            value={pick.wineName}
            aria-label={guessFieldText(t, 'wine')}
            placeholder={t('tastings.bring.typed', 'Producer, wine and year')}
            autoComplete="off"
            onChange={(e) => setPick({ ...EMPTY_PICK, wineName: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTyped(); } }}
          />
        ) : (
          <WinePicker
            key={pickerKey}
            value={pick}
            onChange={onPick}
            smartSearch={false}
            placeholder={t('tastings.flight.search', 'Search or type a wine')}
            onTyped={addTyped}
            onOpen={setListOpen}
          />
        )}
        {askYear && (
          <div className="tasting-flight-year">
            <label>
              <span>{guessFieldText(t, 'vintage')}</span>
              <input
                className="input"
                type="text"
                inputMode="numeric"
                maxLength={4}
                autoFocus
                autoComplete="off"
                placeholder={t('common.optional', 'optional')}
                value={pick.vintage}
                onChange={(e) => setPick({ ...pick, vintage: typedVintage(e.target.value) })}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addWithYear(); } }}
              />
            </label>
            <button type="button" className="btn btn-primary" disabled={busy || !yearStands} onClick={addWithYear}>{t('wishlist.addWine', 'Add Wine')}</button>
          </div>
        )}
        {typed && !listOpen && (
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={addTyped}>
            {t('tastings.flight.addTyped', { name: typed, defaultValue: 'Add “{{name}}” as typed' })}
          </button>
        )}
      </div>
      {notice && <p className="help-text" role="status">{notice}</p>}
      {asking && (
        <ConfirmModal
          title={t('addBottle.title', 'Add Bottle')}
          message={(
            <span className="tasting-breaks">
              {asks === 'told'
                ? t('tastings.flight.lateTold', { wine: asking.called, defaultValue: '{{wine}} gets the next letter. The others see the new glass and the new wine in their list at the same moment, so they know which wine it is.' })
                : mode === 'semi_blind' || mode === 'open'
                  ? t('tastings.bring.lateSeen', { wine: asking.called, defaultValue: '{{wine}} gets the next letter, and cannot be taken out again. The others see the new glass at once, and which wine it is.' })
                  : t('tastings.bring.late', { wine: asking.called, defaultValue: '{{wine}} gets the next letter, and cannot be taken out again. The others see the new glass at once, but not which wine it is.' })}
            </span>
          )}
          confirmLabel={t('addBottle.title', 'Add Bottle')}
          confirmClass="btn btn-primary btn-small"
          onConfirm={async () => { await send(asking.wine, { waits: true }); setAsking(null); }}
          onCancel={() => { setAsking(null); empty(); }}
        />
      )}
    </>
  );
}

AddWine.propTypes = {
  onAdd: PropTypes.func.isRequired,
  busy: PropTypes.bool,
  guest: PropTypes.bool,
  asks: PropTypes.oneOf(['stays', 'told']),
  mode: PropTypes.string,
};
