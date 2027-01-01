import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { getTastingInvite, joinTasting, joinTastingAsGuest } from '../../api/tastings';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { formatDayTime } from '../../utils/appLocale';
import { readGuestKey, readJoinedTasting, writeGuestKey, writeJoinedTasting } from '../../utils/tastingStore';
import { LIMITS, joinWaitingText, seatsFullText, shownAtRevealText } from '../../config/tastings';
import './Tastings.css';

/**
 * Where a join link or QR code leads. It says what the tasting is, who hosts
 * it and whether there is a bottle to bring, and lets the visitor in: a member with their account, anyone
 * else as a guest with just a name — no account, no install.
 *
 * A guest is a person whose data we hold, so the page says before they join
 * what is stored and for how long, and that what they enter is shown to the
 * whole table at the reveal, with that part of the Privacy Policy one tap away,
 * in a tab of its own so a name already typed is still there. A member
 * is told that too: joining a tasting that is running takes them straight to
 * the table. The link does not say whether the wines are scored or ranked, so
 * the words hold for both. Where every seat is taken it says so, and the button
 * that a yes is a place on the waiting list; a seat that goes in the last moment
 * is told by the page they land on. Where a yes would get a newcomer nothing at
 * all it says that, and asks nobody for a name; a member may be among its people
 * already, by an invitation, so their button stays.
 */
export default function TastingJoin() {
  const { t } = useTranslation();
  const { code } = useParams();
  const { user, apiFetch, loading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [invite, setInvite] = useState(null);
  const [error, setError] = useState('');
  const [closed, setClosed] = useState(false);
  const [name, setName] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await getTastingInvite(code, { signal: controller.signal });
        const body = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (res.status === 404) setClosed(true);
        else if (!res.ok) setError(messageForResponse(res, body, null, t));
        else setInvite(body.invite);
      } catch (err) {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setError(friendlyError(err, t));
      }
    })();
    return () => controller.abort();
  }, [code, t]);

  // This device joined through this link before: go back to the same seat.
  const joinedId = readJoinedTasting(code);
  if (joinedId && !user && readGuestKey(joinedId)) return <Navigate to={`/tastings/guest/${joinedId}`} replace />;

  const run = async (call, onJoined) => {
    setJoining(true);
    setError('');
    try {
      const res = await call();
      const body = await res.json().catch(() => null);
      if (!res.ok) { setError(messageForResponse(res, body, null, t)); setJoining(false); return; }
      onJoined(body);
    } catch (err) {
      setError(friendlyError(err, t));
      setJoining(false);
    }
  };
  const joinAsMember = () => run(() => joinTasting(apiFetch, code), (body) => navigate(`/tastings/${body.tasting.id}`, { replace: true }));
  const joinAsGuest = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    run(() => joinTastingAsGuest(code, name.trim()), (body) => {
      writeGuestKey(body.tastingId, body.guestKey);
      writeJoinedTasting(code, body.tastingId);
      navigate(`/tastings/guest/${body.tastingId}`, { replace: true });
    });
  };

  const queues = invite?.offer === 'waiting';
  const full = invite?.offer === 'none';
  const fullText = t('errors.codes.tasting_full', 'This tasting is full.');
  const joinText = queues ? joinWaitingText(t) : t('tastings.join.join', 'Join the tasting');

  return (
    <div className="tasting-page tasting-join-page">
      <Helmet><meta name="robots" content="noindex" /></Helmet>
      <p className="tasting-join-brand">Cellarion</p>
      {closed ? (
        <>
          <p className="empty-state">{t('tastings.join.closed', 'This link no longer lets people join. Ask the host for a new one.')}</p>
          {/* They may have a seat in it already: then it is in their list. */}
          {user && <p><Link to="/tastings">{t('tastings.all', 'All tastings')}</Link></p>}
        </>
      ) : !invite ? (
        error ? <p className="alert alert-error" role="alert">{error}</p> : <p className="loading">{t('common.loading', 'Loading…')}</p>
      ) : (
        <>
          <h1>{invite.name}</h1>
          <p className="tasting-head-meta">
            {invite.host && <span>{t('tastings.hostedBy', { name: invite.host, defaultValue: 'Hosted by {{name}}' })}</span>}
            {invite.date && <span>{formatDayTime(invite.date)}</span>}
            {invite.place && <span>{invite.place}</span>}
          </p>
          {invite.bring && <p>{t('tastings.setup.bring', 'Each taster brings a bottle')}</p>}
          {error && <p className="alert alert-error" role="alert">{error}</p>}
          {queues && <p className="alert alert-info">{seatsFullText(t)}</p>}
          {full && error !== fullText && <p className="alert alert-info">{fullText}</p>}

          {loading ? null : user ? (
            <div className="tasting-card">
              <p>{t('tastings.join.asMember', { name: user.displayName || user.username, defaultValue: 'You are signed in as {{name}}.' })}</p>
              <button type="button" className="btn btn-primary tasting-wide-btn" onClick={joinAsMember} disabled={joining}>{joinText}</button>
              <p className="help-text">{shownAtRevealText(t)}</p>
            </div>
          ) : (
            <>
              {!full && (
                <form className="tasting-card" onSubmit={joinAsGuest}>
                  <label className="tasting-field">
                    <span>{t('tastings.join.name', 'Your name, as the others will see it')}</span>
                    <input className="input" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.guestName} autoComplete="given-name" autoFocus />
                  </label>
                  <button type="submit" className="btn btn-primary tasting-wide-btn" disabled={!name.trim() || joining}>{joinText}</button>
                  <p className="help-text">
                    {t('tastings.join.privacy', 'No account needed. What you enter for a wine is shown to everyone in the tasting when the host reveals it. Your name and what you entered are kept with this tasting and deleted 30 days after it closes. You can leave at any time, which deletes them at once. If you bring a bottle, what you write about it stays with the tasting, without your name.')}
                    {' '}<Link to="/privacy#tastings" target="_blank" rel="noopener">{t('tastings.join.privacyLink', 'Privacy Policy')}</Link>
                  </p>
                </form>
              )}
              <p className="tasting-join-signin">
                {t('tastings.join.haveAccount', 'Have a Cellarion account?')}{' '}
                <Link to="/login" state={{ from: location.pathname }}>{t('tastings.join.signIn', 'Sign in to join with it')}</Link>
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}
