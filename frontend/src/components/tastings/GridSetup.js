import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { updateTasting } from '../../api/tastings';
import { GRID_FIELDS, gridFieldText, gridFieldsOf } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

/** Whether the screens go through a glass one field at a time. */
function DrillSwitch({ tasting, save }) {
  const { t } = useTranslation();
  return (
    <label className="tasting-switch">
      <input type="checkbox" checked={Boolean(tasting.drill)} onChange={(e) => save({ drill: e.target.checked })} />
      <span>{t('tastings.grid.drill', 'One field at a time, in a fixed order')}</span>
    </label>
  );
}
DrillSwitch.propTypes = { tasting: PropTypes.object.isRequired, save: PropTypes.func.isRequired };

/** The fields of a tasting's grid as a row of tags: what the tasters are asked, for whoever cannot change it. */
export function GridFields({ tasting }) {
  const { t } = useTranslation();
  return (
    <p className="tasting-grid-tags">
      {gridFieldsOf(tasting).map((field) => <span key={field} className="tasting-tag tasting-tag--quiet">{gridFieldText(t, field)}</span>)}
    </p>
  );
}
GridFields.propTypes = { tasting: PropTypes.object.isRequired };

/**
 * What each taster assesses about every glass, for the host to choose before
 * the start (TastingSetup). `save` keeps a setting as it is made.
 */
export default function GridSetup({ tasting, save }) {
  const { t } = useTranslation();
  const on = gridFieldsOf(tasting);
  const toggle = (field) => save({ gridFields: GRID_FIELDS.filter((one) => on.includes(one) !== (one === field)) });
  return (
    <fieldset className="tasting-guess-setup tasting-grid-setup">
      <legend>{t('tastings.grid.title', 'Tasting grid')}</legend>
      {GRID_FIELDS.map((field) => (
        <label key={field} className="tasting-switch">
          <input type="checkbox" checked={on.includes(field)} onChange={() => toggle(field)} />
          <span>{gridFieldText(t, field)}</span>
        </label>
      ))}
      {on.length > 0 && (
        <>
          <p className="help-text">{t('tastings.grid.setupHelp', 'Tick what each taster assesses for every wine. A level is one tap, on five steps. After the reveal everyone sees how the group placed each wine, next to its tasting profile.')}</p>
          <DrillSwitch tasting={tasting} save={save} />
        </>
      )}
    </fieldset>
  );
}
GridSetup.propTypes = { tasting: PropTypes.object.isRequired, save: PropTypes.func.isRequired };

/**
 * The grid of a tasting that has started, for its host: which fields there are,
 * which can no longer change, and the switch that takes every screen through
 * them one at a time or shows them all at once, until the tasting is closed.
 */
export function GridCard({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  if (!gridFieldsOf(tasting).length) return null;
  return (
    <div className="tasting-card">
      <h2>{t('tastings.grid.title', 'Tasting grid')}</h2>
      <GridFields tasting={tasting} />
      {tasting.can.edit && <DrillSwitch tasting={tasting} save={(settings) => act(updateTasting(apiFetch, tasting.id, settings), settings)} />}
    </div>
  );
}
GridCard.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };
