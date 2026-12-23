import { useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import ConfirmModal from '../ConfirmModal';
import { useAuth } from '../../contexts/AuthContext';
import { deleteTasting } from '../../api/tastings';

/**
 * "Delete this tasting", for its host at every stage: at the foot of the
 * setup, and of the host's side once it has started. It asks first.
 * `onDeleted` is called when it is gone.
 */
export default function DeleteTasting({ tasting, act, onDeleted }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const [asking, setAsking] = useState(false);
  if (!tasting.can.delete) return null;
  return (
    <>
      <button type="button" className="tasting-link-btn tasting-danger-link" onClick={() => setAsking(true)}>{t('tastings.setup.delete', 'Delete this tasting')}</button>
      {asking && (
        <div className="tasting-dialog">
          <ConfirmModal
            title={t('tastings.setup.delete', 'Delete this tasting')}
            message={t('tastings.setup.deleteConfirm', 'The tasting and everything in it is deleted for everyone. Bottles in your cellar are not touched.')}
            onConfirm={async () => { const body = await act(deleteTasting(apiFetch, tasting.id)); setAsking(false); if (body) onDeleted(); }}
            onCancel={() => setAsking(false)}
          />
        </div>
      )}
    </>
  );
}

DeleteTasting.propTypes = {
  tasting: PropTypes.object.isRequired,
  act: PropTypes.func.isRequired,
  onDeleted: PropTypes.func.isRequired,
};
