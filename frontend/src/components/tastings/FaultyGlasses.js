import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import useOneChange from '../../hooks/useOneChange';
import { markTastingGlass } from '../../api/tastings';

/**
 * Which glasses came out of a faulty bottle, for the host to say while the
 * tasting runs or its results are in: a switch for each glass, by its letter,
 * which is all a host who does not hold the key knows of it. What the mark does
 * is the server's (backend services/tastingFaulty): the wine has no place, and
 * the others are placed as if it had not been poured. What was entered stays as it
 * was, so the mark can be taken away again until the tasting is closed.
 *
 * A switch shows what the host chose at once. Two taps go out one after the
 * other, so the last one is what stands; one that does not get through goes back.
 */
export default function FaultyGlasses({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const { change } = useOneChange(act);
  // By letter: what was chosen and has no answer yet.
  const [chosen, setChosen] = useState({});
  const glasses = tasting.glasses || [];
  if (!tasting.can.markFaulty || !glasses.length) return null;

  const mark = async (letter, faulty) => {
    setChosen((now) => ({ ...now, [letter]: faulty }));
    await change(() => markTastingGlass(apiFetch, tasting.id, letter, faulty), { waits: true });
    // Unless they have chosen again since.
    setChosen(({ [letter]: latest, ...others }) => (latest === undefined || latest === faulty ? others : { ...others, [letter]: latest }));
  };
  return (
    <div className="tasting-card" role="group" aria-labelledby="tasting-faulty-title">
      <h2 id="tasting-faulty-title">{t('tastings.faulty.mark', 'Faulty bottle, leave it out of the results')}</h2>
      <div className="tasting-faulty">
        {glasses.map(({ letter, faulty }) => (
          <label key={letter} className="tasting-switch">
            <input type="checkbox" checked={chosen[letter] ?? Boolean(faulty)} onChange={(e) => mark(letter, e.target.checked)} />
            <span>{t('tastings.table.wine', { letter, defaultValue: 'Wine {{letter}}' })}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

FaultyGlasses.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };
