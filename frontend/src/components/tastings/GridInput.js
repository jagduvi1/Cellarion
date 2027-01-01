import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import LevelInput from './LevelInput';
import { leaveOnEnter } from './leaveOnEnter';
import { GRID_TEXTS, LIMITS, gridFieldText, isPlaced, levelsOf } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

const MAX = { appearance: LIMITS.gridAppearance, nose: LIMITS.gridNose };

/** One of the two lines a taster writes in their own words. Where the field's name stands above it already (`named`) it is said to a screen reader alone. */
export function GridLine({ field, value, onChange, onLeave, named = false }) {
  const { t } = useTranslation();
  return (
    <label className="tasting-field">
      <span className={named ? 'tasting-sr' : undefined}>{gridFieldText(t, field)}</span>
      <input
        className="input"
        type="text"
        maxLength={MAX[field]}
        value={value || ''}
        placeholder={field === 'nose' ? t('reviews.aromaPlaceholder', 'What do you smell?') : t('tastings.table.appearanceHint', 'What colour is it, and how deep?')}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onLeave}
        onKeyDown={leaveOnEnter}
        autoComplete="off"
      />
    </label>
  );
}
GridLine.propTypes = { field: PropTypes.string.isRequired, value: PropTypes.string, onChange: PropTypes.func.isRequired, onLeave: PropTypes.func, named: PropTypes.bool };

/**
 * The tasting grid of one glass, all its fields at once: at the table, and on
 * the sheet of a taster on paper (PaperSheet). `onChange` hands on only the
 * field that was touched, null or '' for one that was cleared, so what another
 * screen of the same taster has chosen meanwhile stays (hooks/useTastingEntries).
 */
export default function GridInput({ fields, value, onChange, onLeave }) {
  const { t } = useTranslation();
  const levels = levelsOf(fields);
  return (
    <fieldset className="tasting-grid">
      <legend>{t('tastings.grid.title', 'Tasting grid')}</legend>
      {fields.filter((field) => GRID_TEXTS.includes(field)).map((field) => (
        <GridLine key={field} field={field} value={value?.[field]} onChange={(text) => onChange({ [field]: text })} onLeave={onLeave} />
      ))}
      {levels.map((field) => (
        <LevelInput key={field} field={field} value={value?.[field] || null} onChange={(step) => onChange({ [field]: step })} />
      ))}
      {levels.length > 0 && !levels.some((field) => isPlaced(value, field)) && (
        <p className="help-text">{t('tastings.grid.hint', 'Tap a step. Tap it again to clear it.')}</p>
      )}
    </fieldset>
  );
}

GridInput.propTypes = {
  fields: PropTypes.arrayOf(PropTypes.string).isRequired,
  value: PropTypes.object,
  onChange: PropTypes.func.isRequired,
  onLeave: PropTypes.func,
};
