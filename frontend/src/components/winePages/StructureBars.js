import { useTranslation } from 'react-i18next';
import { LEVEL_AXES, LEVEL_MAX, shownLevel } from '../../utils/profileLevels';
import { structureLabels } from '../../utils/structureLabels';

/**
 * A tasting profile's body, tannin, acidity and sweetness as five steps each,
 * with the words beside them ("High acidity" and five steps of five). A wine
 * with a word but no assessed step is drawn on the step named like its word
 * (utils/profileLevels shownLevel). The words carry the meaning; the steps are
 * hidden from screen readers.
 */
export default function StructureBars({ profile }) {
  const { t } = useTranslation();
  const rows = LEVEL_AXES
    .map((axis) => ({ axis, level: shownLevel(profile, axis), label: structureLabels({ [axis]: profile?.[axis], [`${axis}Level`]: profile?.[`${axis}Level`] }, t)[0] }))
    .filter((row) => row.level && row.label);
  if (rows.length === 0) return null;
  return (
    <ul className="wp-bars" aria-label={t('bottleDetail.structure', 'Structure')}>
      {rows.map(({ axis, level, label }) => (
        <li key={axis} className="wp-bar-row">
          <span>{label}</span>
          <span className="wp-bar" aria-hidden="true">
            {Array.from({ length: LEVEL_MAX }, (_, i) => <span key={i} className={i < level ? 'is-on' : undefined} />)}
          </span>
        </li>
      ))}
    </ul>
  );
}
