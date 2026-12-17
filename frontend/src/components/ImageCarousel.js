import { useState } from 'react';
import './ImageCarousel.css';
import AuthImage from './AuthImage';
import { API_URL } from '../api/apiConstants';
import { useTranslation } from 'react-i18next';
import { formatVintage } from '../utils/vintage';
import Icon from './Icon';
import { ChevronLeft, ChevronRight, Flag, Star, Trash2 } from 'lucide-react';

// The owner's own photo carries its review state as a small pill, so a photo
// still waiting is never taken for a rejected one. Other people's photos only
// reach a gallery once published, so the pill is for `mine` rows only;
// rejected rows never reach the carousel.
const PHOTO_STATE = { uploaded: 'queued', processing: 'processing', processed: 'review', approved: 'published' };
const STATE_FALLBACK = { queued: 'Queued', processing: 'Processing…', review: 'Awaiting review', published: 'Published' };

// `onAdjustLabel(image)`: open the label-crop editor for a photo — offered on
// the viewer's own photos, and on every photo when `canCurate` (a sommelier or
// admin fixing a reported crop).
// `onSetSide(image, side)`: mark one of the viewer's own photos as the front or
// the back label — a back label is never the bottle's picture on the cards.
function ImageCarousel({ images, size = 'medium', vintage, defaultImageId, onSetDefault, currentUserId, onDelete, onReport, onAdjustLabel, onSetSide, canCurate = false }) {
  const { t } = useTranslation();
  const [currentIndex, setCurrentIndex] = useState(0);

  if (!images || images.length === 0) return null;

  // Clamp against a stale index — the images array can shrink between
  // refreshes (e.g. an image rejected server-side) while a high index is
  // still in state, and images[currentIndex] would be undefined.
  const index = Math.min(currentIndex, images.length - 1);

  const goToPrev = () => {
    setCurrentIndex(index === 0 ? images.length - 1 : index - 1);
  };

  const goToNext = () => {
    setCurrentIndex(index === images.length - 1 ? 0 : index + 1);
  };

  const currentImage = images[index];
  const src = currentImage.processedUrl || currentImage.originalUrl || null;
  // A row with no URL (a rejected tombstone that slipped through) renders an
  // empty frame instead of throwing — AuthImage treats a null src as nothing
  // to show. Throwing here unmounts the entire host page via the ErrorBoundary.
  const fullSrc = !src ? null : (src.startsWith('http') ? src : `${API_URL}${src}`);
  const isDefault = defaultImageId && currentImage._id === defaultImageId;

  return (
    <div className={`image-carousel carousel-${size}`}>
      <div className="carousel-viewport">
        <AuthImage
          src={fullSrc}
          alt={t('imageCarousel.alt', 'Wine bottle')}
          className="carousel-image"
          onError={(e) => { e.target.style.display = 'none'; }}
        />
        {(() => {
          const mine = currentImage.mine === true || (currentUserId && currentImage.uploadedBy != null && String(currentImage.uploadedBy) === String(currentUserId));
          const state = mine ? PHOTO_STATE[currentImage.status] : null;
          return state ? (
            <div className={`badge carousel-state carousel-state-${state}`} role="status">
              {t(`imageGallery.state.${state}`, STATE_FALLBACK[state])}
            </div>
          ) : null;
        })()}
        {currentImage.credit && (
          <div className="carousel-credit">© {currentImage.credit}</div>
        )}
        {/* A wine-level photo of ANOTHER vintage says which year it shows:
            the year on the label is not this
            bottle's. Same-vintage and untagged photos carry nothing. */}
        {vintage && currentImage.vintage && String(currentImage.vintage) !== String(vintage) && (
          <div className="badge carousel-vintage" role="note">
            {t('imageGallery.otherVintage', '{{vintage}} label', { vintage: formatVintage(currentImage.vintage, t) })}
          </div>
        )}
        {/* Removing a photo. Which verb you get depends on
            whether the photo is still only yours: once it is the wine's
            picture in the shared registry, taking it down changes other
            people's pages, so it becomes a report an admin decides. */}
        {(onDelete || onReport) && (() => {
          // The gallery says `mine` itself (uploader ids do not travel); the
          // uploadedBy comparison stays for an older payload shape.
          const mine = currentImage.mine === true || (currentUserId && currentImage.uploadedBy != null && String(currentImage.uploadedBy) === String(currentUserId));
          const canDelete = mine && !currentImage.assignedToWine;
          // Without the default star it takes the corner, not the star's
          // place-keeping spot over the status badge.
          const actionClass = `carousel-action-btn${onSetDefault ? '' : ' carousel-action-btn--corner'}`;
          if (canDelete && onDelete) {
            return (
              <button
                type="button"
                className={actionClass}
                onClick={() => onDelete(currentImage)}
                aria-label={t('imageCarousel.delete', 'Delete this photo')}
                title={t('imageCarousel.delete', 'Delete this photo')}
              >
                <Icon icon={Trash2} size={15} />
              </button>
            );
          }
          if (!onReport) return null;
          return (
            <button
              type="button"
              className={actionClass}
              onClick={() => onReport(currentImage)}
              aria-label={t('imageCarousel.report', 'Report this photo')}
              title={t('imageCarousel.report', 'Report this photo')}
            >
              <Icon icon={Flag} size={15} />
            </button>
          );
        })()}
        {onAdjustLabel && (() => {
          const mine = currentImage.mine === true || (currentUserId && currentImage.uploadedBy != null && String(currentImage.uploadedBy) === String(currentUserId));
          if (!(mine || canCurate) || !currentImage.processedUrl || currentImage.kind === 'label-scan') return null;
          // Left of the star and the delete/report control, whichever are shown.
          const before = (onSetDefault ? 1 : 0) + ((onDelete || onReport) ? 1 : 0);
          return (
            <button
              type="button"
              className="carousel-action-btn carousel-label-btn"
              style={{ right: `${6 + 38 * before}px` }}
              onClick={() => onAdjustLabel(currentImage)}
              aria-label={t('imageCarousel.adjustLabel')}
              title={t('imageCarousel.adjustLabel')}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M6 2v14a2 2 0 0 0 2 2h14" /><path d="M18 22V8a2 2 0 0 0-2-2H2" />
              </svg>
            </button>
          );
        })()}
        {onSetSide && (() => {
          const mine = currentImage.mine === true || (currentUserId && currentImage.uploadedBy != null && String(currentImage.uploadedBy) === String(currentUserId));
          if (!mine || currentImage.kind === 'label-scan') return null;
          const back = currentImage.side === 'back';
          // A chip that names the side the photo shows; a tap switches it.
          return (
            <button
              type="button"
              className={`carousel-side-btn${back ? ' is-back' : ''}${currentImage.credit ? ' carousel-side-btn--above-credit' : ''}`}
              onClick={() => onSetSide(currentImage, back ? 'front' : 'back')}
              aria-label={back ? t('imageCarousel.sideBackAction') : t('imageCarousel.sideFrontAction')}
              title={back ? t('imageCarousel.sideBackAction') : t('imageCarousel.sideFrontAction')}
            >
              {back ? t('imageCarousel.sideBack') : t('imageCarousel.sideFront')}
            </button>
          );
        })()}
        {onSetDefault && (
          <button
            type="button"
            className={`carousel-default-btn ${isDefault ? 'is-default' : ''}`}
            onClick={() => onSetDefault(isDefault ? null : currentImage._id)}
            aria-label={isDefault ? 'Remove as default' : 'Set as default image'}
          >
            <Icon icon={Star} fill={isDefault ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>

      {images.length > 1 && (
        <>
          <button className="carousel-btn carousel-prev" onClick={goToPrev} type="button" aria-label={t('imageCarousel.previous', 'Previous image')}>
            <Icon icon={ChevronLeft} size={20} />
          </button>
          <button className="carousel-btn carousel-next" onClick={goToNext} type="button" aria-label={t('imageCarousel.next', 'Next image')}>
            <Icon icon={ChevronRight} size={20} />
          </button>
          <div className="carousel-dots">
            {images.map((img, i) => (
              <button
                key={i}
                type="button"
                className={`carousel-dot ${i === index ? 'active' : ''} ${defaultImageId && img._id === defaultImageId ? 'is-default' : ''}`}
                onClick={() => setCurrentIndex(i)}
                aria-label={t('imageCarousel.goTo', 'Go to image {{n}}', { n: i + 1 })}
                aria-current={i === index ? 'true' : undefined}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export default ImageCarousel;
