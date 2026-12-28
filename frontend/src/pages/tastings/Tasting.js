import { useMemo } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import TastingRoom from '../../components/tastings/TastingRoom';
import { memberSession } from '../../utils/tastingSession';
import { handOverUnsent, readGuestKey, readMove } from '../../utils/tastingStore';

/**
 * One tasting, for a member. It sits outside the app's Layout on purpose:
 * at the table it is the whole screen, and it has to stay on screen when the
 * phone loses its connection (Layout swaps a page out for an offline notice;
 * this page keeps what was entered and sends it later).
 *
 * Not behind the `tastings` flag: a member who was invited opens their
 * tasting from the notification whether or not they see the menu entry.
 *
 * A guest's seat that was asked to move to this account and never heard back
 * is settled on the guest's page first: it holds the key that tells whether
 * the seat has moved (TastingGuest).
 */
export default function Tasting() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { user, apiFetch } = useAuth();
  const navigate = useNavigate();
  const by = user ? String(user.id || user._id) : null;
  const { session, unsettled } = useMemo(() => {
    const moved = Boolean(by) && readMove(id) === by;
    const waits = moved && Boolean(readGuestKey(id));
    // What another tab, still open on that seat, kept there after it had moved.
    if (moved && !waits) handOverUnsent(id);
    return { session: memberSession(apiFetch, by), unsettled: waits };
  }, [apiFetch, by, id]);
  if (unsettled) return <Navigate to={`/tastings/guest/${id}`} replace />;
  return (
    <TastingRoom
      key={id}
      session={session}
      id={id}
      backTo="/tastings"
      backLabel={t('tastings.all', 'All tastings')}
      onGone={() => navigate('/tastings')}
    />
  );
}
