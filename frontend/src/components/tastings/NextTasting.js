import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { fromLocalInput } from './localTime';
import { newKey } from '../../utils/randomKey';
import { LIMITS } from '../../config/tastings';

/**
 * "New tasting" on the page of a group: what the next evening is called (the
 * group's name and the next number, until somebody types another), when and
 * where. Everything else is as it was the last time, and the host's to change
 * in its setup, where they land. It invites everybody at once, so it says so.
 *
 * `onStart({ name, date, place, requestKey })` resolves once it is settled; on a
 * no the form stays as it was filled in. The key is the form's own: a start that
 * was sent and never heard of again is, at the next tap, the same one, and
 * nobody is invited twice.
 */
export default function NextTasting({ nextName, onStart }) {
  const { t } = useTranslation();
  // null until somebody types: then the field follows the group.
  const [typed, setTyped] = useState(null);
  const [when, setWhen] = useState('');
  const [place, setPlace] = useState('');
  const [starting, setStarting] = useState(false);
  const [requestKey] = useState(newKey);
  const name = typed ?? nextName;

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
        <span>{t('tastings.setup.name', 'Name')}</span>
        <input className="input" type="text" value={name} maxLength={LIMITS.name} onChange={(e) => setTyped(e.target.value)} />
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
      <p className="help-text">{t('tastings.groups.newHelp', 'Every member is invited, and the tasting starts with the settings of the group\'s last one.')}</p>
    </form>
  );
}
NextTasting.propTypes = { nextName: PropTypes.string.isRequired, onStart: PropTypes.func.isRequired };
