import { useState } from 'react';
import PropTypes from 'prop-types';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { useAuth } from '../../contexts/AuthContext';
import { useFeature } from '../../utils/featureFlags';
import { createTastingGroup } from '../../api/tastingGroups';
import { LIMITS } from '../../config/tastings';

/**
 * "Make a group of these people", for the host of a tasting that has none: it
 * asks what the group is called and goes to its page. Everyone who has joined
 * with an account is invited by it; the guests are no part of it.
 */
export default function MakeGroup({ tasting, act }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const navigate = useNavigate();
  const offered = useFeature('tastings');
  // What is in the name field while the question is open, else null.
  const [name, setName] = useState(null);
  const [making, setMaking] = useState(false);
  if (!offered) return null;

  const make = async (e) => {
    e.preventDefault();
    if (!name.trim() || making) return;
    setMaking(true);
    const body = await act(createTastingGroup(apiFetch, { name: name.trim(), fromTasting: tasting.id }));
    if (body && body.group) navigate(`/tastings/groups/${body.group.id}`);
    else setMaking(false);
  };

  return (
    <>
      <button type="button" className="tasting-link-btn" onClick={() => setName(tasting.name.slice(0, LIMITS.groupName).trim())}>
        {t('tastings.groups.fromTasting', 'Make a group of these people')}
      </button>
      {name !== null && (
        <Modal title={t('tastings.groups.fromTasting', 'Make a group of these people')} onClose={() => setName(null)}>
          <form onSubmit={make}>
            <label className="tasting-field">
              <span>{t('tastings.setup.name', 'Name')}</span>
              <input className="input" type="text" value={name} maxLength={LIMITS.groupName} onChange={(e) => setName(e.target.value)} disabled={making} />
            </label>
            <p className="help-text">{t('tastings.groups.fromTastingHelp', 'Everyone who has joined with an account gets an invitation. Guests are not included.')}</p>
            <div className="modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setName(null)}>{t('common.cancel', 'Cancel')}</button>
              <button type="submit" className="btn btn-primary" disabled={!name.trim() || making}>{t('common.create', 'Create')}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
MakeGroup.propTypes = { tasting: PropTypes.object.isRequired, act: PropTypes.func.isRequired };
