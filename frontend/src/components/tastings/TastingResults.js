import { Fragment, Suspense, lazy, useState } from 'react';
import PropTypes from 'prop-types';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { SCALE_META, convertRating } from '../../utils/ratingUtils';
import { formatDay, formatNumber } from '../../utils/appLocale';
import { importOptional } from '../../utils/chunkReload';
import { placesGiven } from '../../utils/tastingRanking';
import { drunkPromise, notesPromise } from '../../utils/tastingSaved';
import { scoreText } from './ScoreInput';
import CompareCard from './CompareCard';
import FlavourLines, { FlavourGlance, tellsFlavours } from './FlavourLines';
import GridCompare from './GridCompare';
import GridSummary from './GridSummary';
import TastingStats from './TastingStats';
import TastingCostShare from './TastingCostShare';
import { factsLine } from './WineFacts';
import WriteupLink from './WriteupLink';
import { averageRankText, faultyText, glassOrder, isRanked, lineupOf, onlyShowsPrices, placeText, wineLine, writeupAboutText } from '../../config/tastings';

// The picture to share needs html-to-image, which nobody at the table should
// have to fetch: its code comes with the finished results. Nobody has asked for
// it then, so where it cannot be fetched the results stand without the button.
const NO_SHARE = { default: () => null };
const TastingShare = lazy(() => importOptional(() => import('./TastingShare')).then((mod) => (mod && mod.default ? mod : NO_SHARE)));

/** Best first; the wines without a rank last, by letter: the ones nobody judged, and one from a faulty bottle. Also the order of the print-out (TastingPrint). */
export const byRank = (a, b) => ((a.result?.rank ?? Infinity) - (b.result?.rank ?? Infinity))
  || (a.letter.length - b.letter.length) || a.letter.localeCompare(b.letter);

/** Where the wines are ranked, a place is a place in the wine's flight: flight by flight, best first. */
const byFlight = (a, b) => (a.flight - b.flight) || byRank(a, b);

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

/** `valueOf` reads a taster's entry on the line: their score on the tasting's scale, or their rank; null draws nothing. */
function Spread({ glass, valueOf, span, myTasterId }) {
  const at = (value) => `${Math.min(100, Math.max(0, ((value - span.from) / (span.to - span.from)) * 100))}%`;
  const scores = (glass.scores || []).filter((s) => valueOf(s) !== null);
  return (
    <div className="tasting-spread" aria-hidden="true">
      {glass.result.low !== null && (
        <span className="tasting-spread-range" style={{ left: at(glass.result.low), width: `calc(${at(glass.result.high)} - ${at(glass.result.low)})` }} />
      )}
      {scores.map((s, i) => (
        <span
          key={`${s.taster}-${i}`}
          className={`tasting-spread-dot${String(s.taster) === String(myTasterId) ? ' tasting-spread-dot--mine' : ''}`}
          style={{ left: at(valueOf(s)) }}
        />
      ))}
      {glass.result.average !== null && <span className="tasting-spread-mean" style={{ left: at(glass.result.average) }} />}
    </div>
  );
}
Spread.propTypes = { glass: PropTypes.object.isRequired, valueOf: PropTypes.func.isRequired, span: PropTypes.object.isRequired, myTasterId: PropTypes.string };

/**
 * The results: every revealed wine, best first, with what the group thought
 * and how far apart they were; each row opens to everybody's score and note, and
 * where the tasting has a grid to how they placed the wine (GridCompare). Where
 * they named its flavours the three most of them chose are in sight, and the rest
 * with the scores and notes (FlavourLines).
 * Where the wines were ranked the figures are ranks, lower is better, and the
 * line runs from first to last place in the flight. A wine from a faulty bottle
 * has no place, and those of the others count without it, as the server sends them.
 * Above them, the questions a member is asked once after the evening, the link
 * of the host's write-up once there is one, for a guest what happens to their
 * scores, and what the reader pays of its cost.
 *
 * `answers` is null for a guest; for a member it holds the two callbacks,
 * each of which resolves when the answer has been stored. A guest who is
 * `signedIn` has an account already, and the page around this one offers to move
 * their entries there. `onReveal` takes the host, who is waited for until a wine
 * is revealed, to where that is done.
 */
export default function TastingResults({ tasting, answers, signedIn = false, onReveal }) {
  const { t } = useTranslation();
  const location = useLocation();
  const [busy, setBusy] = useState(null);
  const [saved, setSaved] = useState(null);
  // A bottle was marked as drunk from here: its row is gone, and the last one takes the card along.
  const [moved, setMoved] = useState(false);
  const glasses = tasting.glasses || [];
  const ranking = isRanked(tasting);
  const revealed = glasses.filter((g) => g.revealed).sort(ranking ? byFlight : byRank);
  const hidden = glasses.filter((g) => !g.revealed);
  // How many wines of its flight have a place: a faulty one has none.
  const inFlight = (g) => glasses.filter((one) => one.flight === g.flight && !one.faulty).length;
  // How many ranked the flight. A bottle that joined it late may have been ranked by fewer, which its row then says.
  const rankers = (g) => Math.max(...revealed.filter((one) => one.flight === g.flight).map((one) => one.result.count));
  // The lines are there to compare the wines by eye. One from a faulty bottle has none: its scores would push the others together.
  const scoreSpan = sharedSpan(revealed.filter((g) => !g.faulty), tasting.scale);
  const spanOf = (g) => (ranking ? { from: 1, to: inFlight(g) } : scoreSpan);
  const valueOf = (s) => (ranking ? s.rank ?? null : s.score === null ? null : convertRating(s.score, s.scale, tasting.scale));
  // The first three of the final order; none while a wine is hidden, or where
  // nobody judged any. Flights that were ranked one by one have no first three
  // between them, since a place is a place in its own flight: there it is the
  // first of each.
  const placed = hidden.length ? [] : revealed.filter((g) => Number.isFinite(g.result?.rank));
  const flightBySelf = ranking && tasting.counts.flights > 1;
  const podium = (flightBySelf ? placed.filter((g, i) => !i || placed[i - 1].flight !== g.flight) : placed).slice(0, 3);
  const nameOf = new Map(tasting.tasters.map((taster) => [String(taster.id), taster.name]));
  const someone = t('tastings.results.someone', 'A taster');
  const number = (value) => formatNumber(value, { maximumFractionDigits: 1 });
  // How far the reader is from the group: a rank to the two decimals the places go by.
  const figure = (value) => (ranking ? formatNumber(value, { maximumFractionDigits: 2 }) : number(value));
  const askDrunk = revealed.filter((g) => g.askDrunk);
  const asked = tasting.guessFields.map((f) => f.field);
  const said = (facts) => factsLine(facts, asked, { lineup: lineupOf(tasting), currency: tasting.currency });
  // What a wine is, for what was guessed, and what it cost where the host shows that. An answer brings its own currency.
  const answerText = (g) => (g.answer ? factsLine(g.answer, onlyShowsPrices(tasting) ? [...asked, 'price'] : asked) : '');
  // The guessing, once somebody has a point. What there was to earn is not the same for everybody, so a place goes
  // by the share of it, as the server orders them (backend services/tastingGuessTable byShare); the same share is the same place.
  const share = (row) => row.points / row.of;
  const guessers = (tasting.leaderboard || []).filter((row) => row.of > 0)
    .map((row, _, all) => ({ ...row, place: 1 + all.filter((other) => share(other) > share(row)).length }));
  const points = (earned) => t('tastings.guess.earned', { points: number(earned.points), of: number(earned.of), defaultValue: '{{points}} of {{of}} points' });
  // A name alone would read as their note, and the points first as part of their score. At a faulty wine there was nothing to earn.
  const guessOf = (g, s) => {
    const guess = [said(s.guess) || '–', !g.faulty && `(${points(s.points)})`].filter(Boolean).join(' ');
    return t('tastings.guess.given', { guess, defaultValue: 'Guess: {{guess}}' });
  };
  // What one taster gave a wine beside their score, which stands by their name: by the parts of glassOrder.
  const given = (g, s) => ({
    grid: <GridSummary grid={s.grid} />,
    flavours: s.flavours?.length > 0 && <span className="tasting-ranked-flavours">{s.flavours.map((word) => word.name).join(', ')}</span>,
    guess: s.points && (!g.faulty || said(s.guess)) && <span className="tasting-ranked-guess">{guessOf(g, s)}</span>,
    note: s.note && <span className="tasting-ranked-note">{s.note}</span>,
  });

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
          <p className="tasting-ask-text">{notesPromise(t, tasting)}</p>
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
      {saved && saved.saved && (saved.already || saved.journalEntries.length > 0) && (
        <p className="alert alert-success" role="status">
          {t('tastings.ask.notesSaved', 'Saved to your journal.')} <Link to="/journal">{t('tastings.ask.openJournal', 'Open the journal')}</Link>
        </p>
      )}

      {tasting.writeup?.published && tasting.me.role !== 'host' && (
        <div className="tasting-ask tasting-ask--quiet">
          <p className="tasting-ask-title">{t('tastings.writeup.title', 'Write-up')}</p>
          <p className="tasting-ask-text">{writeupAboutText(t)}</p>
          <WriteupLink token={tasting.writeup.token} />
        </div>
      )}

      {tasting.me.guest && (
        <div className="tasting-ask tasting-ask--quiet">
          <p className="tasting-ask-text">
            {tasting.guestsDeletedAt
              ? t('tastings.guest.keptUntil', { date: formatDay(tasting.guestsDeletedAt), defaultValue: 'You joined as a guest. Your name and what you entered are deleted on {{date}}.' })
              : t('tastings.guest.kept', 'You joined as a guest. Your name and what you entered are deleted 30 days after the tasting closes.')}
            {!signedIn && <> {t('tastings.guest.keepThem', 'Create a free account to keep them.')}</>}
          </p>
          {!signedIn && <Link className="btn btn-secondary btn-small" to="/login?mode=register" state={{ from: location.pathname }}>{t('tastings.guest.signUp', 'Create an account')}</Link>}
        </div>
      )}

      <TastingCostShare tasting={tasting} />

      {guessers.some((row) => row.points > 0) && (
        <div className="tasting-card">
          <h2>{t('tastings.guess.leaderboard', 'Best guessers')}</h2>
          <ol className="tasting-leaderboard">
            {guessers.map((row) => (
              <li key={row.taster} data-place={row.place} className={String(row.taster) === String(tasting.me.tasterId) ? 'me' : ''}>
                <span>{nameOf.get(String(row.taster)) || someone}</span>
                <span>{points(row)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <CompareCard tasting={tasting} />

      <TastingStats tasting={tasting} />

      {revealed.length === 0 ? (tasting.can.reveal && onReveal ? (
        <div className="empty-state">
          <p>{t('tastings.reveal.help', 'A reveal shows the wine and what everyone thought of it, and locks that.')}</p>
          <button type="button" className="btn btn-primary" onClick={onReveal}>{t('tastings.reveal.title', 'Reveal')}</button>
        </div>
      ) : (
        <p className="empty-state">{t('tastings.results.none', 'No wine has been revealed yet. Results show here when the host reveals them.')}</p>
      )) : (
        <ol className="tasting-ranking">
          {revealed.map((g) => {
            const delta = g.result.myDelta;
            const mine = ranking ? g.my && g.my.rank : g.my && g.my.score !== null;
            // Above the group is closer to first place, which is the smaller rank.
            const lead = ranking ? -delta : delta;
            // A flight of one wine has no first and last to draw a line between.
            const drawn = g.result.count > 0 && !g.faulty && (!ranking || inFlight(g) > 1);
            const byFewer = ranking && !g.faulty && g.result.count < rankers(g);
            // Of a faulty wine that was ranked there is no figure to say.
            const counted = !ranking || byFewer || mine;
            return (
              <li key={g.letter} className={`tasting-ranked${g.result.rank === 1 ? ' tasting-ranked--first' : ''}`}>
                <div className="tasting-ranked-head">
                  <span className={`count ${g.result.rank === 1 ? 'count--brand' : 'count--neutral'}`}>{g.result.rank ?? '–'}</span>
                  <div className="tasting-ranked-name">
                    <span className="tasting-ranked-letter">{g.letter}</span>
                    <span className="tasting-ranked-wine">
                      {g.wine && g.wine.wineId
                        ? <Link to={`/wines/${g.wine.wineId}`}>{wineLine(g.wine)}</Link>
                        : wineLine(g.wine)}
                    </span>
                    {flightBySelf && <span className="tasting-tag tasting-tag--quiet">{t('tastings.flight.flightN', { n: g.flight, defaultValue: 'Flight {{n}}' })}</span>}
                    {g.result.mostDivisive && <span className="tasting-tag">{t('tastings.results.divisive', 'Most divisive')}</span>}
                  </div>
                  <span className={`tasting-ranked-average${ranking ? ' tasting-ranked-average--rank' : ''}`}>
                    {g.result.average === null ? '–' : ranking ? averageRankText(t, g.result.average) : scoreText(g.result.average, tasting.scale)}
                  </span>
                </div>
                {g.faulty && <p className="tasting-ranked-faulty"><span className="tasting-tag tasting-tag--faulty">{faultyText(t)}</span></p>}
                {drawn && <Spread glass={g} valueOf={valueOf} span={spanOf(g)} myTasterId={String(tasting.me.tasterId)} />}
                {drawn && ranking && <div className="tasting-score-ends" aria-hidden="true"><span>1</span><span>{inFlight(g)}</span></div>}
                {counted && <p className="tasting-ranked-mine">
                  {!ranking && t('tastings.results.scores', { count: g.result.count, defaultValue: '{{count}} scores' })}
                  {byFewer && t('tastings.results.rankedBy', { n: g.result.count, total: rankers(g), defaultValue: 'Ranked by {{n}} of {{total}}' })}
                  {mine && <>{ranking && !byFewer ? '' : ' · '}{t('tastings.results.yours', { score: ranking ? String(g.my.rank) : scoreText(g.my.score, g.my.scale), defaultValue: 'you {{score}}' })}</>}
                  {mine && delta !== null && g.result.count > 1 && (
                    <> · {lead > 0
                      ? t('tastings.results.above', { n: figure(lead), defaultValue: '{{n}} above the group' })
                      : lead < 0
                        ? t('tastings.results.below', { n: figure(-lead), defaultValue: '{{n}} below the group' })
                        : t('tastings.results.same', 'right on the group')}</>
                  )}
                </p>}
                <FlavourGlance flavours={g.flavours} />
                {g.broughtBy && (
                  <p className="tasting-ranked-answer">{t('tastings.results.broughtBy', { name: g.broughtBy, defaultValue: 'Brought by {{name}}' })}</p>
                )}
                {(answerText(g) || (g.answer && asked.some((field) => field !== 'wine'))) && (
                  <p className="tasting-ranked-answer">{answerText(g) || t('tastings.guess.noAnswer', 'No answer on record')}</p>
                )}
                <GridCompare tasting={tasting} glass={g} />
                {(g.scores?.length > 0 || tellsFlavours(g.flavours)) && (
                  <details className="tasting-ranked-all">
                    <summary>{ranking ? t('tastings.results.everyoneRanked', 'Everyone\'s ranks and notes') : t('tastings.results.everyone', 'Everyone\'s scores and notes')}</summary>
                    <FlavourLines flavours={g.flavours} />
                    <ul>
                      {(g.scores || []).map((s, i) => (
                        <li key={`${s.taster}-${i}`}>
                          <span className="tasting-ranked-who">{nameOf.get(String(s.taster)) || someone}</span>
                          <span className="tasting-ranked-score">
                            {valueOf(s) === null ? '–' : ranking ? placeText(t, s.rank, placesGiven(glasses, g.flight, s.taster)) : `${scoreText(s.score, s.scale)}${SCALE_META[s.scale]?.suffix || ''}`}
                          </span>
                          {glassOrder(tasting).map((part) => <Fragment key={part}>{given(g, s)[part]}</Fragment>)}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ol>
      )}

      {podium.length > 0 && <Suspense fallback={null}><TastingShare tasting={tasting} podium={podium} /></Suspense>}

      {answers && askDrunk.length > 0 && (
        <div className="tasting-ask">
          <p className="tasting-ask-title">{t('tastings.ask.drunkTitle', 'Mark your bottles as drunk?')}</p>
          <p className="tasting-ask-text">{drunkPromise(t, tasting, askDrunk)}</p>
          <ul className="tasting-ask-rows">
            {askDrunk.map((g) => (
              <li key={g.letter}>
                <span className="tasting-ask-wine">{wineLine(g.wine)}</span>
                <span className="tasting-ask-actions">
                  <button type="button" className="btn btn-primary btn-small" disabled={busy !== null} onClick={async () => { const done = await answer(g.letter, () => answers.bottle(g.letter, true)); if (done && done.drunk) setMoved(true); }}>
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
      {moved && <p className="alert alert-success" role="status">{t('tastings.ask.drunkDone', 'Moved to your history. You can move a bottle back from there for two days.')}</p>}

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
  signedIn: PropTypes.bool,
  onReveal: PropTypes.func,
};
