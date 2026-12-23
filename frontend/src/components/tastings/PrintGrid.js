import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { GRID_TEXTS, LEVEL_STEPS, gridFieldText, gridStepText } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

/**
 * The tasting grid of one glass on a printed scoring sheet (TastingPrint): a
 * line to write on for each of the two texts, and for a level the boxes 1 to 5
 * to cross one of, between the words of its ends. The host types it in the way
 * a taster taps it (PaperSheet).
 */
export default function PrintGrid({ fields }) {
  const { t } = useTranslation();
  return (
    <div className="tasting-print-boxes">
      {fields.map((field) => (GRID_TEXTS.includes(field) ? (
        <span key={field} className="tasting-print-line"><span>{gridFieldText(t, field)}:</span><span /></span>
      ) : (
        <span key={field} className="tasting-print-level">
          {gridFieldText(t, field)}: {gridStepText(t, field, 1)} {LEVEL_STEPS.map((step) => <span key={step} className="tasting-print-box">{step}</span>)} {gridStepText(t, field, 5)}
        </span>
      )))}
    </div>
  );
}

PrintGrid.propTypes = { fields: PropTypes.arrayOf(PropTypes.string).isRequired };
