import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import AuthImage from './AuthImage';
import BottlePlaceholder from './BottlePlaceholder';
import { RETURNING } from '../utils/useBackHere';
import { backLabel as backLabelText } from '../utils/backLabel';
import { swatchType, wineTypeLabel } from '../utils/wineColour';
import './WineHeader.css';

/**
 * The top of the vintage page and the bottle page (early access, flag
 * wineHeader): the wine first, the same way on both.
 *
 *   back-link row ............................ actions (desktop)
 *   [photo]  Name 2021
 *            Producer · Region · Country
 *            [Vintage|Bottle] [type]
 *            the bottle count, or the slot and the link to the vintage
 *
 * The photo sits in a fixed box, so the text starts at the same place with a
 * photo and with the drawn bottle. Tapping a photo calls onOpenPhoto: the page
 * shows its gallery, where "Set as default", the credit and "Pending review"
 * live. Without a photo the drawn bottle is not a button; "Add a photo" is in
 * the page's ⋮ menu.
 *
 * Only the view: what the page saves is the same with and without the flag.
 * The two pills reuse .page-kind and .wine-type-pill from BottleDetail.css,
 * which both pages import.
 *
 *   backTo, backState, backLabel — the back link
 *   actions        — the page's action buttons, beside the back link
 *   badge          — the early-access strip, under the wine (the wine stays first)
 *   title          — the name and vintage (the h1)
 *   titleExtra     — a node after the h1 (the share button)
 *   userColor      — the cellar's accent on the h1
 *   origin         — producer · region · country (a node)
 *   kind           — "Vintage" or "Bottle"
 *   wine           — for the type pill and the drawn bottle
 *   vintage        — for the drawn bottle
 *   line           — the last line (a node), or nothing
 *   photoSrc       — the photo to show, by the page's own rule
 *   onOpenPhoto    — open the gallery; without it the photo is not a button
 *   loading        — a skeleton in place of the wine
 */
export default function WineHeader({
  backTo, backState = RETURNING, backLabel, actions, badge,
  title, titleExtra, userColor, origin, kind, wine, vintage, line,
  photoSrc, onOpenPhoto, loading,
}) {
  const { t } = useTranslation();
  // A photo that fails to load falls back to the drawn bottle; remembered by
  // address, so a new photo is tried again.
  const [failedSrc, setFailedSrc] = useState(null);
  const showPhoto = !!photoSrc && photoSrc !== failedSrc;

  const picture = showPhoto ? (
    <AuthImage src={photoSrc} alt="" className="wine-header-img" thumb onError={() => setFailedSrc(photoSrc)} />
  ) : (
    <BottlePlaceholder wine={wine} vintage={vintage} compact />
  );

  return (
    <header className="wine-header">
      <div className="wine-header-top">
        <Link to={backTo} state={backState} className="back-link">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
          {backLabelText(backLabel)}
        </Link>
        {actions && <div className="wine-header-actions">{actions}</div>}
      </div>
      {loading ? (
        <div className="wine-header-main" aria-hidden="true">
          <div className="wine-header-photo" />
          <div className="wine-header-text"><div className="wine-header-skeleton" /></div>
        </div>
      ) : (
        <div className="wine-header-main">
          {showPhoto && onOpenPhoto ? (
            <button type="button" className="wine-header-photo wine-header-photo--button" onClick={onOpenPhoto} aria-label={t('wineHeader.openPhotos', 'Show the photos')}>
              {picture}
            </button>
          ) : (
            <div className="wine-header-photo">{picture}</div>
          )}
          <div className="wine-header-text">
            <div className="wine-header-title-row">
              <h1 className={userColor ? 'cellar-accent-border' : ''} style={userColor ? { '--cellar-color': userColor } : undefined}>
                {title}
              </h1>
              {titleExtra}
            </div>
            {origin && <p className="wine-header-origin">{origin}</p>}
            <div className="wine-header-pills">
              {kind && <span className="page-kind">{kind}</span>}
              {(wine?.type || wine?.nonWine) && <span className={`wine-type-pill ${swatchType(wine)}`}>{wineTypeLabel(wine, t)}</span>}
            </div>
            {line && <p className="wine-header-line">{line}</p>}
          </div>
        </div>
      )}
      {badge}
    </header>
  );
}
