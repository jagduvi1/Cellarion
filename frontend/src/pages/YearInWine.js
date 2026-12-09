import { useState, useEffect, useCallback } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getYearInWine } from '../api/stats';
import { useFeature, useFeatureFlagsReady } from '../utils/featureFlags';
import { friendlyError, responseError } from '../utils/friendlyError';
import { readStored, writeStored } from '../utils/safeStorage';
import { cardsFor, invitedKey, latestYear, seenKey } from '../utils/yearInWine';
import useTaxonomyNames from '../hooks/useTaxonomyNames';
import BetaBadge from '../components/BetaBadge';
import YearCard, { loadWorldMap } from '../components/yearInWine/YearCard';
import YearStory from '../components/yearInWine/YearStory';
import YearSharePanel from '../components/yearInWine/YearSharePanel';
import './YearInWine.css';

const MIN_YEAR = 2000; // backend services/yearInWine MIN_YEAR

function reducedMotion() {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;
}

/**
 * Your year in wine: the member's calendar year from their own bottles
 * (GET /api/stats/year-in-wine, the server's services/yearInWine). The first
 * visit to a year plays the run-through, one poster at a time; a later one,
 * or a reader who asked for less motion, opens on the full page with every
 * poster at once. What it cost starts covered on every visit.
 *
 * A year opens when it is over, on 1 January by the reader's own clock. Until
 * then the running year is locked: its address leads to the last full year,
 * and the server refuses it too.
 */
export default function YearInWine() {
  const { t } = useTranslation();
  const { apiFetch } = useAuth();
  const { year: yearParam } = useParams();
  const on = useFeature('yearInWine');
  const flagsReady = useFeatureFlagsReady();
  const names = useTaxonomyNames();
  const latest = latestYear();
  const asked = yearParam != null && /^\d{4}$/.test(yearParam) ? Number(yearParam) : null;
  const badParam = yearParam != null && (asked == null || asked < MIN_YEAR || asked > latest);
  const year = asked != null && !badParam ? asked : latest;

  const [state, setState] = useState({ loading: true, error: null, y: null });
  const [mode, setMode] = useState('full');
  const [money, setMoney] = useState('covered');

  useEffect(() => {
    if (!on || badParam) return undefined;
    const controller = new AbortController();
    setState({ loading: true, error: null, y: null });
    setMoney('covered');
    (async () => {
      try {
        const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        const res = await getYearInWine(apiFetch, { year, timeZone, signal: controller.signal });
        if (!res.ok) {
          const error = await responseError(res, t);
          if (!controller.signal.aborted) setState({ loading: false, error, y: null });
          return;
        }
        const data = await res.json();
        if (controller.signal.aborted) return;
        const y = data.yearInWine;
        if (cardsFor(y).includes('world')) loadWorldMap();
        // Looking at a year is the answer to its invitation: the New Year
        // dialog (YearInWineInvite) is not shown for it afterwards.
        if (cardsFor(y).length > 0) writeStored(invitedKey(y.year), '1');
        const played = readStored(seenKey(y.year)) === '1';
        setMode(cardsFor(y).length > 0 && !played && !reducedMotion() ? 'story' : 'full');
        setState({ loading: false, error: null, y });
      } catch (err) {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setState({ loading: false, error: friendlyError(err, t), y: null });
      }
    })();
    return () => controller.abort();
  }, [apiFetch, year, on, badParam, t]);

  const y = state.y;
  const storyDone = useCallback(() => {
    if (y) writeStored(seenKey(y.year), '1');
    setMode('full');
  }, [y]);
  const reveal = useCallback(() => setMoney('shown'), []);
  const decline = useCallback(() => setMoney('declined'), []);

  if (flagsReady && !on) return <Navigate to="/statistics" replace />;
  if (badParam) return <Navigate to="/year-in-wine" replace />;

  const header = (
    <header className="yiw-header">
      <div className="yiw-title-row">
        <h1 className="yiw-title">{t('yearInWine.pageTitle', { year })}</h1>
        <BetaBadge feature="yearInWine" note={t('yearInWine.betaNote')} />
      </div>
    </header>
  );

  const years = (
    <nav className="yiw-years">
      {year > MIN_YEAR
        ? <Link to={`/year-in-wine/${year - 1}`} aria-label={t('yearInWine.pageTitle', { year: year - 1 })}>← {year - 1}</Link>
        : <span />}
      {year < latest && (
        <Link to={`/year-in-wine/${year + 1}`} aria-label={t('yearInWine.pageTitle', { year: year + 1 })}>{year + 1} →</Link>
      )}
    </nav>
  );

  if (!flagsReady || state.loading) {
    return <div className="yiw-page">{header}<p className="yiw-status">{t('yearInWine.loading')}</p></div>;
  }
  if (state.error) {
    return <div className="yiw-page">{header}<p className="yiw-error" role="alert">{state.error}</p>{years}</div>;
  }

  const cards = cardsFor(y);
  if (cards.length === 0) {
    return (
      <div className="yiw-page">
        {header}
        <p className="yiw-status">{t('yearInWine.empty', { year: y.year })}</p>
        <p className="yiw-page-actions"><Link to="/cellars" className="btn btn-secondary">{t('yearInWine.emptyCta')}</Link></p>
        {years}
      </div>
    );
  }

  if (mode === 'story') {
    return (
      <div className="yiw-page is-story">
        {header}
        <YearStory y={y} cards={cards} names={names} money={money} onReveal={reveal} onDecline={decline} onDone={storyDone} />
      </div>
    );
  }

  return (
    <div className="yiw-page">
      {header}
      <div className="yiw-cards">
        {cards.map((id) => (
          <section key={id} className={`yiw-card yiw-poster yiw-card-${id}`}>
            <YearCard id={id} y={y} names={names} links money={money} onReveal={reveal} onDecline={decline} />
          </section>
        ))}
      </div>
      <p className="yiw-page-actions">
        <button type="button" className="btn btn-small btn-secondary" onClick={() => setMode('story')}>{t('yearInWine.watchAgain')}</button>
      </p>
      <YearSharePanel y={y} names={names} money={money} />
      {years}
    </div>
  );
}
