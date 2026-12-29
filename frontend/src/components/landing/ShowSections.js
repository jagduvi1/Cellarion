import { useTranslation } from 'react-i18next';
import MaturityTimeline from '../bottle/MaturityTimeline';
import FridgeRow from './FridgeRow';
import LiveFridge from './LiveFridge';
import './ShowSections.css';

/** One picture of public/front with its caption; `alt` says what the caption does not. */
function Picture({ src, width, height, alt, caption, className }) {
  return (
    <figure className={className}>
      <img src={`/front/${src}.webp`} width={width} height={height} loading="lazy" decoding="async" alt={alt} />
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

/**
 * What Cellarion looks like, in pictures of an example cellar: the rack most
 * members have first, then the fridge. The words are landing.show.* and are
 * printed for crawlers too (SHOWN in backend/src/routes/og/site.js).
 */
export function StorageSections() {
  const { t } = useTranslation();
  return (
    <>
      <section className="front-section front-section--card">
        <div className="landing-section-inner">
          <h2 className="landing-section-title">{t('landing.show.rackTitle')}</h2>
          <p className="front-lead">{t('landing.show.rackText')}</p>
          <div className="front-pair">
            <Picture src="rack-flat" width="1000" height="770" alt={t('landing.show.rackAlt')} caption={t('landing.show.rackFlat')} />
            <Picture src="racks-3d" width="1200" height="672" alt={t('landing.show.rack3dAlt')} caption={t('landing.show.rack3d')} />
          </div>
        </div>
      </section>
      <section className="front-section">
        <div className="landing-section-inner">
          <h2 className="landing-section-title">{t('landing.show.fridgeTitle')}</h2>
          <p className="front-lead">{t('landing.show.fridgeText')}</p>
          <div className="front-pair front-pair--fridge">
            <Picture className="front-flat" src="fridge-flat" width="420" height="1746" alt={t('landing.show.fridgeFlatAlt')} caption={t('landing.show.fridgeFlat')} />
            <LiveFridge />
          </div>
          <FridgeRow />
        </div>
      </section>
    </>
  );
}

// A drink window as the app draws it, for the example beside the text.
const EXAMPLE_WINDOW = { vintage: '2016', earlyFrom: 2020, earlyUntil: 2025, peakFrom: 2026, peakUntil: 2046, lateFrom: 2047, lateUntil: 2056 };

export function DrinkWindowSection() {
  const { t } = useTranslation();
  return (
    <section className="front-section front-section--card">
      <div className="landing-section-inner front-pair">
        <div>
          <h2 className="landing-section-title">{t('landing.show.drinkTitle')}</h2>
          <p className="front-lead">{t('landing.show.drinkText')}</p>
        </div>
        <figure className="front-window">
          <h3>Barbaresco 2016</h3>
          <MaturityTimeline profile={EXAMPLE_WINDOW} />
        </figure>
      </div>
    </section>
  );
}

export function MapSection() {
  const { t } = useTranslation();
  return (
    <section className="front-section">
      <div className="landing-section-inner front-pair">
        <Picture src="map" width="1100" height="711" alt={t('landing.show.mapAlt')} />
        <div>
          <h2 className="landing-section-title">{t('landing.show.mapTitle')}</h2>
          <p className="front-lead">{t('landing.show.mapText')}</p>
        </div>
      </div>
    </section>
  );
}
