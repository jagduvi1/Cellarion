import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { getYearInWine } from '../../api/stats';
import { useFeature } from '../../utils/featureFlags';
import { readStored, writeStored } from '../../utils/safeStorage';
import { cardsFor, inviteYear, invitedKey, seenKey } from '../../utils/yearInWine';
import Modal from '../Modal';
import './YearInWineInvite.css';

// The page the member opened loads first: the invitation asks the server
// about the year after this long.
const SETTLE_MS = 1500;

/**
 * The invitation to Your year in wine. The first time a member opens the app
 * after New Year, on whatever page, a dialog says the year is ready and leads
 * to its run-through (pages/YearInWine). Once per device and year
 * (utils/yearInWine invitedKey); never for a year with nothing in it, never
 * over another dialog, and not where the run-through was already watched.
 * Layout gives it its place; the Statistics page keeps its own banner
 * (YearInWineEntry).
 */
export default function YearInWineInvite() {
  const { t } = useTranslation();
  const { user, apiFetch, offlineSession } = useAuth();
  const on = useFeature('yearInWine');
  const location = useLocation();
  const navigate = useNavigate();
  // The year the server has something to tell about, then whether its dialog is up.
  const [ready, setReady] = useState(null);
  const [open, setOpen] = useState(false);
  // Shown once per opening of the app even where storage is blocked.
  const shown = useRef(false);

  // After the privacy-policy acknowledgement, never on top of it.
  const allowed = on && !!user && !user.isDemo && !offlineSession && !user.requiresPolicyReconsent;
  // Read on every render: a tab left open over midnight is invited on its next page.
  const year = allowed ? inviteYear(new Date()) : null;

  useEffect(() => {
    if (year == null || ready != null) return undefined;
    if (readStored(invitedKey(year)) != null || readStored(seenKey(year)) === '1') return undefined;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const res = await getYearInWine(apiFetch, { year, timeZone, signal: controller.signal });
        // Refused or failed: the next opening of the app asks again.
        if (!res.ok) return;
        const data = await res.json();
        if (controller.signal.aborted) return;
        if (cardsFor(data.yearInWine).length === 0) writeStored(invitedKey(year), '0');
        else setReady(year);
      } catch {
        // Offline, or the app was closed meanwhile: the next opening asks again.
      }
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [year, ready, apiFetch]);

  useEffect(() => {
    if (ready == null || shown.current) return;
    // Already looking at it, or watched it since the question was asked.
    if (location.pathname.startsWith('/year-in-wine') || readStored(seenKey(ready)) === '1') return;
    // Never over another dialog: the next page the member opens tries again.
    if (document.querySelector('[role="dialog"]')) return;
    shown.current = true;
    writeStored(invitedKey(ready), '1');
    setOpen(true);
  }, [ready, location.pathname]);

  if (!open || !allowed) return null;

  const later = () => setOpen(false);
  const see = () => {
    setOpen(false);
    navigate(`/year-in-wine/${ready}`);
  };

  return (
    <Modal title={t('yearInWine.banner.ready', { year: ready })} onClose={later} trapFocus>
      {/* The title says it in words: the poster is its picture. */}
      <div className="yiw-invite-poster" aria-hidden="true">
        <p className="yiw-invite-kicker">{t('yearInWine.title')}</p>
        <p className="yiw-invite-year">{ready}</p>
      </div>
      <p className="yiw-invite-lead">{t('yearInWine.invite.lead')}</p>
      <p className="yiw-invite-where">{t('yearInWine.invite.where')}</p>
      <div className="modal-actions">
        <button type="button" className="btn btn-secondary" onClick={later}>{t('yearInWine.invite.later')}</button>
        <button type="button" className="btn btn-primary" onClick={see}>{t('yearInWine.banner.cta')}</button>
      </div>
    </Modal>
  );
}
