import { useTranslation } from 'react-i18next';
import { DOT } from '../../utils/dot';

// The second half of "Set up lights" (RackLightsSetup): the rack's places as
// Cellarion numbers them (place 1 top left, row by row), with what Cellarion
// has in each. Tapping a place names its bottle and lights it the way the
// rows above say, saved or not; a place that is off by an LED is nudged, one
// that lights too few or too many LEDs is made wider or narrower.

const wineLabel = (b) => [b.name, b.vintage].filter(Boolean).join(' ');

export default function RackLightsWalk({
  rows, bottles, unusable, place, placeLeds, nudges, sizes, ready, canLight, onPick, onNudge, onWiden, left,
}) {
  const { t } = useTranslation();
  const width = Math.max(1, ...rows.map((r) => r.places.length));
  const order = rows.flatMap((r) => r.places);

  const label = (p) => {
    const b = bottles.get(p);
    if (b) return t('rackLights.placeBottle', 'Place {{place}}: {{wine}}', { place: p, wine: wineLabel(b) });
    if (unusable.has(p)) return t('rackLights.placeUnusable', 'Place {{place}}: marked unusable', { place: p });
    return t('rackLights.placeEmpty', 'Place {{place}}: empty', { place: p });
  };

  const step = (by) => {
    const at = order.indexOf(place);
    const next = at < 0 ? 0 : Math.max(0, Math.min(order.length - 1, at + by));
    if (order.length) onPick(order[next]);
  };

  let lit = null;
  if (placeLeds) {
    lit = placeLeds.count > 1
      ? t('rackLights.placeLedRange', 'LEDs {{first}}–{{last}}', { first: placeLeds.first, last: placeLeds.first + placeLeds.count - 1 })
      : t('rackLights.placeLed', 'LED {{first}}', { first: placeLeds.first });
  }
  const by = place != null ? nudges[place] || 0 : 0;
  const nudged = by ? t('rackLights.nudged', 'nudged {{by}}', { by: by > 0 ? `+${by}` : String(by) }) : null;
  const size = place != null ? sizes[place] || 0 : 0;
  const widened = size ? t('rackLights.widened', 'widened {{by}}', { by: size > 0 ? `+${size}` : String(size) }) : null;

  return (
    <section className="rack-lights-step">
      <h3>{t('rackLights.walkTitle', 'Walk through the places')}</h3>
      <p className="rack-lights-hint">
        {t('rackLights.walkHint', 'Tap a place: it lights up the way the rows above say, saved or not. Nudge a place whose light is off by an LED, or make it wider or narrower.')}
      </p>
      {!ready && (
        <p className="rack-lights-hint">{t('rackLights.walkNeedsRow', 'Mark the first and the last LED of a row to light its places.')}</p>
      )}
      <div className="rack-lights-grid" style={{ '--rack-lights-cols': width }} role="group" aria-label={t('rackLights.gridLabel', 'Places of the rack')}>
        {rows.flatMap((r) => r.places.map((p) => {
          const classes = ['rack-lights-cell'];
          if (bottles.has(p)) classes.push('has-bottle');
          if (unusable.has(p)) classes.push('is-unusable');
          if (p === place) classes.push('is-current');
          return (
            <button key={p} type="button" className={classes.join(' ')} onClick={() => onPick(p)} title={label(p)} aria-label={label(p)} aria-pressed={p === place}>
              {p}{nudges[p] || sizes[p] ? '*' : ''}
            </button>
          );
        }))}
      </div>
      <div className="rack-lights-walk-bar">
        <button type="button" className="btn btn-secondary btn-small" onClick={() => step(-1)} disabled={!order.length}>
          {t('rackLights.previous', '◀ Previous')}
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => step(1)} disabled={!order.length}>
          {t('rackLights.next', 'Next ▶')}
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => onNudge(-1)} disabled={!canLight || place == null}>
          {t('rackLights.nudgeBack', 'Nudge −1')}
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => onNudge(1)} disabled={!canLight || place == null}>
          {t('rackLights.nudgeOn', 'Nudge +1')}
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => onWiden(-1)} disabled={!canLight || place == null}>
          {t('rackLights.narrower', 'Narrower −1 LED')}
        </button>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => onWiden(1)} disabled={!canLight || place == null}>
          {t('rackLights.wider', 'Wider +1 LED')}
        </button>
      </div>
      {place != null && (
        <p className="rack-lights-place" role="status">
          {[label(place), lit, nudged, widened].filter(Boolean).join(DOT)}
        </p>
      )}
      {left > 0 && (
        <p className="rack-lights-hint">
          {t('rackLights.leftOut', { count: left, defaultValue: left === 1 ? '1 place in a top layer or a back row is not lit yet.' : '{{count}} places in top layers or back rows are not lit yet.' })}
        </p>
      )}
    </section>
  );
}
