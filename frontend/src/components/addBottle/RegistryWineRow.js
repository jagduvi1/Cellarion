import WineImage from '../WineImage';
import { swatchType, wineTypeLabel } from '../../utils/wineColour';

/**
 * One wine from the shared registry that this self-hosted install does not
 * hold yet (Registry Bridge): plain strings, no _id until it is copied in.
 * Picking it calls onPick, which copies it (POST /api/bridge/adopt) and
 * selects the local copy. Used by Add bottle and Add to wishlist, in their
 * name search and under a label scan; each page passes its own wording.
 */
export default function RegistryWineRow({ item, onPick, adopting, showCredit, badgeLabel, pickLabel, adoptingLabel, t }) {
  const pick = () => onPick(item);
  return (
    <div className="wine-row registry-wine-row" onClick={pick} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } }}>
      <WineImage
        image={item.image} alt={item.name} className="wine-row-image" wrapClass="wine-row-img-wrap"
        {...(showCredit ? { credit: item.imageCredit, creditClass: 'wine-row-credit' } : {})}
        wineType={swatchType(item)} placeholder="wine-row-placeholder"
      />
      <div className="wine-info">
        <h3>{item.name} <span className="badge registry-badge">{badgeLabel}</span></h3>
        <p className="producer">{item.producer}</p>
        <div className="wine-meta">
          {item.country && <span className="wine-meta-place">{item.country}</span>}
          {item.region && <span className="wine-meta-place">{item.region}</span>}
          {(item.type || item.nonWine) && <span className={`badge wine-type-pill ${swatchType(item)}`}>{wineTypeLabel(item, t)}</span>}
        </div>
        {item.grapes?.length > 0 && (
          <p className="wine-grapes">{item.grapes.join(', ')}</p>
        )}
      </div>
      <button className="btn btn-primary btn-small" disabled={adopting}>
        {adopting ? adoptingLabel : pickLabel}
      </button>
    </div>
  );
}
