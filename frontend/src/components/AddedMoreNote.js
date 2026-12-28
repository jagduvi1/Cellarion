import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatVintage } from '../utils/vintage';

/**
 * What a page says after AddMoreBottlesModal: how many bottles were added, of which year
 * when it is another one than `ownVintage`, and, in a cellar with racks, the way to give
 * them their slots now (the placing mode of pages/CellarRacks).
 */
export default function AddedMoreNote({ count, vintage, ownVintage, ids, cellarId, hasRacks }) {
  const { t } = useTranslation();
  const words = vintage && vintage !== ownVintage
    ? t('bottleDetail.addMore.successOtherVintage', { count, vintage: formatVintage(vintage, t) })
    : t('bottleDetail.addMore.success', { count });
  return (
    <>
      {words}
      {hasRacks && ids.length > 0 && (
        <> <Link to={`/cellars/${cellarId}/racks`} state={{ placeQueue: ids }}>{t('bottleDetail.placeInRack', 'Place in a rack')}</Link></>
      )}
    </>
  );
}
