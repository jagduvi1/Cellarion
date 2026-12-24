import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { GRID_FIELDS, GRID_TEXTS, gridFieldText, gridStepText, isPlaced } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

/**
 * One filled-in grid to read: each line under its field's name, and the levels
 * as a name with the word of its step. In the results, for every taster, and in
 * the journal, for a wine whose notes were saved from a tasting (pages/Journal).
 */
export default function GridSummary({ grid }) {
  const { t } = useTranslation();
  const filled = GRID_FIELDS.filter((field) => isPlaced(grid, field));
  if (!filled.length) return null;
  return (
    <dl className="tasting-grid-summary">
      {filled.map((field) => (
        <div key={field} className={GRID_TEXTS.includes(field) ? 'tasting-grid-summary-line' : undefined}>
          <dt>{gridFieldText(t, field)}</dt>
          <dd>{GRID_TEXTS.includes(field) ? grid[field] : gridStepText(t, field, grid[field])}</dd>
        </div>
      ))}
    </dl>
  );
}

GridSummary.propTypes = { grid: PropTypes.object };
