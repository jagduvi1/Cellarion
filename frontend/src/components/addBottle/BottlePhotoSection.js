import { useAuth } from '../../contexts/AuthContext';
import { deleteImage } from '../../api/images';
import ImageUpload from '../ImageUpload';
import ImageGallery from '../ImageGallery';
import Icon from '../Icon';
import { Camera } from 'lucide-react';

/**
 * The photo part of the bottle details: add a photo of this bottle, and the
 * note on what the registry already shows for the wine. The page owns the
 * uploaded photos and the barcode the wine was found by.
 */
export default function BottlePhotoSection({
  t, selectedWineId, registryHasPhotos, setWineImageCounts, photoPromptReady, selectedWine,
  setUploadedImages, foundByBarcode, barcode, startBarcodeScan,
}) {
  const { apiFetch } = useAuth();

  // A photo is on the server as soon as it is taken, before there is a bottle.
  // One the member removes is deleted there too: left behind it would wait for
  // review, and one uploaded with a chosen wine could be published. A failed
  // delete is not shown, since the photo is out of the form either way.
  const removePhoto = (imageId) => {
    setUploadedImages(prev => prev.filter(img => img._id !== imageId));
    deleteImage(apiFetch, imageId).then(res => {
      if (!res.ok && res.status !== 404) throw new Error(`the server answered ${res.status}`);
    }).catch(err => {
      console.error('Failed to delete a removed photo:', err);
    });
  };

  return (
    <>
      <div className="photo-section">
        <div className="photo-section-header">
          <Icon icon={Camera} size="lg" className="photo-section-icon" />
          <span className="photo-section-title">{t('addBottle.bottlePhotos')}</span>
        </div>
        {/* What the registry already holds for this wine. Shown BEFORE the
            uploader so a user who would have re-photographed a wine we can
            already illustrate can see that first. The prompt is softened,
            never removed: ~89% of the registry's official images started
            as a user's bottle photo, and most wines still have none. */}
        {selectedWineId && (
          // The wrapper's margin is applied only when something rendered:
          // ImageGallery returns null while loading and when empty, and
          // most wines have no photo, so an unconditional class left a
          // gap in the common case. Keyed so a wine switch remounts.
          <div className={registryHasPhotos ? 'photo-existing' : undefined}>
            <ImageGallery
              key={selectedWineId}
              wineDefinitionId={selectedWineId}
              size="small"
              onLoaded={(count) => setWineImageCounts(prev => ({ ...prev, [selectedWineId]: count }))}
            />
          </div>
        )}
        {photoPromptReady && (
          <p className="photo-section-lead">
            {registryHasPhotos ? t('addBottle.photosExisting') : t('addBottle.photosNone')}
          </p>
        )}
        <ImageUpload
          wineDefinitionId={selectedWine?._id}
          onUploadComplete={(img) => setUploadedImages(prev => [...prev, img])}
          onRemove={removePhoto}
          readyHint={t('addBottle.photoReadyHint')}
        />
        <p className="photo-section-notice">{t('addBottle.photosNotice')}</p>
      </div>

      {/* The registry learns barcodes only from bottles added with one, so
          ask — once, quietly, at the one step every add path reaches. Below
          the fields and the photo, next to the other way to help: a
          newcomer's first job here is the vintage. The thanks lands where
          the scan was asked for. */}
      {!foundByBarcode && (
        <div className="barcode-ask">
          {barcode ? (
            <p className="selected-wine-barcode-note">
              {t('addBottle.barcodeThanks', 'Thank you — the barcode is saved with this bottle, so the next member who scans it finds this wine straight away.')}
            </p>
          ) : (
            <div className="barcode-help">
              <p>{t('addBottle.barcodeHelp', "Help the community: we're building Cellarion's barcode list together, and it's still small. Scan the barcode on this bottle, and the next member who scans it will find this wine straight away.")}</p>
              <button type="button" className="btn btn-ghost btn-small" onClick={startBarcodeScan}>
                {t('addBottle.barcodeHelpBtn', 'Scan barcode')}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
