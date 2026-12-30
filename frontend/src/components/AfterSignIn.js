import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { isSafeInternalPath, takePostLoginRedirect } from '../utils/postLoginRedirect';

/**
 * What /login is for somebody who is signed in: the way on to where they were
 * heading, or to their cellars. It is the only place that decides this for the
 * password form and for a visit to /login with a session. The form must not
 * navigate as well: the session arrives in the same moment as its answer, and
 * whichever of the two came last would win.
 */
export default function AfterSignIn() {
  const navigate = useNavigate();
  const { state } = useLocation();
  // The stash is read once, and StrictMode runs a mount effect twice.
  const gone = useRef(false);

  useEffect(() => {
    if (gone.current) return;
    gone.current = true;
    // Router state is preferred; the stash covers coming back to /login after
    // an SSO attempt that failed or was cancelled, where the state is gone.
    // Taken unconditionally: leaving it behind when router state wins is how an
    // abandoned journey gets inherited by a later sign-in in this tab.
    const stashed = takePostLoginRedirect();
    // No protected route can match a protocol-relative or backslash path, but
    // that is a property of the route table and not a guarantee
    // (postLoginRedirect.js explains), so router state takes the same check.
    const from = state?.from;
    navigate(isSafeInternalPath(from) ? from : (stashed || '/cellars'), { replace: true });
  }, [navigate, state]);

  return null;
}
