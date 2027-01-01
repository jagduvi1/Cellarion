import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import TastingRoom from '../../components/tastings/TastingRoom';
import { guestSession } from '../../utils/tastingSession';
import { forgetGuestSeat, handOverUnsent, readGuestKey, readMove, writeMove } from '../../utils/tastingStore';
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
 * is handed to the account once the seat has moved, and the member's page
 * sends it (the seat keeps its id).
 *
 * Whether it has moved is not always said here: the answer may be lost, or
 * the move made in another tab. Then the key stops working, as it does when
 * the host removes the guest. So the move is noted on the device before it is
 * asked for (utils/tastingStore): with that note a seat that is gone went to
 * the account, without one it is gone for good.
 *
 * A seat that is gone (left, removed by the host, moved to an account) is
 * forgotten whole: the key and the note of the link that led here, so the
 * same link offers to join again. Unless that was done, and this browser has
 * joined anew since: a page that lay open on the seat before says nothing about
 * the one there is now.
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
  const account = user ? String(user.id || user._id) : null;
  // The tasting whose seat is dealt with: the poll and the answer to the move may both say that it is gone.
  const gone = useRef(null);

  // The key reaches nothing any more. → false where this browser has another one for this tasting by now
  const seatGone = () => {
    const now = readGuestKey(id);
    if (now && now !== guestKey) return false;
    if (gone.current === id) return true;
    gone.current = id;
    const to = handOverUnsent(id);
    forgetGuestSeat(id);
    if (to && to === account) navigate(`/tastings/${id}`, { replace: true });
    return true;
  };

  const claim = async (flushEntries) => {
    setClaiming(true);
    setClaimError('');
    const askedBefore = readMove(id);
    try {
      // While the key still works: once the seat has moved, it reaches nothing.
      await flushEntries();
      writeMove(id, account);
      const res = await claimGuestSeat(apiFetch, id, guestKey);
      if (res.ok) { seatGone(); return; }
      const body = await res.json().catch(() => null);
      // A no: the seat is still here, unless an earlier try moved it and its answer was lost. That it has not is certain
      // where the account has a seat of its own, which is said only to a key that still works. A server in trouble has not said.
      if (res.status < 500) writeMove(id, body && body.code === 'tasting_already_in' ? null : askedBefore);
      setClaimError(messageForResponse(res, body, null, t));
    } catch (err) {
      setClaimError(friendlyError(err, t));
    }
    setClaiming(false);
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
        // They left by the key, so the seat never went to an account, whatever was asked for.
        onGone={() => { writeMove(id, null); forgetGuestSeat(id); navigate('/'); }}
        onSeatGone={seatGone}
      >
        {({ flushEntries }) => user && (
          <div className="tasting-ask">
            <p className="tasting-ask-title">{t('tastings.guest.claimTitle', 'Move your entries to your account?')}</p>
            <p className="tasting-ask-text">{t('tastings.guest.claimText', 'You joined this tasting as a guest and are signed in now. Moving them keeps what you entered with your account.')}{' '}
              {/* The guest's name does not move along: the server then shows the account's (backend services/tastingShared displayNames). */}
              {t('tastings.guest.claimName', { name: user.displayName || user.username, defaultValue: 'The others will then see you as {{name}}.' })}
            </p>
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
