import { memo } from 'react';
import { ComposableMap, Geographies, Geography } from 'react-simple-maps';
import worldData from 'world-atlas/countries-110m.json';
import { NUM_TO_A2 } from '../../utils/isoCountryCodes';

/**
 * The world with the countries drunk from lit, for the "world" card of Your
 * year in wine (components/yearInWine/YearCard). The same map data as the
 * Statistics page's chart (components/charts/WorldMapChart), without its
 * hover: here it is a drawing beside the same countries in words, so it is
 * hidden from a screen reader and none of its shapes takes the keyboard.
 * `codes` = the two-letter codes to light.
 */
function YearWorldMap({ codes }) {
  const lit = new Set(codes);
  return (
    <div className="yiw-world" aria-hidden="true">
      <ComposableMap
        width={800}
        height={400}
        projection="geoEqualEarth"
        projectionConfig={{ scale: 155 }}
        style={{ width: '100%', height: 'auto', display: 'block' }}
      >
        <Geographies geography={worldData}>
          {({ geographies }) => geographies.map((geo) => (
            <Geography
              key={geo.rsmKey}
              geography={geo}
              tabIndex={-1}
              className={lit.has(NUM_TO_A2[String(geo.id)]) ? 'is-lit' : ''}
            />
          ))}
        </Geographies>
      </ComposableMap>
    </div>
  );
}

export default memo(YearWorldMap);
