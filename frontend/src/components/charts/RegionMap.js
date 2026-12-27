import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ComposableMap, Geographies, Geography } from 'react-simple-maps';
import worldData from 'world-atlas/countries-50m.json';
import useTaxonomyNames from '../../hooks/useTaxonomyNames';
import { formatNumber } from '../../utils/appLocale';
import { NUM_TO_A2 } from '../../utils/isoCountryCodes';
import { closerView, dotsOf, firstView, fit, labelsOf, viewsOf } from '../../utils/regionMap';
import { taxonomyName } from '../../utils/taxonomyName';
import './RegionMap.css';

const ANTARCTICA = '010';
const NARROW = 520; // a phone: smaller dots, and no list beside the map
const LISTED = 8;

const useWidth = () => {
  const ref = useRef(null);
  const [width, setWidth] = useState(720);
  useEffect(() => {
    const measure = () => { if (ref.current?.clientWidth) setWidth(ref.current.clientWidth); };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watcher = new ResizeObserver(measure);
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, []);
  return [ref, width];
};

// The countries, drawn anew only when the view changes and not with every dot that is chosen.
const Countries = memo(function Countries({ own }) {
  return (
    <Geographies geography={worldData}>
      {({ geographies }) => geographies.filter((geo) => String(geo.id) !== ANTARCTICA).map((geo) => (
        <Geography key={geo.rsmKey} geography={geo} tabIndex={-1} aria-hidden="true" className={own.has(NUM_TO_A2[String(geo.id)]) ? 'region-map-country is-own' : 'region-map-country'} />
      ))}
    </Geographies>
  );
});

/**
 * A member's bottles on the map by region: a dot on each, bigger the more there are. The
 * world, its parts and its countries are views to choose, so that no finger has to pinch a
 * map; dots that would cover each other are one with a number, and a tap on it goes closer
 * (utils/regionMap). `regionMap` and `byCountry` are those of GET /api/stats/overview, and
 * `onShow(place)` opens the bottles of one region.
 */
export default function RegionMap({ regionMap, byCountry, onShow }) {
  const { t } = useTranslation();
  const names = useTaxonomyNames();
  const [ref, width] = useWidth();
  const views = useMemo(() => viewsOf(regionMap.places), [regionMap.places]);
  const [viewKey, setViewKey] = useState(null);
  const view = views.find((one) => one.key === viewKey) || firstView(views);
  const [chosen, setChosen] = useState(null);

  const isNarrow = width < NARROW;
  const height = Math.round(width * (view.kind === 'world' ? 0.5 : (isNarrow ? 1 : 0.66)));
  const size = isNarrow ? { min: 4, max: 15 } : { min: 5, max: 24 };
  const pad = size.max + 10;
  const own = useMemo(() => new Set(byCountry.map((country) => country.code).filter(Boolean)), [byCountry]);
  const { dots, frame } = useMemo(
    () => ({ dots: dotsOf(view, { width, height, pad }, size), frame: fit(view, { width, height, pad }) }),
    [view, width, height, pad], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const nameOf = (place) => taxonomyName({ _id: place.id, name: place.name }, names);
  const countryOf = (place) => taxonomyName(place.country, names);
  const bottles = (count) => t('statistics.worldMap.bottle', { count });
  // The dot with the chosen region; before a choice, the one with the most bottles.
  const picked = dots.find((dot) => dot.places.some((place) => place.id === chosen)) || dots[0];
  const labels = view.kind === 'country' ? labelsOf(dots, { width, height }, nameOf) : [];

  // The chosen view in the middle of its row, where the row is one to push sideways.
  const viewRow = useRef(null);
  useEffect(() => {
    const row = viewRow.current;
    const on = row?.querySelector('.active');
    if (on) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
  }, [view.key]);

  const viewName = (one) => {
    switch (one.of) {
      case null: return t('statistics.regionMap.world', 'World');
      case 'europe': return t('statistics.regionMap.europe', 'Europe');
      case 'northAmerica': return t('statistics.regionMap.northAmerica', 'North America');
      case 'southAmerica': return t('statistics.regionMap.southAmerica', 'South America');
      case 'africa': return t('statistics.regionMap.africa', 'Africa');
      case 'westAsia': return t('statistics.regionMap.westAsia', 'Western Asia');
      case 'asia': return t('statistics.regionMap.asia', 'Asia');
      case 'oceania': return t('statistics.regionMap.oceania', 'Oceania');
      default: return countryOf(one.places[0]);
    }
  };

  const go = (key, place = null) => { setViewKey(key); setChosen(place); };
  const closerOf = (dot) => (dot.places.length > 1 ? closerView(views, view, dot.places) : null);
  const pick = (dot) => {
    const closer = closerOf(dot);
    if (closer) go(closer.key, dot.places[0].id);
    else setChosen(dot.places[0].id);
  };
  // From the list, out of the world view: to the part of it where the region has its own dot.
  const pickPlace = (place) => {
    const near = view.kind === 'world' ? closerView(views, view, [place]) : null;
    if (near) go(near.key, place.id);
    else setChosen(place.id);
  };
  // What the card names: each region of the dot, or the view they are in when that is closer.
  const closer = closerOf(picked);
  const rows = closer
    ? [{ key: closer.key, name: viewName(closer), under: `${t('statistics.regionMap.regions', { count: picked.places.length })} · ${bottles(picked.count)}`, words: t('statistics.regionMap.closer', 'Come closer'), act: () => pick(picked) }]
    : picked.places.map((place) => ({ key: place.id, name: nameOf(place), under: `${countryOf(place)} · ${bottles(place.count)}`, words: t('statistics.regionMap.show', 'See these wines'), act: () => onShow(place) }));
  const dotName = (dot) => (dot.places.length > 1
    ? `${dot.places.map(nameOf).join(', ')}: ${bottles(dot.count)}`
    : `${nameOf(dot.places[0])}, ${countryOf(dot.places[0])}: ${bottles(dot.count)}`);

  return (
    <div className="region-map">
      {views.length > 1 && (
        <div ref={viewRow} className="region-map-views" role="group" aria-label={t('statistics.regionMap.views', 'Part of the map')}>
          {views.map((one) => (
            <button key={one.key} type="button" className={`region-map-view${one.key === view.key ? ' active' : ''}`} aria-pressed={one.key === view.key} onClick={() => go(one.key)}>
              {viewName(one)}
            </button>
          ))}
        </div>
      )}

      <div className="region-map-columns">
        <div>
          <div ref={ref} className="region-map-frame">
            <ComposableMap width={width} height={height} projection="geoMercator" projectionConfig={frame} style={{ width: '100%', height: 'auto', display: 'block' }}>
              <Countries own={own} />
              {dots.map((dot) => (
                <g
                  key={dot.id}
                  role="button"
                  tabIndex={0}
                  aria-label={dotName(dot)}
                  aria-pressed={dot === picked}
                  className={`region-map-dot${dot === picked ? ' is-picked' : ''}`}
                  transform={`translate(${dot.x.toFixed(1)}, ${dot.y.toFixed(1)})`}
                  onClick={() => pick(dot)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(dot); } }}
                >
                  {/* A finger needs more than a small dot. */}
                  <circle r={Math.max(dot.r, 14)} className="region-map-reach" />
                  {dot === picked && <circle r={dot.r + 4} className="region-map-ring" />}
                  <circle r={dot.r} className="region-map-point" />
                  {dot.places.length > 1 && <text dy="0.35em" className="region-map-number">{formatNumber(dot.places.length)}</text>}
                </g>
              ))}
              {labels.map((label) => <text key={label.id} x={label.x} y={label.y} className="region-map-label" aria-hidden="true">{label.name}</text>)}
            </ComposableMap>
          </div>

          <ul className="region-map-picked" aria-live="polite">
            {rows.map((row) => (
              <li key={row.key}>
                <span>
                  <strong>{row.name}</strong>
                  <span className="region-map-quiet">{row.under}</span>
                </span>
                <button type="button" className="region-map-show" onClick={row.act}>{row.words} ›</button>
              </li>
            ))}
          </ul>
        </div>

        <ol className="region-map-list">
          {view.places.slice(0, LISTED).map((place) => (
            <li key={place.id}>
              <button type="button" aria-pressed={!closer && picked.places.includes(place)} onClick={() => pickPlace(place)}>
                <span>{nameOf(place)}{view.kind !== 'country' && <> <span className="region-map-quiet">{countryOf(place)}</span></>}</span>
                <strong>{formatNumber(place.count)}</strong>
              </button>
            </li>
          ))}
        </ol>
      </div>

      {regionMap.notOnMap > 0 && (
        <p className="region-map-quiet region-map-missing">
          {t('statistics.regionMap.missing', { count: regionMap.notOnMap })}
        </p>
      )}
    </div>
  );
}
