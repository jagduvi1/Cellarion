import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { track } from '../../utils/track';
import { exampleFridge } from './exampleFridge';

// Lazy: three.js is loaded when the visitor asks for the fridge, never with the page.
const ShelfView3D = lazy(() => import('../racks/ShelfView3D'));

/**
 * A picture of the example fridge that becomes the real 3D view on a tap: the
 * visitor turns it, opens the door, pulls a shelf out and taps a bottle to
 * read its name.
 */
export default function LiveFridge() {
  const { t } = useTranslation();
  const [isLive, setIsLive] = useState(false);
  const [picked, setPicked] = useState(null);
  const rack = useMemo(() => (isLive ? exampleFridge() : null), [isLive]);

  const start = () => { track('front-page-3d'); setIsLive(true); };
  const stop = () => { setIsLive(false); setPicked(null); };
  const showBottle = (position, slot) => {
    const wine = slot?.bottle?.wineDefinition;
    setPicked(wine ? `${wine.producer} ${wine.name} ${slot.bottle.vintage}` : t('landing.show.emptyPlace', 'An empty place'));
  };

  const picture = (
    <img src="/front/fridge-open.webp" width="760" height="974" loading="lazy" decoding="async" alt={t('landing.show.fridgeAlt')} />
  );

  if (!isLive) {
    return (
      <figure className="front-live">
        <div className="front-dark">
          {picture}
          <button type="button" className="front-live-start" onClick={start}>{t('landing.show.liveStart')}</button>
        </div>
        <figcaption>{t('landing.show.fridge3d')}</figcaption>
      </figure>
    );
  }
  return (
    <figure className="front-live front-live--on">
      <Suspense fallback={<div className="front-dark" aria-busy="true">{picture}</div>}>
        <ShelfView3D rack={rack} hint={t('landing.show.liveHint')} onSlotClick={showBottle} />
      </Suspense>
      <figcaption>
        <span role="status">{picked || t('landing.show.livePick')}</span>
        <button type="button" className="front-live-stop" onClick={stop}>{t('landing.show.liveStop')}</button>
      </figcaption>
    </figure>
  );
}
