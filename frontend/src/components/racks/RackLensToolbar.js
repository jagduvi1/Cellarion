import { useTranslation } from 'react-i18next';
import { getLensLegend } from '../../utils/rackLens';
import LightsLensSwitch, { LightsLensNote } from './LightsLensSwitch';

// The search box, the "Color by" lens tabs, the rack tools menu and the
// legend above a rack, and "Show on lights" when the cellar's lights can.
// State comes from `useRackLens`; the Racks page leaves this out for shelves
// and wine cabinets drawn in 3D.
//
// The search, the tabs and the switch wrap inside `.rack-lens-controls`; the
// tools menu stays outside it, so it always ends the first row (its menu opens
// leftwards and must have the row to open into).
export default function RackLensToolbar({ lens, setLens, rackSearch, setRackSearch, searchActive, toolsMenu, canEdit, lights }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="rack-lens-toolbar">
        <div className="rack-lens-controls">
          <div className="rack-lens-search-wrap">
            <svg className="rack-lens-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input
              type="search"
              className="rack-lens-search"
              placeholder={t('rackLens.searchPlaceholder', 'Find in racks…')}
              aria-label={t('rackLens.searchPlaceholder', 'Find in racks…')}
              value={rackSearch}
              onChange={e => setRackSearch(e.target.value)}
            />
            {searchActive && (
              <button
                type="button"
                className="rack-lens-search-clear"
                onClick={() => setRackSearch('')}
                aria-label={t('common.clear', 'Clear')}
              >
                ×
              </button>
            )}
          </div>
          <div className="rack-lens-segment" role="tablist" aria-label={t('rackLens.colorBy', 'Color by')}>
            <button role="tab" aria-selected={lens === 'type'} className={`rack-lens-segment-btn ${lens === 'type' ? 'active' : ''}`} onClick={() => setLens('type')}>
              {t('rackLens.lensType', 'Wine type')}
            </button>
            <button role="tab" aria-selected={lens === 'maturity'} className={`rack-lens-segment-btn ${lens === 'maturity' ? 'active' : ''}`} onClick={() => setLens('maturity')}>
              {t('rackLens.lensMaturity', 'Drink window')}
            </button>
            <button role="tab" aria-selected={lens === 'age'} className={`rack-lens-segment-btn ${lens === 'age' ? 'active' : ''}`} onClick={() => setLens('age')}>
              {t('rackLens.lensAge', 'Bottle age')}
            </button>
            <button role="tab" aria-selected={lens === 'rating'} className={`rack-lens-segment-btn ${lens === 'rating' ? 'active' : ''}`} onClick={() => setLens('rating')}>
              {t('rackLens.lensRating', 'My rating')}
            </button>
          </div>
          <LightsLensSwitch lights={lights} />
        </div>
        {toolsMenu}
      </div>
      <LightsLensNote lights={lights} />
      <div className="rack-lens-legend" aria-hidden="true">
        {getLensLegend(lens).map(e => (
          <span key={e.tKey} className="rack-lens-chip">
            <span className="rack-lens-dot" style={{ background: e.fill }} />
            {t(e.tKey)}
          </span>
        ))}
      </div>
      {canEdit && (
        <p className="rack-drag-hint">
          {t('rackLens.dragHintMove', 'Tip: drag a bottle to an empty slot to move it, onto another bottle to swap them — or tap the bottle and choose Move.')}
        </p>
      )}
    </>
  );
}
