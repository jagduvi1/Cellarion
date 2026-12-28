import { useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { toBlob } from 'html-to-image';
import { Share2 } from 'lucide-react';
import Icon from '../Icon';
import TastingShareCard from './TastingShareCard';
import cutToFit from './cutToFit';

// 360 × 450 CSS px at 3× = 1080 × 1350 (components/tastings/TastingShareCard).
const EXPORT = { pixelRatio: 3, cacheBust: true };
const FILE_NAME = 'cellarion-tasting.png';

const download = (file) => {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.download = FILE_NAME;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/**
 * "Share the result", under the final results (components/tastings/
 * TastingResults), for everyone in the tasting, guests included: the first
 * three wines, or the first of each ranked flight, as a picture. It goes to the phone's share sheet where the
 * browser can hand it a file, and is downloaded otherwise. The picture is
 * made in the browser (html-to-image) from a card that waits outside the
 * page; nothing is sent anywhere unless the person shares it.
 */
export default function TastingShare({ tasting, podium }) {
  const { t } = useTranslation();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const cardRef = useRef(null);

  const share = async () => {
    if (!cardRef.current || working) return;
    setWorking(true);
    setFailed(false);
    try {
      cardRef.current.querySelectorAll('.tasting-share-cut').forEach(cutToFit);
      const blob = await toBlob(cardRef.current, EXPORT);
      if (!blob) throw new Error('No picture');
      const file = new File([blob], FILE_NAME, { type: 'image/png' });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ title: tasting.name, files: [file] });
        } catch (err) {
          // Closing the share sheet is not a failure, and is not answered
          // with a download the person did not ask for.
          if (err?.name !== 'AbortError') download(file);
        }
      } else {
        download(file);
      }
    } catch {
      setFailed(true);
    }
    setWorking(false);
  };

  return (
    <div className="tasting-share">
      <button type="button" className="btn btn-secondary" onClick={share} disabled={working}>
        <Icon icon={Share2} size="sm" /> {working ? t('yearInWine.share.working') : t('tastings.share.button', 'Share the result')}
      </button>
      {failed && <p className="alert alert-error" role="alert">{t('yearInWine.share.failed')}</p>}
      <div className="tasting-share-outside" aria-hidden="true">
        <TastingShareCard ref={cardRef} tasting={tasting} podium={podium} />
      </div>
    </div>
  );
}

TastingShare.propTypes = {
  tasting: PropTypes.object.isRequired,
  podium: PropTypes.arrayOf(PropTypes.object).isRequired,
};
