import { Suspense, lazy, useState } from 'react';
import PropTypes from 'prop-types';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SCALE_META, convertRating } from '../../utils/ratingUtils';
import { formatDay, formatNumber } from '../../utils/appLocale';
import { scoreText } from './ScoreInput';
import { factsLine } from './WineFacts';
import { wineLine } from '../../config/tastings';

// The picture to share needs html-to-image, which nobody at the table should
// have to fetch: its code comes with the finished results. It is an extra, so
// where it cannot be fetched the results stand without it. A failed fetch
// answers with an error or, when index.js cancels it to reload the app once,
// with nothing.
const NO_SHARE = { default: () => null };
const TastingShare = lazy(() => import('./TastingShare').then((mod) => mod || NO_SHARE, () => NO_SHARE));

const byRank = (a, b) => ((a.result?.rank ?? Infinity) - (b.result?.rank ?? Infinity))
  || (a.letter.length - b.letter.length) || a.letter.localeCompare(b.letter);

/** The span every wine's scores are drawn on, so the rows can be compared by eye. */
function sharedSpan(glasses, scale) {
  const meta = SCALE_META[scale] || SCALE_META['100'];
  const all = glasses.flatMap((g) => (g.scores || [])
    .filter((s) => s.score !== null)
    .map((s) => convertRating(s.score, s.scale, scale)));
  if (!all.length) return { from: meta.min, to: meta.max };
  const pad = (meta.max - meta.min) * 0.06;
  const from = Math.max(meta.min, Math.min(...all) - pad);
  const to = Math.min(meta.max, Math.max(...all) + pad);
  return to - from < pad ? { from: Math.max(meta.min, from - pad), to: Math.min(meta.max, to + pad) } : { from, to };
}

function Spread({ glass, scale, span, myTasterId }) {
  const at = (value) => `${Math.min(100, Math.max(0, ((value - span.from) / (span.to - span.from)) * 100))}%`;
  const scores = (glass.scores || []).filter((s) => s.score !== null);
  return (
    <div className="tasting-spread" aria-hidden="true">
      {glass.result.low !== null && (
        <span className="tasting-spread-range" style={{ left: at(glass.result.low), width: `calc(${at(glass.result.high)} - ${at(glass.result.low)})` }} />
      )}
      {scores.map((s, i) => (
        <span
          key={`${s.taster}-${i}`}
          className={`tasting-spread-dot${String(s.taster) === String(myTasterId) ? ' tasting-spread-dot--mine' : ''}`}
          style={{ left: at(convertRating(s.score, s.scale, scale)) }}
        />
      ))}
      {glass.result.average !== null && <span className="tasting-spread-mean" style={{ left: at(glass.result.average) }} />}
    </div>
  );
}
Spread.propTypes = { glass: PropTypes.object.isRequired, scale: PropTypes.string.isRequired, span: PropTypes.object.isRequired, myTasterId: PropTypes.string };

/**
 * The results: every revealed wine, best first, with what the group thought
 * and how far apart they were; each row opens to everybody's score and note.
 * Above them, the questions a member is asked once after the evening, and for
 * a guest what happens to their scores.
 *
 * `answers` is null for a guest; for a member it holds the two callbacks,
 * each of which resolves when the answer has been stored.
 */
export default function TastingResults({ tasting, answers }) {
  const { t } = useTranslation();
  const location = useLocation();
  const [busy, setBusy] = useState(null);
  const [saved, setSaved] = useState(null);
  const glasses = tasting.glasses || [];
  const revealed = glasses.filter((g) => g.revealed).sort(byRank);
  const hidden = glasses.filter((g) => !g.revealed);
  const span = sharedSpan(revealed, tasting.scale);
  // The first three of the final order; none while a wine is hidden, or where nobody scored any.
  const podium = hidden.length ? [] : revealed.filter((g) => Number.isFinite(g.result?.rank)).slice(0, 3);
  const nameOf = new Map(tasting.tasters.map((taster) => [String(taster.id), taster.name]));
  const someone = t('tastings.results.someone', 'A taster');
  const number = (value) => formatNumber(value, { maximumFractionDigits: 1 });
  const askDrunk = revealed.filter((g) => g.askDrunk);
  const asked = tasting.guessFields.map((f) => f.field);
  const said = (facts) => factsLine(facts, asked, { lineup: tasting.flight || [], currency: tasting.currency });
  const points = (earned) => t('tastings.guess.earned', { points: number(earned.points), of: number(earned.of), defaultValue: '{{points}} of {{of}} points' });

  const answer = async (key, call) => {
    setBusy(key);
    const result = await call();
    setBusy(null);
    return result;
  };

  return (
    <section className="tasting-results">
      {answers && tasting.prompts.notes && (
        <div className="tasting-ask">
          <p className="tasting-ask-title">{t('tastings.ask.notesTitle', 'Save your notes to your cellar?')}</p>
          <p className="tasting-ask-text">{t('tastings.ask.notesText', 'Your scores and notes go into your journal as one entry, and your score onto your own bottles from this flight. Nothing is saved unless you say so.')}</p>
          <div className="tasting-ask-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy !== null}
              onClick={async () => { const done = await answer('notes', () => answers.notes(true)); if (done) setSaved(done); }}
            >
              {t('tastings.ask.notesYes', 'Save my notes')}
            </button>
            <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={() => answer('notes', () => answers.notes(false))}>
              {t('tastings.ask.no', 'No thanks')}
            </button>
          </div>
        </div>
      )}
      {saved && saved.saved && (
        <p className="alert alert-success" role="status">
          {t('tastings.ask.notesSaved', 'Saved to your journal.')} <Link to="/journal">{t('tastings.ask.openJournal', 'Open the journal')}</Link>
        </p>
      )}

      {tasting.me.guest && (
        <div className="tasting-ask tasting-ask--quiet">
          <p className="tasting-ask-text">
            {tasting.guestsDeletedAt
              ? t('tastings.guest.keptUntil', { date: formatDay(tasting.guestsDeletedAt), defaultValue: 'You joined as a guest. Your name and scores are deleted on {{date}}.' })
              : t('tastings.guest.kept', 'You joined as a guest. Your name and scores are deleted 30 days after the tasting closes.')}
            {' '}
            {t('tastings.guest.keepThem', 'Create a free account to keep them.')}
          </p>
          <Link className="btn btn-secondary btn-small" to="/login?mode=register" state={{ from: location.pathname }}>{t('tastings.guest.signUp', 'Create an account')}</Link>
        </div>
      )}

      {tasting.leaderboard && tasting.leaderboard.length > 0 && (
        <div className="tasting-card">
          <h2>{t('tastings.guess.leaderboard', 'Best guessers')}</h2>
          <ol className="tasting-leaderboard">
            {tasting.leaderboard.map((row) => (
              <li key={row.taster} className={String(row.taster) === String(tasting.me.tasterId) ? 'me' : ''}>
                <span>{nameOf.get(String(row.taster)) || someone}</span>
                <span>{points(row)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {revealed.length === 0 ? (
        <p className="empty-state">{t('tastings.results.none', 'No wine has been revealed yet. Results show here when the host reveals them.')}</p>
      ) : (
        <ol className="tasting-ranking">
          {revealed.map((g) => {
            const delta = g.result.myDelta;
            const mine = g.my && g.my.score !== null;
            return (
              <li key={g.letter} className={`tasting-ranked${g.result.rank === 1 ? ' tasting-ranked--first' : ''}`}>
                <div className="tasting-ranked-head">
                  <span className="tasting-ranked-rank">{g.result.rank ?? '–'}</span>
                  <div className="tasting-ranked-name">
                    <span className="tasting-ranked-letter">{g.letter}</span>
                    <span className="tasting-ranked-wine">
                      {g.wine && g.wine.wineId
                        ? <Link to={`/wines/${g.wine.wineId}`}>{wineLine(g.wine)}</Link>
                        : wineLine(g.wine)}
                    </span>
                    {g.result.mostDivisive && <span className="tasting-tag">{t('tastings.results.divisive', 'Most divisive')}</span>}
                  </div>
                  <span className="tasting-ranked-average">{g.result.average !== null ? scoreText(g.result.average, tasting.scale) : '–'}</span>
                </div>
                {g.result.count > 0 && <Spread glass={g} scale={tasting.scale} span={span} myTasterId={String(tasting.me.tasterId)} />}
                <p className="tasting-ranked-mine">
                  {t('tastings.results.scores', { count: g.result.count, defaultValue: '{{count}} scores' })}
                  {mine && <> · {t('tastings.results.yours', { score: scoreText(g.my.score, g.my.scale), defaultValue: 'you {{score}}' })}</>}
                  {mine && delta !== null && g.result.count > 1 && (
                    <> · {delta > 0
                      ? t('tastings.results.above', { n: number(delta), defaultValue: '{{n}} above the group' })
                      : delta < 0
                        ? t('tastings.results.below', { n: number(-delta), defaultValue: '{{n}} below the group' })
                        : t('tastings.results.same', 'right on the group')}</>
                  )}
                </p>
                {g.broughtBy && (
                  <p className="tasting-ranked-answer">{t('tastings.results.broughtBy', { name: g.broughtBy, defaultValue: 'Brought by {{name}}' })}</p>
                )}
                {g.answer && asked.some((field) => field !== 'wine') && (
                  <p className="tasting-ranked-answer">{said(g.answer) || t('tastings.guess.noAnswer', 'No answer on record')}</p>
                )}
                <details className="tasting-ranked-all">
                  <summary>{t('tastings.results.everyone', 'Everyone\'s scores and notes')}</summary>
                  <ul>
                    {(g.scores || []).map((s, i) => (
                      <li key={`${s.taster}-${i}`}>
                        <span className="tasting-ranked-who">{nameOf.get(String(s.taster)) || someone}</span>
                        <span className="tasting-ranked-score">{s.score !== null ? `${scoreText(s.score, s.scale)}${SCALE_META[s.scale]?.suffix || ''}` : '–'}</span>
                        {s.note && <span className="tasting-ranked-note">{s.note}</span>}
                        {s.points && (
                          <span className="tasting-ranked-guess">
                            {points(s.points)}{said(s.guess) ? `: ${said(s.guess)}` : ''}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            );
          })}
        </ol>
      )}

      {podium.length > 0 && <Suspense fallback={null}><TastingShare tasting={tasting} podium={podium} /></Suspense>}

      {answers && askDrunk.length > 0 && (
        <div className="tasting-ask">
          <p className="tasting-ask-title">{t('tastings.ask.drunkTitle', 'Mark your bottles as drunk?')}</p>
          <p className="tasting-ask-text">{t('tastings.ask.drunkText', 'Yes moves a bottle to your history on the day of the tasting, with your score. No leaves it in your cellar.')}</p>
          <ul className="tasting-ask-rows">
            {askDrunk.map((g) => (
              <li key={g.letter}>
                <span className="tasting-ask-wine">{wineLine(g.wine)}</span>
                <span className="tasting-ask-actions">
                  <button type="button" className="btn btn-primary btn-small" disabled={busy !== null} onClick={() => answer(g.letter, () => answers.bottle(g.letter, true))}>
                    {t('tastings.ask.drunkYes', 'Drunk')}
                  </button>
                  <button type="button" className="btn btn-secondary btn-small" disabled={busy !== null} onClick={() => answer(g.letter, () => answers.bottle(g.letter, false))}>
                    {t('tastings.ask.drunkNo', 'Keep')}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {hidden.length > 0 && revealed.length > 0 && (
        <p className="tasting-hidden-left">
          {t('tastings.results.hiddenLeft', { count: hidden.length, letters: hidden.map((g) => g.letter).join(', '), defaultValue: '{{count}} wines not revealed yet: {{letters}}' })}
        </p>
      )}
    </section>
  );
}

TastingResults.propTypes = {
  tasting: PropTypes.object.isRequired,
  answers: PropTypes.shape({ notes: PropTypes.func.isRequired, bottle: PropTypes.func.isRequired }),
};
