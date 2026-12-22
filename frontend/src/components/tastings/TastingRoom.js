import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CloudOff } from 'lucide-react';
import Icon from '../Icon';
import ActionNotice from '../ActionNotice';
import ConfirmModal from '../ConfirmModal';
import TastingTable from './TastingTable';
import TastingResults from './TastingResults';
import TastingSetup from './TastingSetup';
import TastingLobby from './TastingLobby';
import HostPanel, { KeyCard } from './HostPanel';
import useTasting from '../../hooks/useTasting';
import useTastingEntries from '../../hooks/useTastingEntries';
import useTastingVocabulary from '../../hooks/useTastingVocabulary';
import { useAuth } from '../../contexts/AuthContext';
import { answerTastingBottle, answerTastingNotes } from '../../api/tastings';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { formatDateTime } from '../../utils/appLocale';
import { modeText, statusText } from '../../config/tastings';
import '../../pages/tastings/Tastings.css';

/**
 * One tasting, for one person, at whatever stage it is in: setting up (the
 * host), waiting or answering an invitation (everyone else), at the table,
 * and the results. A member's page and a guest's page both render this; the
 * `session` says which (utils/tastingSession).
 *
 * `onGone` is called when the person is no longer in the tasting by their
 * own doing (declined, left, deleted it); `children` is shown above the
 * stage, for what only the page around it knows (a guest's "move these
 * scores to your account").
 */
export default function TastingRoom({ session, id, backTo, backLabel, onGone, children }) {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const { tasting, error, gone, offline, reload, apply } = useTasting(session, id);
  const [tab, setTab] = useState(null);
  const [notice, setNotice] = useState('');
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(null);
  latest.current = tasting;

  // Run a request, show the tasting its answer carries, say why when it is
  // refused. `shownNow` is what the page may show before the answer is in (a
  // setting just chosen); a refusal puts back what the server has.
  const act = useCallback(async (call, shownNow) => {
    setNotice('');
    if (shownNow && latest.current) apply({ ...latest.current, ...shownNow });
    try {
      const res = await call;
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        setNotice(messageForResponse(res, body, null, t));
        if (shownNow) reload();
        return null;
      }
      if (body && body.tasting) apply(body.tasting);
      return body || {};
    } catch (err) {
      setNotice(friendlyError(err, t));
      if (shownNow) reload();
      return null;
    }
  }, [apply, reload, t]);

  // What the server stored for a glass goes straight into the page.
  const onSaved = useCallback((letter, entry) => {
    const current = latest.current;
    if (!current || !current.glasses) return;
    apply({ ...current, glasses: current.glasses.map((g) => (g.letter === letter ? { ...g, my: entry } : g)) });
  }, [apply]);
  const entries = useTastingEntries({ session, tasting, onSaved });
  const vocabulary = useTastingVocabulary(session, id, Boolean(tasting && tasting.guessFields.length && tasting.me.state === 'joined'));

  // The results are what everyone came for: when they are in, show them.
  const status = tasting?.status;
  useEffect(() => { if (status === 'revealed' || status === 'closed') setTab('results'); }, [status]);

  const back = <Link to={backTo} className="tasting-back">← {backLabel}</Link>;
  if (gone) {
    return (
      <div className="tasting-page">
        {back}
        <p className="empty-state">{t('tastings.gone', 'This tasting is not here any more, or you are no longer in it.')}</p>
      </div>
    );
  }
  if (!tasting) {
    return (
      <div className="tasting-page">
        {back}
        {error
          ? <><p className="alert alert-error" role="alert">{error}</p><button type="button" className="btn btn-secondary btn-small" onClick={reload}>{t('common.retry', 'Retry')}</button></>
          : <p className="loading">{t('common.loading', 'Loading…')}</p>}
      </div>
    );
  }

  const isHost = tasting.me.role === 'host';
  const joined = tasting.me.state === 'joined';
  const started = tasting.status !== 'planned';
  const atTable = started && joined;
  const shown = tab || (tasting.status === 'running' ? 'score' : 'results');
  const answers = session.guest ? null : {
    notes: async (save) => { const body = await act(answerTastingNotes(apiFetch, id, save)); await reload(); return body; },
    bottle: async (letter, drunk) => { const body = await act(answerTastingBottle(apiFetch, id, letter, drunk)); await reload(); return body; },
  };
  const leave = async () => {
    const res = await session.leave(id);
    if (!res.ok) throw new Error(messageForResponse(res, await res.json().catch(() => null), null, t));
    onGone();
  };

  return (
    <div className="tasting-page">
      {back}
      <header className="tasting-head">
        <h1>{tasting.name}</h1>
        <p className="tasting-head-meta">
          <span className={`tasting-status tasting-status--${tasting.status}`}>{statusText(t, tasting.status)}</span>
          <span>{modeText(t, tasting.mode).name}</span>
          {tasting.date && <span>{formatDateTime(tasting.date)}</span>}
          {tasting.place && <span>{tasting.place}</span>}
          {!isHost && tasting.host.name && <span>{t('tastings.hostedBy', { name: tasting.host.name, defaultValue: 'Hosted by {{name}}' })}</span>}
        </p>
      </header>

      {offline && (
        <p className="tasting-banner" role="status">
          <Icon icon={CloudOff} size="sm" /> {t('tastings.offline', 'No connection. What you enter is kept on this phone and sent when it is back.')}
        </p>
      )}
      {entries.refused.length > 0 && (
        <p className="alert alert-warning" role="alert">
          {entries.refused.some((r) => r.why === 'late') && t('tastings.refused', {
            letters: entries.refused.filter((r) => r.why === 'late').map((r) => r.letter).join(', '),
            defaultValue: 'Wine {{letters}} was revealed before your score for it arrived, so it was not counted.',
          })}
          {entries.refused.some((r) => r.why === 'invalid') && t('tastings.refusedInvalid', {
            letters: entries.refused.filter((r) => r.why === 'invalid').map((r) => r.letter).join(', '),
            defaultValue: 'What you entered for wine {{letters}} was not accepted. Enter it again.',
          })}
          {' '}<button type="button" className="tasting-link-btn" onClick={entries.clearRefused}>{t('common.close', 'Close')}</button>
        </p>
      )}
      {children}

      {!atTable && isHost && <TastingSetup tasting={tasting} act={act} onDeleted={onGone} vocabulary={vocabulary} />}
      {!atTable && !isHost && <TastingLobby tasting={tasting} act={act} onDeclined={onGone} />}

      {atTable && (
        <>
          {(tasting.status === 'running' || isHost) && (
          <div className="tasting-tabs" role="tablist">
            {tasting.status === 'running' && (
              <button type="button" role="tab" aria-selected={shown === 'score'} className={shown === 'score' ? 'on' : ''} onClick={() => setTab('score')}>{t('tastings.tab.score', 'Score')}</button>
            )}
            <button type="button" role="tab" aria-selected={shown === 'results'} className={shown === 'results' ? 'on' : ''} onClick={() => { entries.flush(); setTab('results'); }}>
              {t('tastings.tab.results', 'Results')}
            </button>
            {isHost && (
              <button type="button" role="tab" aria-selected={shown === 'host'} className={shown === 'host' ? 'on' : ''} onClick={() => { entries.flush(); setTab('host'); }}>{t('tastings.tab.host', 'Host')}</button>
            )}
          </div>
          )}

          {shown === 'score' && tasting.status === 'running' && (
            <>
              {!isHost && <KeyCard tasting={tasting} />}
              <TastingTable tasting={tasting} entries={entries} vocabulary={vocabulary} onShowResults={() => setTab('results')} />
            </>
          )}
          {(shown === 'results' || (shown === 'score' && tasting.status !== 'running')) && <TastingResults tasting={tasting} answers={answers} />}
          {shown === 'host' && isHost && <HostPanel tasting={tasting} act={act} vocabulary={vocabulary} />}
        </>
      )}

      {tasting.can.leave && tasting.me.state === 'joined' && (
        <p className="tasting-leave">
          <button type="button" className="tasting-link-btn" onClick={() => setLeaving(true)}>{t('tastings.leave', 'Leave this tasting')}</button>
        </p>
      )}
      {leaving && (
        <ConfirmModal
          title={t('tastings.leave', 'Leave this tasting')}
          message={t('tastings.leaveConfirm', 'You are taken out of the tasting, and your scores and notes in it are deleted.')}
          confirmLabel={t('tastings.leaveYes', 'Leave')}
          onConfirm={leave}
          onCancel={() => setLeaving(false)}
        />
      )}
      <ActionNotice message={notice} onDismiss={() => setNotice('')} />
    </div>
  );
}

TastingRoom.propTypes = {
  session: PropTypes.object.isRequired,
  id: PropTypes.string.isRequired,
  backTo: PropTypes.string.isRequired,
  backLabel: PropTypes.string.isRequired,
  onGone: PropTypes.func.isRequired,
  children: PropTypes.node,
};
