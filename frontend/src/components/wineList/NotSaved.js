import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import ActionNotice from '../ActionNotice';
import { LIST_CHANGED } from '../../hooks/useWineListAutosave';
import { friendlyError } from '../../utils/friendlyError';
import { reasonNotSaved } from '../../utils/wineListNotSaved';

/**
 * In the wine list editor, after a save the server refused or could not carry
 * out: why, wherever on the page the member is, and for as long as it is so.
 *
 * When somebody else changed the list, nothing more can be saved, and there is a
 * way on: `onLoadNewer` puts the list as it is now on the page, in place of what
 * was typed since. Only pressing the button does that, and when the list cannot
 * be read (`onLoadNewer` throws) what was typed is still there.
 */
function NotSaved({ failure, wines, onLoadNewer }) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [notLoaded, setNotLoaded] = useState(null);

  if (failure.body?.code !== LIST_CHANGED) {
    return <ActionNotice message={t('wineLists.saveRefused', { reason: reasonNotSaved(failure, wines, t) })} />;
  }

  const loadNewer = async () => {
    setLoading(true);
    setNotLoaded(null);
    try {
      await onLoadNewer();
    } catch (err) {
      setNotLoaded(err);
      setLoading(false);
    }
  };

  return (
    <ActionNotice message={t('wineLists.changedElsewhere')}>
      {notLoaded && <p>{friendlyError(notLoaded, t)}</p>}
      <button type="button" className="btn btn-small btn-secondary" onClick={loadNewer} disabled={loading}>
        {loading ? t('common.loading') : t('wineLists.loadNewer')}
      </button>
    </ActionNotice>
  );
}

export default NotSaved;
