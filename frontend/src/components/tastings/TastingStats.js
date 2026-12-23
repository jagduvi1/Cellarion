import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { SCALE_META } from '../../utils/ratingUtils';
import { formatPrice } from '../../utils/appLocale';
import { scoreText } from './ScoreInput';

// Two people's opinion of two wines is not a verdict of the group, and two
// people at a table are always the two most alike.
const A_GROUP = 3;

/**
 * "The evening in numbers", above the results once every wine is revealed:
 * was there a clear winner, which wine was the best for its money, whose
 * palate was closest to the reader's and which two judged most alike
 * (backend services/tastingStats works it out). A sentence stands here only
 * when it says something; without any there is no card.
 */
export default function TastingStats({ tasting }) {
  const { t } = useTranslation();
  if (!tasting.stats) return null;
  const { winner, value, palates } = tasting.stats;
  const nameOf = (id) => tasting.tasters.find((taster) => String(taster.id) === String(id))?.name;
  const lines = [];

  if (winner && winner.forFirst + winner.forSecond + winner.undecided >= A_GROUP) {
    const { first, second, forFirst, forSecond } = winner;
    lines.push(winner.clear
      ? t('tastings.stats.clear', { first, second, forFirst, forSecond, defaultValue: 'A clear winner: {{first}} over {{second}}, {{forFirst}} to {{forSecond}}' })
      : t('tastings.stats.close', { first, second, forFirst, forSecond, defaultValue: 'Too close to call between {{first}} and {{second}} ({{forFirst}} to {{forSecond}})' }));
  }

  // The best of one is no best.
  if (value && value.length > 1) {
    const [{ letter, currency }] = value;
    const average = scoreText(tasting.glasses.find((g) => g.letter === letter).result.average, tasting.scale);
    const score = tasting.scale === '5' ? `${average}${SCALE_META['5'].suffix}` : `${average} ${t('tastings.guess.points', 'points')}`;
    const price = `${formatPrice(value[0].price)} ${currency}`;
    lines.push(t('tastings.stats.value', { letter, score, price, defaultValue: 'Best value: {{letter}}, {{score}} at {{price}}' }));
  }

  if (palates) {
    const { mine, closestPair } = palates;
    // With one person to compare with, they are the closest and the furthest at once.
    if (mine && mine.closest.taster !== mine.furthest.taster && nameOf(mine.closest.taster)) {
      lines.push(t('tastings.stats.closest', { name: nameOf(mine.closest.taster), defaultValue: 'Your palate was closest to {{name}}\'s' }));
    }
    const [a, b] = [nameOf(closestPair.a), nameOf(closestPair.b)];
    if (a && b && tasting.counts.tasters >= A_GROUP) {
      lines.push(t('tastings.stats.alike', { a, b, defaultValue: 'Most alike: {{a}} and {{b}}' }));
    }
  }

  if (!lines.length) return null;
  return (
    <div className="tasting-card">
      <h2>{t('tastings.stats.title', 'The evening in numbers')}</h2>
      <ul className="tasting-numbers">
        {lines.map((line) => <li key={line}>{line}</li>)}
      </ul>
    </div>
  );
}

TastingStats.propTypes = { tasting: PropTypes.object.isRequired };
