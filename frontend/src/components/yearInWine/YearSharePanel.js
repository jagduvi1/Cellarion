import { useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toBlob } from 'html-to-image';
import YearShareCard from './YearShareCard';

// 360 × 450 CSS px at 3× = 1080 × 1350 (components/yearInWine/YearShareCard).
const EXPORT = { pixelRatio: 3, cacheBust: true };

/**
 * Share the year as a picture (pages/YearInWine, under the cards). It goes
 * without what it cost unless the member picks "with", and that choice is
 * there only once the cost card is open: a picture never shows a figure its
 * owner chose not to see. The picture is made in the browser (html-to-image);
 * nothing is sent anywhere unless the member shares it.
 */
export default function YearSharePanel({ y, names, money }) {
  const { t } = useTranslation();
  const [wantCost, setWantCost] = useState(false);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const cardRef = useRef(null);
  const costOpen = money === 'shown';
  const withCost = !!y.money && costOpen && wantCost;
  const fileName = `cellarion-year-in-wine-${y.year}.png`;

  const makeFile = async () => {
    const blob = await toBlob(cardRef.current, EXPORT);
    if (!blob) throw new Error('No picture');
    return new File([blob], fileName, { type: 'image/png' });
  };

  const download = (file) => {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.download = fileName;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const run = async (share) => {
    if (!cardRef.current || working) return;
    setWorking(true);
    setFailed(false);
    try {
      const file = await makeFile();
      if (share && navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ title: t('yearInWine.title'), files: [file] });
        } catch (err) {
          // Closing the share sheet is not a failure, and is not answered
          // with a download the member did not ask for.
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
    <section className="yiw-share">
      <h2 className="yiw-share-title">{t('yearInWine.share.title')}</h2>
      <p className="yiw-share-note">{t('yearInWine.share.private')}</p>
      {y.money && (
        <fieldset className="yiw-share-options">
          <label>
            <input type="radio" name="yiw-cost" checked={!withCost} onChange={() => setWantCost(false)} />
            {t('yearInWine.share.withoutCost')}
          </label>
          <label>
            <input type="radio" name="yiw-cost" checked={withCost} disabled={!costOpen} onChange={() => setWantCost(true)} />
            {t('yearInWine.share.withCost')}
          </label>
          {!costOpen && <p className="yiw-share-note">{t('yearInWine.share.costCovered')}</p>}
        </fieldset>
      )}
      <div className="yiw-share-preview" aria-label={t('yearInWine.share.preview')} role="img">
        <YearShareCard ref={cardRef} y={y} names={names} withCost={withCost} />
      </div>
      <div className="yiw-share-actions">
        {typeof navigator.share === 'function' && (
          <button type="button" className="btn btn-primary" onClick={() => run(true)} disabled={working}>
            {working ? t('yearInWine.share.working') : t('yearInWine.share.share')}
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={() => run(false)} disabled={working}>
          {working ? t('yearInWine.share.working') : t('yearInWine.share.download')}
        </button>
      </div>
      {failed && <p className="yiw-share-error" role="alert">{t('yearInWine.share.failed')}</p>}
    </section>
  );
}
