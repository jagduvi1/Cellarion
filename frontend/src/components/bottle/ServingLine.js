import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { servingAdvice, servingText } from '../../utils/serving';
import { temperatureUnitOf } from '../../utils/temperature';

/** Whether there is serving advice for this wine (a drink that is not wine has none). */
export const hasServing = (wine) => !!servingAdvice(wine, null);

/**
 * How to serve the wine today: the temperature in the reader's unit, and
 * whether to open it ahead or decant it, which follows the phase it is in now.
 * The bottle page and the vintage page show the same line.
 */
export default function ServingLine({ wine, phase = null }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const advice = servingAdvice(wine, phase);
  if (!advice) return null;
  return <p className="bd-maturity-note bd-serving">{servingText(advice, t, temperatureUnitOf(user))}</p>;
}
