import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { setLightScene } from '../../api/lights';
import { useCellarLights, rackLightsReady, lightReasonSentence } from '../racks/rackLights';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import './ShowInCellar.css';

/**
 * "Show in cellar" on the bottle page (early access, flag cellarLights): the
 * bottle's place pulses on the lights of its rack for three minutes
 * (POST /api/cellars/:id/lights/scene, `locate`). Offered only for a bottle
 * in a rack whose lights are set up and whose light controller is connected.
 * Any member may, viewers too.
 *
 * Returns { ready, busy, notice, show, turnOff, dismiss } for the buttons
 * (ShowInCellarButton) and the one notice that says what happened.
 */
export function useShowInCellar(cellarId, bottleId, rackInfo) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  // Only a bottle in a rack can be shown: no rack, nothing is asked.
  const info = useCellarLights(rackInfo ? cellarId : null);
  const ready = rackLightsReady(info, rackInfo?.rackId);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null); // { kind, text, lit }

  const alive = useRef(true);
  const sent = useRef(0); // the latest request wins
  const ends = useRef(null); // the notice of a lit place goes when the light does
  useEffect(() => {
    // Set here as well as cleared: StrictMode runs the cleanup and then the
    // effect again, and a flag only cleared would stay false for good.
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(ends.current);
    };
  }, []);

  const say = useCallback((next, seconds = 0) => {
    clearTimeout(ends.current);
    setNotice(next);
    if (next && seconds > 0) ends.current = setTimeout(() => { if (alive.current) setNotice(null); }, seconds * 1000);
  }, []);

  const send = useCallback(async (body, onAnswer) => {
    const mine = ++sent.current;
    setBusy(true);
    try {
      const res = await setLightScene(apiFetch, cellarId, body);
      const data = await res.json().catch(() => null);
      if (!alive.current || mine !== sent.current) return;
      if (!res.ok) say({ kind: 'error', text: messageForResponse(res, data, undefined, t) });
      else onAnswer(data);
    } catch (err) {
      if (alive.current && mine === sent.current) say({ kind: 'error', text: friendlyError(err, t) });
    } finally {
      if (alive.current && mine === sent.current) setBusy(false);
    }
  }, [apiFetch, cellarId, say, t]);

  const show = useCallback(() => send({ scene: 'locate', bottles: [bottleId] }, (data) => {
    if (data && data.lit > 0) {
      say({
        kind: 'success',
        lit: true,
        text: t('cellarLights.locateLit', 'Its place in {{rack}} is lit. It goes dark by itself in {{minutes}} min.', {
          rack: rackInfo?.rackName || '',
          minutes: Math.max(1, Math.round((data.secondsLeft || 180) / 60)),
        }),
      }, data.secondsLeft || 180);
      return;
    }
    const reason = data?.superseded ? null : data?.notShownBottles?.[0]?.reason;
    say({
      kind: 'info',
      text: data?.superseded
        ? t('cellarLights.superseded', 'Someone else lit the cellar at the same moment. Try again.')
        : lightReasonSentence(reason, t),
    });
  }), [send, say, bottleId, rackInfo, t]);

  const turnOff = useCallback(() => send({ scene: 'off', layer: 'highlight' }, () => say(null)), [send, say]);
  const dismiss = useCallback(() => say(null), [say]);

  return { ready, busy, notice, show, turnOff, dismiss };
}

const BulbIcon = ({ size }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 18h6" /><path d="M10 22h4" />
    <path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.3 1 2.1V17h6v-.2c0-.8.4-1.6 1-2.1A7 7 0 0 0 12 2z" />
  </svg>
);

/**
 * The button, where the bottle page offers it: `variant` "menu" (an item of
 * the ⋮ menu, in the header and on the phone's action bar; `onPick` closes
 * it), or for a member with no other action, who has no ⋮ menu, "header"
 * (the page header on a wide screen) and "mobile" (the phone's action bar).
 * Renders nothing when the bottle cannot be shown.
 */
export default function ShowInCellarButton({ state, variant = 'header', onPick }) {
  const { t } = useTranslation();
  if (!state.ready) return null;
  const label = t('cellarLights.showInCellar', 'Show in cellar');
  if (variant === 'menu') {
    return (
      <button type="button" className="bd-overflow-item" role="menuitem" disabled={state.busy} onClick={() => { if (onPick) onPick(); state.show(); }}>
        <span aria-hidden="true">💡</span> {label}
      </button>
    );
  }
  if (variant === 'mobile') {
    return (
      <button type="button" className="bd-mobile-action-btn bd-mobile-action-light" onClick={state.show} disabled={state.busy}>
        <BulbIcon size={18} />
        {label}
      </button>
    );
  }
  return (
    <button type="button" className="btn btn-secondary btn-small" onClick={state.show} disabled={state.busy} title={label}>
      <BulbIcon size={14} />
      <span className="bd-btn-label">{label}</span>
    </button>
  );
}

/** What happened when the bottle was shown, with a way to turn the light off. */
export function ShowInCellarNotice({ state }) {
  const { t } = useTranslation();
  const { notice } = state;
  if (!notice) return null;
  return (
    <div className={`alert alert-${notice.kind} bd-lights-notice`} role="status">
      <span className="bd-lights-notice-text">{notice.text}</span>
      {notice.lit && (
        <button type="button" className="btn btn-secondary btn-small" onClick={state.turnOff} disabled={state.busy}>
          {t('cellarLights.turnOff', 'Turn off')}
        </button>
      )}
      <button type="button" className="bd-lights-notice-close" onClick={state.dismiss} aria-label={t('common.close', 'Close')}>×</button>
    </div>
  );
}
