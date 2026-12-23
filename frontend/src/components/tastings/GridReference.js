import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import LevelInput from './LevelInput';
import ProfileSource from './ProfileSource';
import SaveState from './SaveState';
import { useAuth } from '../../contexts/AuthContext';
import { useUnsentForm } from '../../hooks/useUnsentForms';
import { setTastingWineAnswer } from '../../api/tastings';
import { gridFieldsOf, levelsOf } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

/**
 * What the tasters' levels are compared with at the reveal, for the host to put
 * right until then, in the flight (FlightEditor): the steps the wine's profile
 * gives it are marked, and a tap sets the step it is instead. A step that stands
 * alone is the chosen one, and one more tap on it leaves that level without any.
 *
 * Kept and sent like what a wine is (hooks/useUnsentForms): each step on its own,
 * so two that are set one after the other are both set.
 */
export default function GridReference({ tasting, row, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const unsent = useUnsentForm(`structure.${row.id}`, (structure) => act(setTastingWineAnswer(apiFetch, tasting.id, row.id, { structure }), undefined, { kept: true }));
  const chosen = unsent.value || {};
  const rangeOf = (field) => {
    if (field in chosen) return chosen[field] ? { from: chosen[field], to: chosen[field] } : null;
    return row.reference?.levels[field] || null;
  };
  return (
    <details className="tasting-answer">
      <summary>
        {t('bottleDetail.tastingProfile', 'Tasting profile')} <ProfileSource source={unsent.value ? 'host' : row.reference?.source} />
      </summary>
      {levelsOf(gridFieldsOf(tasting)).map((field) => {
        const range = rangeOf(field);
        return (
          <LevelInput
            key={field}
            field={field}
            band={range}
            value={range && range.from === range.to ? range.from : null}
            onChange={(step) => unsent.put({ ...unsent.now(), [field]: step })}
          />
        );
      })}
      {unsent.waiting && <SaveState state="waiting" />}
    </details>
  );
}

GridReference.propTypes = {
  tasting: PropTypes.object.isRequired,
  row: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
};
