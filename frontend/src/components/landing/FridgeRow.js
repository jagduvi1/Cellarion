import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

// Fridge models the new-rack form can start from (utils/cabinetPresets), each with its picture in public/front.
const MODELS = [
  { key: 'liebherr', name: 'Liebherr GrandCru', bottles: 196, note: 'honeycomb' },
  { key: 'eurocave', name: 'EuroCave L', bottles: 178, note: 'shelves' },
  { key: 'vintec148', name: 'Vintec 148', bottles: 148, note: 'twoDeep' },
  { key: 'vinidor', name: 'Liebherr Vinidor', bottles: 178, note: 'threeZones' },
  { key: 'kings', name: 'KingsBottle Atelier Duo', bottles: 86, note: 'onTheirSide' },
  { key: 'caso', name: 'Caso WineComfort 66', bottles: 66, note: 'twoZones' },
  { key: 'bosch', name: 'Bosch KUW21', bottles: 44, note: 'underCounter' },
];

/** A row of fridge pictures to swipe through; the arrows and the arrow keys move it by one. */
export default function FridgeRow() {
  const { t } = useTranslation();
  const row = useRef(null);
  const move = (direction) => {
    const el = row.current;
    const step = el?.firstElementChild?.getBoundingClientRect().width;
    if (!step) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollBy({ left: direction * (step + 18), behavior: calm ? 'auto' : 'smooth' });
  };
  const onKeyDown = (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    move(event.key === 'ArrowRight' ? 1 : -1);
  };

  return (
    <>
      <div className="front-row-head">
        <h3>{t('landing.show.modelsTitle')}</h3>
        <div>
          <button type="button" onClick={() => move(-1)} aria-label={t('common.previous')}>‹</button>
          <button type="button" onClick={() => move(1)} aria-label={t('common.next')}>›</button>
        </div>
      </div>
      {/* The row scrolls, so it takes the focus: the arrow keys work on it. */}
      <div className="front-row" ref={row} role="group" aria-label={t('landing.show.modelsTitle')} tabIndex={0} onKeyDown={onKeyDown}>
        {MODELS.map(({ key, name, bottles, note }) => (
          <figure key={key}>
            <img src={`/front/fridge-${key}.webp`} width="640" height="800" loading="lazy" decoding="async" alt={t('landing.show.modelAlt', { name })} />
            <figcaption><strong>{name}</strong>{t('landing.show.modelBottles', { count: bottles })}, {t(`landing.show.model_${note}`)}</figcaption>
          </figure>
        ))}
      </div>
    </>
  );
}
