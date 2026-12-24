import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { fromLocalInput } from './localTime';
import { newKey } from '../../utils/randomKey';
import { LIMITS } from '../../config/tastings';

/**
 * "New tasting", on the overview (pages/tastings/Tastings) and on the page of a
 * group (TastingGroup): what the evening is called, when and where. How it runs
 * is said in its setup, where whoever starts it lands. `suggested` is the name
 * that stands there until somebody types another: a group's next evening has one.
 * `help` says what else happens with the tap.
 *
 * `onStart({ name, date, place, requestKey })` resolves once it is settled; on a
 * no the form stays as it was filled in. The key is the form's own: a start that
 * was sent and never heard of again is, at the next tap, the same one, so there is
 * one tasting and nobody is invited twice.
 */
export default function NewTasting({ suggested = '', help = null, onStart }) {
  const { t } = useTranslation();
  // null until somebody types: then the field follows what is suggested.
  const [typed, setTyped] = useState(null);
  const [when, setWhen] = useState('');
  const [place, setPlace] = useState('');
  const [starting, setStarting] = useState(false);
  const [requestKey] = useState(newKey);
  const name = typed ?? suggested;

  const start = async (e) => {
    e.preventDefault();
    if (!name.trim() || starting) return;
    setStarting(true);
    await onStart({ name: name.trim(), date: fromLocalInput(when), place: place.trim(), requestKey });
    setStarting(false);
  };

  return (
    <form className="tasting-card" onSubmit={start}>
      <h2>{t('tastings.list.create', 'New tasting')}</h2>
      <label className="tasting-field">
        <span>{t('tastings.list.newName', 'Name of a new tasting')}</span>
        <input className="input" type="text" value={name} maxLength={LIMITS.name} placeholder={t('tastings.list.namePlaceholder', 'e.g. Barolo night')} onChange={(e) => setTyped(e.target.value)} />
      </label>
      <label className="tasting-field">
        <span>{t('tastings.setup.when', 'When')}</span>
        <input className="input" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
      </label>
      <label className="tasting-field">
        <span>{t('tastings.setup.place', 'Where')}</span>
        <input className="input" type="text" value={place} maxLength={LIMITS.place} onChange={(e) => setPlace(e.target.value)} />
      </label>
      <button type="submit" className="btn btn-primary tasting-wide-btn" disabled={!name.trim() || starting}>{t('tastings.list.create', 'New tasting')}</button>
      {help && <p className="help-text">{help}</p>}
    </form>
  );
}
NewTasting.propTypes = { suggested: PropTypes.string, help: PropTypes.string, onStart: PropTypes.func.isRequired };
