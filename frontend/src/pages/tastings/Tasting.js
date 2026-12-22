import { useMemo } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import TastingRoom from '../../components/tastings/TastingRoom';
import { memberSession } from '../../utils/tastingSession';

/**
 * One tasting, for a member. It sits outside the app's Layout on purpose:
 * at the table it is the whole screen, and it has to stay on screen when the
 * phone loses its connection (Layout swaps a page out for an offline notice;
 * this page keeps what was entered and sends it later).
 *
 * Not behind the `tastings` flag: a member who was invited opens their
 * tasting from the notification whether or not they see the menu entry.
 */
export default function Tasting() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { apiFetch } = useAuth();
  const navigate = useNavigate();
  const session = useMemo(() => memberSession(apiFetch), [apiFetch]);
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
