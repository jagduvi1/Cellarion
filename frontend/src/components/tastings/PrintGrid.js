import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { GRID_TEXTS, LEVEL_STEPS, flavoursText, gridFieldText, gridStepText } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

/**
 * The tasting grid of one glass on a printed scoring sheet (TastingPrint): a
 * line to write on for each of the two texts, and for a level the boxes 1 to 5
 * to cross one of, between the words of its ends. With `flavours` a line for the
 * words the taster gives the glass. The host types it in the way a taster taps it
 * (PaperSheet).
 */
export default function PrintGrid({ fields, flavours = false }) {
  const { t } = useTranslation();
  const line = (key, name) => <span key={key} className="tasting-print-line"><span>{name}:</span><span /></span>;
  return (
    <div className="tasting-print-boxes">
      {fields.map((field) => (GRID_TEXTS.includes(field) ? (
        line(field, gridFieldText(t, field))
      ) : (
        <span key={field} className="tasting-print-level">
          {gridFieldText(t, field)}: {gridStepText(t, field, 1)} {LEVEL_STEPS.map((step) => <span key={step} className="tasting-print-box">{step}</span>)} {gridStepText(t, field, 5)}
        </span>
      )))}
      {flavours && line('flavours', flavoursText(t))}
    </div>
  );
}

PrintGrid.propTypes = { fields: PropTypes.arrayOf(PropTypes.string).isRequired, flavours: PropTypes.bool };
