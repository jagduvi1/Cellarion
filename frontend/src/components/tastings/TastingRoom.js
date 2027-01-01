import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, CloudOff } from 'lucide-react';
import Icon from '../Icon';
import ActionNotice from '../ActionNotice';
import ConfirmModal from '../ConfirmModal';
import TastingTable from './TastingTable';
import TastingResults from './TastingResults';
import TastingSetup from './TastingSetup';
import TastingLobby from './TastingLobby';
import HostPanel, { KeyCard } from './HostPanel';
import { COST_FORM } from './TastingCost';
import YourBottle from './YourBottle';
import TastingPrint from './TastingPrint';
import useTasting from '../../hooks/useTasting';
import useTastingEntries from '../../hooks/useTastingEntries';
import usePaperEntries from '../../hooks/usePaperEntries';
import { UnsentForms, useUnsentForms } from '../../hooks/useUnsentForms';
import useTastingVocabulary from '../../hooks/useTastingVocabulary';
import { useAuth } from '../../contexts/AuthContext';
import { answerTastingBottle, answerTastingNotes } from '../../api/tastings';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { formatDayTime } from '../../utils/appLocale';
import { withPaperRanking, withRanking } from '../../utils/tastingRanking';
import { onSignOut } from '../../utils/signedOut';
import { afterPopupEntryGone, isOnPopupEntry } from '../../utils/useBackToClose';
import { forgetUnsent } from '../../utils/tastingStore';
import { asksForFlavours, isRanked, methodText, modeText, onlyShowsPrices, statusText } from '../../config/tastings';
import '../../pages/tastings/Tastings.css';

// What the server answers where the tasting, or what group it is in, is not what this page shows any more.
const MOVED_ON = ['tasting_changed', 'tasting_group_changed'];

/**
 * One tasting, for one person, at whatever stage it is in: setting up (the
 * host), waiting or answering an invitation (everyone else), at the table,
 * and the results. Who waits for a seat stays in the lobby at every stage. A member's page and a guest's page both render this; the
 * `session` says which (utils/tastingSession).
 *
 * `onGone` is called when the person is no longer in the tasting by their
 * own doing (declined, left, deleted it); `onSeatGone` when the server says
 * they have no seat in it any more (removed by the host, the tasting
 * deleted, a guest's seat moved to an account). What this person entered and
 * did not send then goes from this device with the seat, but `onSeatGone`
 * comes first: a page that knows where the seat went hands it on there. Where it
 * answers false this device has another seat in the tasting by now, and only
 * what this page holds itself goes. It goes as well when they sign out, in this
 * tab or in another one; a guest has no account to sign out of. `children` is
 * shown above the stage, for what only the page around it knows (a guest's "move
 * these scores to your account"): a node, or a function of { flushEntries },
 * which sends what is still kept on the phone and resolves when it has an answer.
 */
export default function TastingRoom({ session, id, backTo, backLabel, onGone, onSeatGone, children }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const { tasting, error, gone, seatGone, offline, reload, apply, show } = useTasting(session, id);
  const navigate = useNavigate();
  const location = useLocation();
  // The tab chosen last is kept with the page's place in the history, so Back from a wine's page opens it again.
  const [tab, setTab] = useState(location.state?.tab ?? null);
  const [notice, setNotice] = useState('');
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(null);
  latest.current = tasting;

  // Run a request, show the tasting its answer carries, say why when it is
  // refused. `shownNow` is what the page may show before the answer is in (a
  // setting just chosen). When the server says no, or is not reached, those
  // fields go back to what they were, and the whole tasting is asked for. So it
  // is when the answer is that the tasting has moved on from what is shown: the
  // person is told to look again.
  // Resolves to the answer's body, to null when the server said no, and to false
  // when nothing was settled: no connection, a server in trouble, too many
  // requests, a session that has to be renewed. What is `kept` by its form is
  // sent again then (hooks/useUnsentForms), so that is said there and not here.
  const act = useCallback(async (call, shownNow, { kept = false } = {}) => {
    if (!kept) setNotice('');
    const held = shownNow && latest.current ? latest.current : null;
    if (held) show(shownNow, { unconfirmed: true });
    const putBack = () => {
      if (!held) return;
      show(Object.fromEntries(Object.keys(shownNow).map((key) => [key, held[key]])), { unconfirmed: true, at: held.version });
      reload();
    };
    try {
      const res = await call;
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        const unsettled = res.status === 401 || res.status === 429 || res.status >= 500;
        if (!(kept && unsettled)) setNotice(messageForResponse(res, body, null, t));
        putBack();
        if (!held && body && MOVED_ON.includes(body.code)) reload();
        return unsettled ? false : null;
      }
      if (body && body.tasting) apply(body.tasting);
      return body || {};
    } catch (err) {
      if (!kept) setNotice(friendlyError(err, t));
      putBack();
      return false;
    }
  }, [apply, show, reload, t]);
  const forms = useUnsentForms(session.by, id);

  // What the server stored for a glass goes straight into the page.
  const onSaved = useCallback((letter, entry) => {
    show((current) => (current.glasses ? { glasses: current.glasses.map((g) => (g.letter === letter ? { ...g, my: entry } : g)) } : {}));
  }, [show]);
  const onRanked = useCallback((flight, order) => {
    show((current) => (current.glasses ? { glasses: withRanking(current.glasses, flight, order) } : {}));
  }, [show]);
  const entries = useTastingEntries({ session, tasting, onSaved, onRanked });
  // The same for what the host types in from the sheet of a taster on paper.
  const onPaperSaved = useCallback((tasterId, letter, entry) => {
    show((current) => ({
      glasses: (current.glasses || []).map((g) => (g.letter === letter && !g.revealed
        ? { ...g, paper: [...(g.paper || []).filter((e) => e.taster !== tasterId), ...(entry ? [{ ...entry, taster: tasterId }] : [])] }
        : g)),
    }));
  }, [show]);
  const onPaperRanked = useCallback((tasterId, flight, order) => {
    show((current) => ({ glasses: withPaperRanking(current.glasses || [], tasterId, flight, order) }));
  }, [show]);
  const paper = usePaperEntries({ session, tasting, onSaved: onPaperSaved, onRanked: onPaperRanked });
  const refused = [...entries.refused, ...paper.refused];
  const vocabulary = useTastingVocabulary(session, id, Boolean(tasting && tasting.guessFields.length && tasting.me.state === 'joined'));
  const flavourWords = useTastingVocabulary(session, id, Boolean(tasting && asksForFlavours(tasting) && tasting.me.state === 'joined'), 'flavourWords');

  // The results are what everyone came for: when they are in, show them. A host who closes the tasting after that has
  // seen them, and stays where the write-up now is.
  // A page that changes its stage while it is open starts again at its top: what stood where the reader was is gone. A
  // tasting that closes keeps the results somebody may be reading.
  const status = tasting?.status;
  const stageBefore = useRef(undefined);
  const tabNow = useRef(tab);
  tabNow.current = tab;
  useEffect(() => {
    const before = stageBefore.current;
    stageBefore.current = status;
    if (status === 'revealed' || (status === 'closed' && before !== 'revealed')) setTab('results');
    if (before && status && before !== status && (before !== 'revealed' || tabNow.current === 'host')) {
      const toTop = () => window.scrollTo(0, 0);
      toTop();
      // The dialog that asked first is still closing. As its step in the history is taken off, the browser puts the page
      // back where it stood before the dialog, a moment after that step: go up again after both.
      if (isOnPopupEntry()) afterPopupEntryGone(() => requestAnimationFrame(() => requestAnimationFrame(toTop)));
    }
  }, [status]);
  // Nothing is changed in a closed tasting but what it cost, and its write-up, which keeps its own draft
  // (hooks/useWriteupDraft): what another form still kept has nowhere to go.
  const discardForms = forms.discard;
  useEffect(() => { if (status === 'closed') discardForms({ except: COST_FORM }); }, [status, discardForms]);

  const seatGoneRef = useRef(onSeatGone);
  seatGoneRef.current = onSeatGone;
  const discardPaper = paper.discard;
  const discardEntries = entries.discard;
  const { by, guest } = session;
  // Nothing this person entered here stays on this device, in memory or in
  // storage, where an earlier visit may have left more than this page has seen.
  const letGo = useCallback(({ onlyHere = false } = {}) => {
    discardEntries();
    discardPaper();
    discardForms();
    if (!onlyHere) forgetUnsent(by, id);
  }, [by, id, discardEntries, discardPaper, discardForms]);
  useEffect(() => {
    if (!seatGone) return;
    letGo({ onlyHere: Boolean(seatGoneRef.current) && seatGoneRef.current() === false });
  }, [seatGone, letGo]);
  useEffect(() => (guest ? undefined : onSignOut(() => letGo())), [guest, letGo]);

  const back = <Link to={backTo} className="back-link"><Icon icon={ChevronLeft} /> {backLabel}</Link>;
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
  const running = tasting.status === 'running';
  // The tabs there are, in order: scoring while the tasting runs, the results, the host's side.
  const tabs = [
    ...(running ? [{ key: 'score', label: isRanked(tasting) ? methodText(t, 'rank') : t('tastings.tab.score', 'Score') }] : []),
    // While wines are still poured, how many are revealed: for whoever is on another one by then.
    { key: 'results', label: t('tastings.tab.results', 'Results'), count: running ? tasting.counts.revealed : 0 },
    ...(isHost ? [{ key: 'host', label: t('tastings.tab.host', 'Host') }] : []),
  ];
  const hasTabs = running || isHost;
  const wanted = tab || (running ? 'score' : 'results');
  const shown = tabs.some((one) => one.key === wanted) ? wanted : 'results';
  // Before the host judges who is done: what is typed in here is sent, their
  // own entries too, and then the tasting is asked for, not waited for.
  const lookAgain = () => Promise.all([entries.flush(), paper.flush()]).then(reload);
  const choose = (key) => {
    // What a message says is about the tab it came up in.
    setNotice('');
    // Also a closed tasting, which nothing else asks about: people still leave it, who shares its cost is settled there, and
    // its host may have changed the write-up on another device.
    if (key === 'host') lookAgain();
    if (key === 'results') entries.flush();
    if (key !== 'host') paper.flush();
    setTab(key);
    navigate(location.pathname + location.search, { replace: true, state: { ...location.state, tab: key } });
  };
  // Left and right move between the tabs, as a tab list is worked from the keyboard.
  const onTabKey = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const now = tabs.findIndex((one) => one.key === shown);
    const next = tabs[(now + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    choose(next.key);
    const button = document.getElementById(`tasting-tab-${next.key}`);
    if (button) button.focus();
  };
  // With tabs above it the stage is their panel; without them it is plain content.
  const panel = hasTabs ? { role: 'tabpanel', id: `tasting-panel-${shown}`, 'aria-labelledby': `tasting-tab-${shown}` } : {};
  const answers = session.guest ? null : {
    notes: async (save) => { const body = await act(answerTastingNotes(apiFetch, id, save)); await reload(); return body; },
    bottle: async (letter, drunk) => { const body = await act(answerTastingBottle(apiFetch, id, letter, drunk)); await reload(); return body; },
  };
  // Out of the tasting, or the tasting gone with everything in it: what the phone still kept of it goes too.
  const forgetAll = () => {
    letGo();
    onGone();
  };
  const leave = async () => {
    const res = await session.leave(id);
    if (!res.ok) throw new Error(messageForResponse(res, await res.json().catch(() => null), null, t));
    forgetAll();
  };

  return (
    <UnsentForms.Provider value={forms}>
    <div className="tasting-page">
      {back}
      <header className="tasting-head">
        <h1>{tasting.name}</h1>
        <p className="tasting-head-meta">
          <span className={`tasting-status tasting-status--${tasting.status}`}>{statusText(t, tasting.status)}</span>
          <span>{modeText(t, tasting.mode).name}</span>
          {tasting.date && <span>{formatDayTime(tasting.date)}</span>}
          {tasting.place && <span>{tasting.place}</span>}
          {!isHost && tasting.host.name && <span>{t('tastings.hostedBy', { name: tasting.host.name, defaultValue: 'Hosted by {{name}}' })}</span>}
          {/* Whose evening it is; its page opens for who is in the group, or invited to it. */}
          {tasting.group && (tasting.group.id
            ? <Link to={`/tastings/groups/${tasting.group.id}`} className="tasting-breaks">{tasting.group.name}</Link>
            : <span className="tasting-breaks">{tasting.group.name}</span>)}
        </p>
      </header>

      {offline && (
        <p className="tasting-banner" role="status">
          {/* Before the start it is mostly choices and bottles, and those are not kept: they are made again. Once the
              tasting is closed a write-up is kept, and sent by its button alone; the bill says for itself that it waits. */}
          <Icon icon={CloudOff} size="sm" /> {atTable && status !== 'closed'
            ? t('tastings.offline', 'No connection. What you enter is kept on this phone and sent when it is back.')
            : t('errors.network', 'Cellarion could not be reached. Check your connection and try again.')}
        </p>
      )}
      {refused.length > 0 && (
        <p className="alert alert-warning" role="alert">
          {refused.some((r) => r.why === 'late') && t('tastings.refused', {
            letters: refused.filter((r) => r.why === 'late').map((r) => r.letter).join(', '),
            defaultValue: 'Your last change to wine {{letters}} came after it was revealed, so it was not counted. What was saved before that counts.',
          })}
          {refused.some((r) => r.why === 'gone') && t('tastings.refusedGone', {
            letters: refused.filter((r) => r.why === 'gone').map((r) => r.letter).join(', '),
            defaultValue: 'Wine {{letters}} was taken out of the tasting, so what you entered for it was not kept.',
          })}
          {refused.some((r) => r.why === 'invalid') && t('tastings.refusedInvalid', {
            letters: refused.filter((r) => r.why === 'invalid').map((r) => r.letter).join(', '),
            defaultValue: 'What you entered for wine {{letters}} was not accepted. Enter it again.',
          })}
          {' '}<button type="button" className="tasting-link-btn" onClick={() => { entries.clearRefused(); paper.clearRefused(); }}>{t('common.close', 'Close')}</button>
        </p>
      )}
      {typeof children === 'function' ? children({ flushEntries: entries.flush }) : children}

      {!atTable && isHost && <TastingSetup tasting={tasting} act={act} onDeleted={forgetAll} vocabulary={vocabulary} paper={paper} lookAgain={lookAgain} />}
      {!atTable && !isHost && <TastingLobby tasting={tasting} session={session} act={act} onDeclined={onGone} vocabulary={vocabulary} />}

      {atTable && (
        <>
          {hasTabs && (
          <div className="tasting-tabs" role="tablist" onKeyDown={onTabKey}>
            {tabs.map((one) => (
              <button
                key={one.key}
                type="button"
                role="tab"
                id={`tasting-tab-${one.key}`}
                aria-selected={shown === one.key}
                aria-controls={`tasting-panel-${one.key}`}
                tabIndex={shown === one.key ? 0 : -1}
                className={shown === one.key ? 'on' : ''}
                onClick={() => choose(one.key)}
              >
                {one.label}
                {one.count > 0 && <> <span className="count count--brand">{one.count}</span></>}
              </button>
            ))}
          </div>
          )}

          <div {...panel}>
            {shown === 'score' && (
              <>
                {!isHost && <KeyCard tasting={tasting} />}
                {tasting.bring && <YourBottle tasting={tasting} session={session} act={act} vocabulary={vocabulary} />}
                <TastingTable tasting={tasting} entries={entries} vocabulary={vocabulary} flavourWords={flavourWords} onShowResults={() => choose('results')} />
              </>
            )}
            {shown === 'results' && (
              <>
                <TastingResults tasting={tasting} answers={answers} signedIn={Boolean(user)} onReveal={() => choose('host')} />
                {/* The host may show the prices when the results are in: then too, whoever brought a wine says what it cost. */}
                {tasting.bring && !isHost && tasting.status === 'revealed' && onlyShowsPrices(tasting) && (
                  <YourBottle tasting={tasting} session={session} act={act} vocabulary={vocabulary} />
                )}
              </>
            )}
            {shown === 'host' && <HostPanel tasting={tasting} act={act} by={by} vocabulary={vocabulary} flavourWords={flavourWords} paper={paper} lookAgain={lookAgain} onDeleted={forgetAll} />}
          </div>
        </>
      )}

      {joined && <TastingPrint tasting={tasting} />}

      {/* An invitation is answered instead. */}
      {tasting.can.leave && tasting.me.state !== 'invited' && (
        <p className="tasting-leave">
          <button type="button" className="tasting-link-btn" onClick={() => setLeaving(true)}>{t('tastings.leave', 'Leave this tasting')}</button>
        </p>
      )}
      {leaving && (
        <ConfirmModal
          title={t('tastings.leave', 'Leave this tasting')}
          message={t('tastings.leaveConfirm', 'You are taken out of the tasting, and what you entered for each wine is deleted. Before the start, a bottle you were bringing leaves the flight too. Once it has started, the bottle and what you wrote about it stay, without your name.')}
          confirmLabel={t('tastings.leaveYes', 'Leave')}
          onConfirm={leave}
          onCancel={() => setLeaving(false)}
        />
      )}
      <ActionNotice message={notice} onDismiss={() => setNotice('')} />
    </div>
    </UnsentForms.Provider>
  );
}

TastingRoom.propTypes = {
  session: PropTypes.object.isRequired,
  id: PropTypes.string.isRequired,
  backTo: PropTypes.string.isRequired,
  backLabel: PropTypes.string.isRequired,
  onGone: PropTypes.func.isRequired,
  onSeatGone: PropTypes.func,
  children: PropTypes.oneOfType([PropTypes.node, PropTypes.func]),
};
