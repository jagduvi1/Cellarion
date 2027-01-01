import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { useFeature, useFeatureFlags } from '../../utils/featureFlags';
import { lazy } from '../../utils/lazyWithReload';
import { createTasting, getTastings, respondToTasting } from '../../api/tastings';
import { getTastingGroups } from '../../api/tastingGroups';
import { friendlyError, messageForResponse } from '../../utils/friendlyError';
import { formatDate, formatDayTime } from '../../utils/appLocale';
import { LIMITS, joinWaitingText, modeText, statusText } from '../../config/tastings';
import LoadError from '../../components/LoadError';
import NewTasting from '../../components/tastings/NewTasting';
import './Tastings.css';

const BetaFeedbackModal = lazy(() => import('../../components/BetaFeedbackModal'));

// A list this long is read at a glance; a longer one gets a search field.
const AT_A_GLANCE = 6;
// The pause after the last key before a search is sent.
const SEARCH_AFTER_MS = 350;

/**
 * The groups among the lists. An invitation is answered on the group's page,
 * which says what it means to be in it, so there is no button here.
 */
function MyGroups({ title, rows }) {
  const { t } = useTranslation();
  return (
    <section className="tastings-group">
      <h2>{title}</h2>
      <ul className="tastings-index">
        {rows.map((row) => (
          <li key={row.id}>
            <Link to={`/tastings/groups/${row.id}`} className="tastings-index-link">
              <span className="tastings-index-name">{row.name}</span>
              <span className="tastings-index-meta">
                {[
                  t('tastings.groups.memberCount', { count: row.members, defaultValue: '{{count}} members' }),
                  t('tastings.groups.tastingCount', { count: row.tastings, defaultValue: '{{count}} tastings' }),
                  row.last ? formatDate(row.last) : null,
                ].filter(Boolean).join(' · ')}
              </span>
              {row.state === 'invited' && <span className="tasting-status">{t('tastings.people.invited', 'Invited')}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
MyGroups.propTypes = { title: PropTypes.string.isRequired, rows: PropTypes.array.isRequired };

/**
 * Tastings: the ones the member hosts and the ones they are in or invited
 * to. The page lists them by stage and starts a new one; a tasting itself is
 * pages/tastings/Tasting. A member with more than a few finds one again by
 * its name, its place or a wine in it: the server searches, since only it may
 * decide which wines this member knows of. Between the evenings to come and the
 * past ones stand the groups they are in or invited to, each a link to its page
 * (pages/tastings/TastingGroup).
 *
 * The `tastings` flag decides who is offered "New tasting" (and the menu
 * entry). A member who was invited sees their tastings here either way. Whoever
 * has it finds what Help says about tastings from here, a section that goes by the
 * same flag, and while it is in early access can say what they think of it; a
 * demo account cannot file the ticket that makes.
 */
export default function Tastings() {
  const { t } = useTranslation();
  const { user, apiFetch } = useAuth();
  const navigate = useNavigate();
  const canHost = useFeature('tastings');
  const early = useFeatureFlags().some((flag) => flag.key === 'tastings' && flag.state === 'beta');
  const [telling, setTelling] = useState(false);
  // The list on the page, with the text it was asked for: { tastings, query }.
  const [shown, setShown] = useState(null);
  const [many, setMany] = useState(false);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  // Why the list, or the search through it, could not be fetched. What is on
  // the page stays there.
  const [listError, setListError] = useState('');
  const [closedHere, setClosedHere] = useState(false);
  // The groups the member is in or invited to; null until they are known. Where
  // they could not be fetched there are none, and nothing is said of that.
  const [circles, setCircles] = useState(null);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    // A search is through the tastings, so the groups are asked for with the whole list only.
    if (!query) {
      getTastingGroups(apiFetch).then((res) => (res.ok ? res.json() : null)).catch(() => null)
        .then((body) => { if (mine === seq.current) setCircles((now) => body?.groups || now || []); });
    }
    try {
      const res = await getTastings(apiFetch, { q: query });
      const body = await res.json().catch(() => null);
      if (mine !== seq.current) return;
      // The server does not offer tastings at all (the flag is off there).
      if (res.status === 404) { setClosedHere(true); return; }
      if (!res.ok) { setListError(messageForResponse(res, body, null, t)); return; }
      const tastings = body.tastings || [];
      setListError('');
      setShown({ tastings, query });
      // How many there are is only seen in the whole list.
      if (!query) setMany(tastings.length > AT_A_GLANCE);
    } catch (err) {
      if (mine !== seq.current) return;
      setListError(friendlyError(err, t));
    }
  }, [apiFetch, t, query]);

  useEffect(() => {
    load();
    return () => { seq.current += 1; };
  }, [load]);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const loadAgain = () => { setListError(''); load(); };
  // Enter: now, not after the pause; and the same text once more, where it is
  // the connection that has changed.
  const searchNow = (e) => {
    e.preventDefault();
    const typed = search.trim();
    if (typed === query) loadAgain();
    else setQuery(typed);
  };

  const start = async (evening) => {
    setError('');
    try {
      const res = await createTasting(apiFetch, evening);
      const body = await res.json().catch(() => null);
      if (res.ok) navigate(`/tastings/${body.tasting.id}`);
      else setError(messageForResponse(res, body, null, t));
    } catch (err) {
      setError(friendlyError(err, t));
    }
  };

  const respond = async (id, accept) => {
    setError('');
    try {
      const res = await respondToTasting(apiFetch, id, accept);
      // A no may mean that the list is behind: the tasting went on without them, or is gone.
      if (!res.ok) { setError(messageForResponse(res, await res.json().catch(() => null), null, t)); load(); return; }
      if (accept) navigate(`/tastings/${id}`);
      else load();
    } catch (err) {
      setError(friendlyError(err, t));
    }
  };

  if (closedHere) return <Navigate to="/cellars" replace />;

  const list = shown ? shown.tastings : [];
  const groups = [
    { key: 'invited', title: t('tastings.list.invitations', 'Invitations'), rows: list.filter((row) => row.state === 'invited') },
    { key: 'running', title: t('tastings.list.now', 'Under way'), rows: list.filter((row) => row.state !== 'invited' && row.status === 'running') },
    { key: 'planned', title: t('tastings.list.planned', 'Coming up'), rows: list.filter((row) => row.state !== 'invited' && row.status === 'planned') },
    { key: 'circles', title: t('tastings.groups.title', 'Groups'), rows: shown && !shown.query ? circles || [] : [] },
    { key: 'past', title: t('tastings.list.past', 'Past'), rows: list.filter((row) => row.state !== 'invited' && (row.status === 'revealed' || row.status === 'closed')) },
  ].filter((group) => group.rows.length);

  return (
    <div className="tastings-page">
      <div className="page-header">
        <div>
          <h1>{t('tastings.title', 'Tastings')}</h1>
          <p className="page-subtitle">
            {t('tastings.intro', 'Taste alone or with a group, open or blind. Everyone scores from their own phone, guests join by link without an account, and the results are worked out for you.')}
          </p>
        </div>
      </div>

      {error && <p className="alert alert-error" role="alert">{error}</p>}

      {canHost && <NewTasting onStart={start} />}

      {(many || search) && (
        <form className="tastings-search" role="search" onSubmit={searchNow}>
          <input
            className="input"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            maxLength={LIMITS.search}
            placeholder={t('tastings.list.search', 'Search by name, place or wine')}
            aria-label={t('tastings.list.search', 'Search by name, place or wine')}
            autoComplete="off"
          />
        </form>
      )}

      {listError && <LoadError message={listError} onRetry={loadAgain} />}

      {shown === null || (groups.length === 0 && circles === null && !shown.query) ? (
        !listError && <p className="loading">{t('common.loading', 'Loading…')}</p>
      ) : groups.length === 0 ? (
        // A list that could not be fetched is not an empty one: the error above says it all.
        !listError && <p className="empty-state">{shown.query ? t('tastings.list.noMatch', 'No tasting found.') : t('tastings.list.none', 'No tastings yet.')}</p>
      ) : groups.map((group) => (group.key === 'circles' ? <MyGroups key={group.key} title={group.title} rows={group.rows} /> : (
        <section key={group.key} className="tastings-group">
          <h2>{group.title}</h2>
          <ul className="tastings-index">
            {group.rows.map((row) => (
              <li key={row.id}>
                <Link to={`/tastings/${row.id}`} className="tastings-index-link">
                  <span className="tastings-index-name">
                    {row.name}
                    {/* The host's write-up of it has a page. */}
                    {row.published && <> <span className="tasting-tag">{t('wineLists.published', 'Published')}</span></>}
                  </span>
                  <span className="tastings-index-meta">
                    {[
                      row.date ? formatDayTime(row.date) : null,
                      row.place || null,
                      modeText(t, row.mode).name,
                      t('tastings.wineCount', { count: row.wines, defaultValue: '{{count}} wines' }),
                      row.role !== 'host' && row.host.name ? t('tastings.hostedBy', { name: row.host.name, defaultValue: 'Hosted by {{name}}' }) : null,
                    ].filter(Boolean).join(' · ')}
                  </span>
                  {group.key !== 'invited' && (row.state === 'waiting'
                    ? <span className="tasting-status tasting-status--waiting">{t('tastings.seats.waitingList', 'Waiting list')}</span>
                    : <span className={`tasting-status tasting-status--${row.status}`}>{statusText(t, row.status)}</span>)}
                </Link>
                {group.key === 'invited' && (
                  <span className="tastings-index-answer">
                    <button type="button" className="btn btn-primary btn-small" onClick={() => respond(row.id, true)}>{row.offer === 'waiting' ? joinWaitingText(t) : t('tastings.lobby.accept', 'Join')}</button>
                    <button type="button" className="btn btn-secondary btn-small" onClick={() => respond(row.id, false)}>{t('tastings.lobby.decline', 'Decline')}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )))}

      {canHost && (
        <p className="tastings-foot">
          <Link className="tasting-link-btn" to="/help#tastings">{t('nav.help', 'Help')}</Link>
          {early && !user?.isDemo && <button type="button" className="tasting-link-btn" onClick={() => setTelling(true)}>{t('earlyAccess.giveFeedback', 'Give feedback')}</button>}
        </p>
      )}
      <Suspense fallback={null}>
        {telling && <BetaFeedbackModal feature="tastings" onClose={() => setTelling(false)} />}
      </Suspense>
    </div>
  );
}
