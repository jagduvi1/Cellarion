import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '../../utils/appLocale';
import { gridFieldText } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

const ONE_DECIMAL = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
// "−0.7 ±0.9": how far off on average, with its direction, and how far off either way.
const figureOf = ({ bias, off }) => (bias === null
  ? '–'
  : `${formatNumber(bias, { ...ONE_DECIMAL, signDisplay: 'exceptZero' }).replace('-', '−')} ±${formatNumber(off, ONE_DECIMAL)}`);
const hasFigure = ({ bias }) => bias !== null;

/**
 * "How you compare": where this taster's levels tend to lie, beside the others
 * at the table and beside the wines' profiles, over the wines revealed so far.
 * The server works it out for them alone and says nothing of a level under three
 * wines (backend services/tastingGrid calibrationOf); with no figure at all
 * there is no card.
 */
export default function CompareCard({ tasting }) {
  const { t } = useTranslation();
  const rows = tasting.calibration || [];
  if (!rows.some((row) => hasFigure(row.group) || hasFigure(row.profile))) return null;
  const profiled = rows.some((row) => hasFigure(row.profile));
  return (
    <div className="tasting-card">
      <h2>{t('tastings.grid.compare', 'How you compare')}</h2>
      <table className="tasting-grid-table">
        <thead>
          <tr>
            <td />
            <th scope="col">{t('tastings.results.group', 'Group')}</th>
            {profiled && <th scope="col">{t('bottleDetail.tastingProfile', 'Tasting profile')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.field}>
              <th scope="row">{gridFieldText(t, row.field)}</th>
              <td>{figureOf(row.group)}</td>
              {profiled && <td>{figureOf(row.profile)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="help-text">{t('tastings.grid.compareHelp', 'The average number of steps between your answers and the others at the table, and between your answers and each wine\'s tasting profile. Minus means you placed the wines lower. ± is how far off you were either way.')}</p>
    </div>
  );
}

CompareCard.propTypes = { tasting: PropTypes.object.isRequired };
