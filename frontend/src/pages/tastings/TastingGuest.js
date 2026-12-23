import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import TastingRoom from '../../components/tastings/TastingRoom';
import { guestSession } from '../../utils/tastingSession';
import { forgetGuestSeat, readGuestKey } from '../../utils/tastingStore';
import { claimGuestSeat } from '../../api/tastings';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import './Tastings.css';

/**
 * One tasting, for a guest: someone without an account who joined by link.
 * What makes this browser that guest is the key it got when joining
 * (utils/tastingStore); without it there is nothing to show.
 *
 * A guest who has signed in since is offered to move what they entered to
 * their account, so it is kept past the 30 days a guest's entries live. What
 * the phone has not sent yet is sent first; anything that still could not go
 * stays on the phone, where the member's page picks it up (the seat keeps
 * its id).
 *
 * A seat that is gone (left, removed by the host, moved to an account) is
 * forgotten whole: the key and the note of the link that led here, so the
 * same link offers to join again.
 */
export default function TastingGuest() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { user, apiFetch } = useAuth();
  const navigate = useNavigate();
  const guestKey = useMemo(() => readGuestKey(id), [id]);
  const session = useMemo(() => (guestKey ? guestSession(guestKey) : null), [guestKey]);
  const [claimError, setClaimError] = useState('');
  const [claiming, setClaiming] = useState(false);

  const claim = async (flushEntries) => {
    setClaiming(true);
    setClaimError('');
    try {
      // While the key still works: once the seat has moved, it reaches nothing.
      await flushEntries();
      const res = await claimGuestSeat(apiFetch, id, guestKey);
      if (!res.ok) { setClaimError(messageForResponse(res, await res.json().catch(() => null), null, t)); setClaiming(false); return; }
      forgetGuestSeat(id);
      navigate(`/tastings/${id}`, { replace: true });
    } catch (err) {
      setClaimError(friendlyError(err, t));
      setClaiming(false);
    }
  };

  const head = <Helmet><meta name="robots" content="noindex" /></Helmet>;
  if (!session) {
    return (
      <div className="tasting-page">
        {head}
        <p className="empty-state">{t('tastings.guest.noKey', 'This device has not joined this tasting. Ask the host for the link or the QR code.')}</p>
        {user && <Link className="btn btn-secondary" to={`/tastings/${id}`}>{t('tastings.guest.openAsMember', 'Open it with my account')}</Link>}
      </div>
    );
  }

  return (
    <>
      {head}
      <TastingRoom
        key={id}
        session={session}
        id={id}
        backTo="/"
        backLabel="Cellarion"
        onGone={() => { forgetGuestSeat(id); navigate('/'); }}
        onSeatGone={() => forgetGuestSeat(id)}
        moving={claiming}
      >
        {({ flushEntries }) => user && (
          <div className="tasting-ask">
            <p className="tasting-ask-title">{t('tastings.guest.claimTitle', 'Move your entries to your account?')}</p>
            <p className="tasting-ask-text">{t('tastings.guest.claimText', 'You joined this tasting as a guest and are signed in now. Moving them keeps what you entered with your account.')}</p>
            <div className="tasting-ask-actions">
              <button type="button" className="btn btn-primary" onClick={() => claim(flushEntries)} disabled={claiming}>{t('tastings.guest.claimYes', 'Move them')}</button>
            </div>
            {claimError && <p className="alert alert-error" role="alert">{claimError}</p>}
          </div>
        )}
      </TastingRoom>
    </>
  );
}
