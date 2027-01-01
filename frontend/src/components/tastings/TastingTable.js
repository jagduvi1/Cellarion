import { Fragment, useEffect, useId, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import Icon from '../Icon';
import DrillSteps from './DrillSteps';
import FlavourPick from './FlavourPick';
import GridInput from './GridInput';
import ScoreInput, { scoreText } from './ScoreInput';
import RankingPanel from './RankingPanel';
import SaveState from './SaveState';
import WineFacts from './WineFacts';
import { scaleLabel } from '../../utils/ratingUtils';
import { formatNumber } from '../../utils/appLocale';
import { ownFlavours, tableFlavours } from '../../utils/tastingFlavours';
import { LIMITS, SCALES, asksForFlavours, entryDone, faultyText, flavoursText, glassOrder, gridFieldsOf, guessedAt, isRanked, lineupLine, lineupOf, methodText, placeText, rankedAtRevealText, shownAtRevealText, wineAtTable, wineLine } from '../../config/tastings';

const SWIPE_PX = 60;

/**
 * At the table: one glass at a time, by its letter. The taster scores it,
 * writes a line if they want, and swipes on. What they enter is kept on the
 * phone first (hooks/useTastingEntries), so the page never waits for the
 * network. A revealed glass shows its wine and is locked; a hidden one is served
 * blind to whoever holds the key too (config/tastings wineAtTable). By the note it
 * says that scores and notes are shown to the whole table at the reveal: a
 * taster who joined a running tasting has seen no lobby that told them.
 *
 * Where the wines are ranked instead of scored, the glass shows the place the
 * taster gave it, and below it is the order of its flight (RankingPanel). In a
 * semi-blind tasting the list of the wines is below that, the same for everyone:
 * whoever holds the key has no name on a hidden glass either.
 *
 * The fields of a glass stand in the order of config/tastings glassOrder. With
 * `drill` on it is one field at a time (DrillSteps). Where the tasting has a grid,
 * that everyone is shown what is entered is said before the first field: by the
 * note it would come after most of it is written.
 *
 * The glass on screen is followed by its letter, and everything typed for it
 * belongs to it: the fields start afresh with each glass, and one still
 * being typed in is finished for its own glass before the next is shown.
 */
export default function TastingTable({ tasting, entries, vocabulary, flavourWords, onShowResults }) {
  const { t } = useTranslation();
  const glasses = tasting.glasses || [];
  const ranking = isRanked(tasting);
  // Open on the first glass still to do, not on glass A every time. One from a
  // faulty bottle is not to do, except in an order, which has to place it.
  const [where, setWhere] = useState(() => {
    const open = glasses.findIndex((g) => !g.revealed && (ranking || !g.faulty) && !entryDone(g.my, tasting));
    const index = open === -1 ? 0 : open;
    return { letter: glasses[index] ? glasses[index].letter : null, index, led: false };
  });
  const touch = useRef(null);
  const table = useRef(null);
  const title = useRef(null);
  const nameId = useId();
  // "Next wine" on the last card of a glass goes with that glass, and the focus
  // with it. The first card of the next one takes it (DrillSteps); where there is
  // none, on a wine that is revealed, the letter does.
  useEffect(() => {
    if (where.led && title.current && !table.current.contains(document.activeElement)) title.current.focus({ preventScroll: true });
  }, [where]);
  // A wine taken out ahead of this one moves its place, not the taster; one
  // taken out from under them leaves them on the glass that took its place.
  const found = glasses.findIndex((g) => g.letter === where.letter);
  const at = found !== -1 ? found : Math.min(where.index, Math.max(0, glasses.length - 1));
  const glass = glasses[at];
  if (glass && (glass.letter !== where.letter || at !== where.index)) setWhere({ letter: glass.letter, index: at, led: false });

  if (!glass) return <p className="empty-state">{t('tastings.table.noWines', 'No wines in this tasting yet.')}</p>;

  const go = (to, led = false) => {
    if (to < 0 || to >= glasses.length || to === at) return;
    // A field still being typed in belongs to the glass on screen: leaving
    // it hands its text to that glass before the next one is shown.
    const typingIn = document.activeElement;
    if (typingIn && table.current && table.current.contains(typingIn) && typingIn.matches('input, textarea')) typingIn.blur();
    entries.flush();
    setWhere({ letter: glasses[to].letter, index: to, led });
    // From the foot of one wine to the name of the next: nothing in between says which wine it is.
    if (table.current.getBoundingClientRect().top < 0) table.current.scrollIntoView({ block: 'start' });
  };
  const onTouchStart = (e) => { touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; };
  const onTouchEnd = (e) => {
    const from = touch.current;
    touch.current = null;
    if (!from) return;
    // A drag that starts on the slider or in the note is that control's, not a swipe.
    if (e.target.closest('input, textarea')) return;
    const dx = e.changedTouches[0].clientX - from.x;
    const dy = e.changedTouches[0].clientY - from.y;
    if (Math.abs(dx) > SWIPE_PX && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? at + 1 : at - 1);
  };

  const entry = entries.entryOf(glass.letter);
  const state = entries.stateOf(glass.letter);
  const flights = tasting.counts.flights > 1;
  const canScore = tasting.can.score && !glass.revealed;
  const scale = entry.scale || tasting.scale;
  const asked = guessedAt(tasting, glass);
  const named = wineAtTable(tasting, glass);
  const lineup = tasting.mode === 'semi_blind' ? lineupOf(tasting) : [];
  // Where the wines are ranked: the place the taster gave a wine that is still
  // hidden, among the ones of its flight they have placed ("2 of 6"), or nothing.
  const placeOf = (g) => {
    const order = ranking && !g.revealed ? entries.rankingOf(g.flight).order : [];
    const rank = order.indexOf(g.letter) + 1;
    return rank ? placeText(t, rank, order.length) : '';
  };
  const myPlace = placeOf(glass);
  const gridFields = gridFieldsOf(tasting);
  const gridded = gridFields.length > 0;
  const drilling = Boolean(tasting.drill) && gridded;
  const onGrid = (grid) => entries.edit(glass.letter, { grid });
  const onGuess = (guess) => entries.edit(glass.letter, { guess });
  const flavoured = asksForFlavours(tasting);
  // What is said by the note of a ranking names no flavours either.
  const saidFirst = gridded || (ranking && flavoured);

  const scoring = (
    <>
      {tasting.ownScale && !ranking && (
        <label className="tasting-scale-pick">
          <span>{t('tastings.table.yourScale', 'Your scale')}</span>
          <select
            className="input"
            value={scale}
            // A score means something else on another scale: changing the scale clears it.
            onChange={(e) => entries.edit(glass.letter, { scale: e.target.value, score: null })}
          >
            {SCALES.map((s) => <option key={s} value={s}>{scaleLabel(s, t)}</option>)}
          </select>
        </label>
      )}
      {ranking ? (
        <dl className={`tasting-glass-rank${myPlace ? '' : ' tasting-glass-rank--none'}`}>
          <dt>{methodText(t, 'rank')}</dt>
          <dd>{myPlace || t('tastings.rank.none', 'Not ranked yet')}</dd>
        </dl>
      ) : (
        <>
          <ScoreInput value={entry.score} scale={scale} onChange={(score) => entries.edit(glass.letter, { score })} />
          {/* It keeps its room once there is a score, which a typed one gets as its field is left: what is pressed then does not move away. */}
          <p className="help-text" style={entry.score === null ? undefined : { visibility: 'hidden' }}>{t('tastings.table.hint', 'Drag, tap − and +, or type a score.')}</p>
        </>
      )}
    </>
  );
  const noting = (
    <>
      <label className="tasting-note">
        <span className="tasting-sr">{t('tastings.table.note', 'Your note')}</span>
        <textarea
          className="input"
          rows={3}
          maxLength={LIMITS.note}
          value={entry.note || ''}
          placeholder={t('tastings.table.notePlaceholder', 'A line about this wine (optional)')}
          onChange={(e) => entries.edit(glass.letter, { note: e.target.value })}
          onBlur={() => entries.flush()}
          aria-describedby={[saidFirst && 'tasting-grid-shown', (ranking || !gridded) && 'tasting-note-shown'].filter(Boolean).join(' ')}
        />
      </label>
      {(ranking || !gridded) && (
        <p className="help-text tasting-note-shown" id="tasting-note-shown">{ranking ? rankedAtRevealText(t) : shownAtRevealText(t)}</p>
      )}
    </>
  );
  const tagging = flavoured && canScore && (
    <FlavourPick
      value={entry.flavours}
      own={ownFlavours(glasses, entries.entryOf, glass.letter)}
      table={tableFlavours(glasses)}
      words={flavourWords}
      typed={entries.flavourTextOf(glass.letter)}
      onTyped={(text) => entries.keepFlavourText(glass.letter, text)}
      onChange={(flavours) => entries.edit(glass.letter, { flavours })}
      onLeave={() => entries.flush()}
      named={drilling}
    />
  );
  const guessing = asked.length > 0 && (
    <fieldset className="tasting-guess">
      <legend>{t('tastings.guess.yours', 'Your guess')}</legend>
      <WineFacts fields={asked} value={entry.guess} onChange={onGuess} vocabulary={vocabulary} lineup={lineupOf(tasting)} currency={tasting.currency} />
    </fieldset>
  );
  const parts = {
    grid: <GridInput fields={gridFields} value={entry.grid} onChange={onGrid} onLeave={() => entries.flush()} />,
    flavours: tagging,
    guess: guessing,
    // Under a grid what they think of the wine is set off from what they found in it.
    score: gridded ? <div className="tasting-grid-verdict">{scoring}</div> : scoring,
    note: noting,
  };

  return (
    <section className="tasting-table" ref={table} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="tasting-glass-nav">
        <button type="button" className="tasting-glass-step" onClick={() => go(at - 1)} disabled={at === 0} aria-label={t('tastings.table.previous', 'Previous wine')}>
          <Icon icon={ChevronLeft} size={22} />
        </button>
        <div className="tasting-glass-title" ref={title} tabIndex={-1}>
          <span className="tasting-glass-letter" id={nameId}>{t('tastings.table.wine', { letter: glass.letter, defaultValue: 'Wine {{letter}}' })}</span>
          <span className="tasting-glass-place">
            {flights
              ? t('tastings.table.placeInFlight', { n: at + 1, total: glasses.length, flight: glass.flight, defaultValue: '{{n}} of {{total}} · flight {{flight}}' })
              : t('tastings.table.place', { n: at + 1, total: glasses.length, defaultValue: '{{n}} of {{total}}' })}
          </span>
        </div>
        <button type="button" className="tasting-glass-step" onClick={() => go(at + 1)} disabled={at === glasses.length - 1} aria-label={t('tastings.table.next', 'Next wine')}>
          <Icon icon={ChevronRight} size={22} />
        </button>
      </div>

      {named
        ? <p className="tasting-glass-wine">{wineLine(named)}</p>
        : <p className="tasting-glass-wine tasting-glass-wine--hidden">{t('tastings.table.hidden', 'Served blind')}</p>}
      {glass.faulty && <p className="tasting-glass-faulty"><span className="tasting-tag tasting-tag--faulty">{faultyText(t)}</span></p>}

      {glass.revealed ? (
        <div className="tasting-glass-locked">
          <p className="tasting-glass-locked-line"><Icon icon={Lock} size="sm" /> {ranking ? t('tastings.status.revealed', 'Results are in') : t('tastings.table.revealed', 'Revealed. Scores are locked.')}</p>
          <dl className="tasting-glass-figures">
            <div>
              <dt>{t('tastings.results.group', 'Group')}</dt>
              <dd>{!glass.result || glass.result.average === null ? '–' : ranking ? formatNumber(glass.result.average, { maximumFractionDigits: 2 }) : scoreText(glass.result.average, tasting.scale)}</dd>
            </div>
            <div>
              <dt>{t('tastings.results.you', 'You')}</dt>
              <dd>{ranking ? glass.my?.rank ?? '–' : glass.my && glass.my.score !== null ? scoreText(glass.my.score, glass.my.scale) : '–'}</dd>
            </div>
          </dl>
          {flavoured && glass.my?.flavours?.length > 0 && (
            <p className="tasting-flavours-mine">
              <span className="tasting-sr">{flavoursText(t)}: </span>
              {glass.my.flavours.map((word) => <span key={word.name} className="tasting-tag tasting-tag--quiet tasting-flavour">{word.name}</span>)}
            </p>
          )}
          {glass.my && glass.my.note && <p className="tasting-glass-mynote">{glass.my.note}</p>}
          <button type="button" className="btn btn-secondary" onClick={onShowResults}>{t('tastings.table.seeResults', 'See the results')}</button>
        </div>
      ) : canScore ? (
        <div className="tasting-glass-entry" key={glass.letter}>
          {saidFirst && <p className="help-text tasting-grid-shown" id="tasting-grid-shown">{shownAtRevealText(t)}</p>}
          {drilling ? (
            <DrillSteps
              tasting={tasting}
              asked={asked}
              entry={entry}
              vocabulary={vocabulary}
              flavours={tagging || null}
              onGrid={onGrid}
              onGuess={onGuess}
              onLeave={() => entries.flush()}
              onNextWine={at < glasses.length - 1 ? () => go(at + 1, true) : null}
              led={where.led}
              glassName={nameId}
              // Where the wines are ranked no glass has a score: the order is below, and the last card is the note.
              lastName={ranking ? t('tastings.table.note', 'Your note') : t('tastings.score.label', 'Your score')}
              lastDone={ranking ? Boolean(entry.note) : entry.score !== null}
            >
              {!ranking && scoring}
              {noting}
            </DrillSteps>
          ) : glassOrder(tasting).map((part) => <Fragment key={part}>{parts[part]}</Fragment>)}
          <SaveState state={state} />
        </div>
      ) : (
        <p className="tasting-glass-locked-line">{t('tastings.table.notOpen', 'This wine cannot be scored right now.')}</p>
      )}

      {ranking && canScore && <RankingPanel key={glass.flight} tasting={tasting} entries={entries} flight={glass.flight} />}

      <ol className="tasting-dots" aria-label={t('tastings.table.allWines', 'All wines')}>
        {glasses.map((g, i) => {
          const place = placeOf(g);
          const scored = ranking ? Boolean(place) : entryDone(entries.entryOf(g.letter), tasting);
          const kind = g.revealed ? 'revealed' : scored ? 'scored' : 'open';
          const wine = t('tastings.table.wine', { letter: g.letter, defaultValue: 'Wine {{letter}}' });
          // The state is in the name, not in the colour alone.
          const name = g.revealed
            ? t('tastings.table.wineRevealed', { letter: g.letter, defaultValue: 'Wine {{letter}}, revealed' })
            : scored && !ranking
              ? t('tastings.table.wineScored', { letter: g.letter, defaultValue: 'Wine {{letter}}, scored' })
              : [wine, place].filter(Boolean).join(', ');
          return (
            <li key={g.letter}>
              <button
                type="button"
                className={`tasting-dot tasting-dot--${kind}${i === at ? ' tasting-dot--current' : ''}`}
                onClick={() => go(i)}
                aria-current={i === at ? 'true' : undefined}
                aria-label={name}
              >
                {g.letter}
              </button>
            </li>
          );
        })}
      </ol>

      {lineup.length > 0 && (
        <details className="tasting-card tasting-wines">
          <summary>{t('tastings.lobby.lineup', 'The wines, in no particular order')}</summary>
          <ul className="tasting-lineup">
            {lineup.map((row, i) => <li key={row.id || i}>{row.letters && <strong>{row.letters.join(', ')} </strong>}{lineupLine(row)}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}

TastingTable.propTypes = {
  tasting: PropTypes.object.isRequired,
  entries: PropTypes.object.isRequired,
  vocabulary: PropTypes.object,
  flavourWords: PropTypes.object,
  onShowResults: PropTypes.func.isRequired,
};
