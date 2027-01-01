import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Check, CloudOff } from 'lucide-react';
import Icon from '../Icon';

/**
 * Where something a taster entered is: saved, on its way, kept on the phone
 * after a send that did not get through, or held back until the ranking it is
 * part of is whole (the states of hooks/useTastingEntries). While nothing is
 * entered it says nothing.
 */
export default function SaveState({ state }) {
  const { t } = useTranslation();
  return (
    <p className={`tasting-save-state tasting-save-state--${state}`} role="status">
      {state === 'saved' && <><Icon icon={Check} size="sm" /> {t('tastings.table.saved', 'Saved')}</>}
      {state === 'saving' && t('common.saving', 'Saving…')}
      {state === 'waiting' && <><Icon icon={CloudOff} size="sm" /> {t('tastings.table.kept', 'Kept on this phone. It is sent as soon as there is a connection.')}</>}
      {state === 'held' && t('tastings.rank.placeAll', 'Place every wine of the flight to save your order.')}
    </p>
  );
}

SaveState.propTypes = { state: PropTypes.string.isRequired };
