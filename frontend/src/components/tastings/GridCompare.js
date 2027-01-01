import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import ProfileSource, { sourceText, sourcesOf } from './ProfileSource';
import { formatNumber } from '../../utils/appLocale';
import { LEVEL_STEPS, gridFieldText, gridFieldsOf, gridStepText, levelsOf } from '../../config/tastings';
import '../../pages/tastings/TastingGrid.css';

const PER_STEP = 100 / LEVEL_STEPS.length;
const oneDecimal = (value) => formatNumber(value, { maximumFractionDigits: 1 });

/**
 * How the group placed one revealed wine, level by level: how many on each of
 * the five steps, the reader's own step ringed, a mark at the average, and
 * under it the steps of the wine's profile. That is something to compare with
 * and no answer: a profile can be wrong, and the text never says otherwise.
 * Whose it is stands with the legend, and where the host set some of its steps
 * with each level too: the others are not theirs. Who tasted alone has no group:
 * then it is their own step beside the profile, with no count in it that could
 * be read as the level.
 */
export default function GridCompare({ tasting, glass }) {
  const { t } = useTranslation();
  const levels = levelsOf(gridFieldsOf(tasting));
  if (!levels.length || !glass.levels) return null;
  const { reference } = glass;
  // Nobody placed it, and there is no profile either: there is nothing to look at.
  if (!reference && !levels.some((field) => glass.levels[field].answers)) return null;
  // By the answers too: those of a guest who is deleted since still count.
  const alone = tasting.counts.tasters === 1 && levels.every((field) => glass.levels[field].answers === (glass.levels[field].mine ? 1 : 0));
  const sources = sourcesOf(reference?.levels);
  const mixed = sources.length > 1;
  const you = t('tastings.results.you', 'You');
  const group = t('tastings.results.group', 'Group');
  const profile = t('bottleDetail.tastingProfile', 'Tasting profile');
  return (
    <details className="tasting-ranked-all">
      <summary>{t('bottleDetail.structure', 'Structure')}</summary>
      <p className="tasting-grid-legend">
        <span className="tasting-grid-key tasting-grid-key--mine">{you}</span>
        {!alone && <span className="tasting-grid-key tasting-grid-key--mean">{group}</span>}
        {reference && <span className="tasting-grid-key tasting-grid-key--known">{profile} <ProfileSource sources={sources} /></span>}
      </p>
      {levels.map((field) => {
        const { counts, answers, average, mine } = glass.levels[field];
        const known = reference && reference.levels[field];
        const word = (step) => `${step} ${gridStepText(t, field, step)}`;
        // All that the strip draws, in words: it is one picture to a screen reader.
        const said = [
          gridFieldText(t, field),
          !alone && LEVEL_STEPS.map((step) => `${word(step)}: ${counts[step - 1]}`).join(', '),
          mine && `${you}: ${word(mine)}`,
          !alone && average !== null && `${group}: ${oneDecimal(average)}`,
          known && `${mixed ? `${profile}, ${sourceText(t, known.source)}` : profile}: ${known.from === known.to ? word(known.from) : `${word(known.from)} – ${word(known.to)}`}`,
        ].filter(Boolean).join('. ');
        return (
          <div key={field} className="tasting-grid-compared">
            <p className="tasting-grid-level-head">
              <span>{gridFieldText(t, field)}</span>
              <span className="tasting-grid-level-word">{average === null ? '–' : oneDecimal(average)}</span>
            </p>
            <div role="img" aria-label={said}>
              <div className="tasting-grid-strip">
                {LEVEL_STEPS.map((step) => (
                  <span
                    key={step}
                    className={`tasting-grid-cell${step === mine ? ' tasting-grid-cell--mine' : ''}`}
                    style={{ '--share': answers ? counts[step - 1] / answers : 0 }}
                  >
                    <span>{(!alone && counts[step - 1]) || ''}</span>
                  </span>
                ))}
                {!alone && average !== null && <span className="tasting-grid-mean" style={{ left: `${(average - 0.5) * PER_STEP}%` }} />}
              </div>
              {known && (
                <div className="tasting-grid-known">
                  <span style={{ left: `${(known.from - 1) * PER_STEP}%`, width: `${(known.to - known.from + 1) * PER_STEP}%` }} />
                </div>
              )}
              <div className="tasting-score-ends">
                <span>{gridStepText(t, field, 1)}</span>
                {mixed && known && <ProfileSource sources={[known.source]} />}
                <span>{gridStepText(t, field, 5)}</span>
              </div>
            </div>
          </div>
        );
      })}
    </details>
  );
}

GridCompare.propTypes = { tasting: PropTypes.object.isRequired, glass: PropTypes.object.isRequired };
