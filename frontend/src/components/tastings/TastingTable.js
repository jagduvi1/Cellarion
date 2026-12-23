import { useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Check, CloudOff, Lock } from 'lucide-react';
import Icon from '../Icon';
import ScoreInput, { scoreText } from './ScoreInput';
import WineFacts from './WineFacts';
import { scaleLabel } from '../../utils/ratingUtils';
import { LIMITS, SCALES, shownAtRevealText, wineLine } from '../../config/tastings';

const SWIPE_PX = 60;

/**
 * At the table: one glass at a time, by its letter. The taster scores it,
 * writes a line if they want, and swipes on. What they enter is kept on the
 * phone first (hooks/useTastingEntries), so the page never waits for the
 * network. A revealed glass shows its wine and is locked. By the note it
 * says that scores and notes are shown to the whole table at the reveal: a
 * taster who joined a running tasting has seen no lobby that told them.
 *
 * The glass on screen is followed by its letter, and everything typed for it
 * belongs to it: the fields start afresh with each glass, and one still
 * being typed in is finished for its own glass before the next is shown.
 */
export default function TastingTable({ tasting, entries, vocabulary, onShowResults }) {
  const { t } = useTranslation();
  const glasses = tasting.glasses || [];
  // Open on the first glass still to do, not on glass A every time.
  const [where, setWhere] = useState(() => {
    const open = glasses.findIndex((g) => !g.revealed && !(g.my && g.my.score !== null));
    const index = open === -1 ? 0 : open;
    return { letter: glasses[index] ? glasses[index].letter : null, index };
  });
  const touch = useRef(null);
  const table = useRef(null);
  // A wine taken out ahead of this one moves its place, not the taster; one
  // taken out from under them leaves them on the glass that took its place.
  const found = glasses.findIndex((g) => g.letter === where.letter);
  const at = found !== -1 ? found : Math.min(where.index, Math.max(0, glasses.length - 1));
  const glass = glasses[at];
  if (glass && (glass.letter !== where.letter || at !== where.index)) setWhere({ letter: glass.letter, index: at });

  if (!glass) return <p className="empty-state">{t('tastings.table.noWines', 'No wines in this tasting yet.')}</p>;

  const go = (to) => {
    if (to < 0 || to >= glasses.length || to === at) return;
    // A field still being typed in belongs to the glass on screen: leaving
    // it hands its text to that glass before the next one is shown.
    const typingIn = document.activeElement;
    if (typingIn && table.current && table.current.contains(typingIn) && typingIn.matches('input, textarea')) typingIn.blur();
    entries.flush();
    setWhere({ letter: glasses[to].letter, index: to });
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
  const asked = tasting.guessFields.map((f) => f.field);

  return (
    <section className="tasting-table" ref={table} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="tasting-glass-nav">
        <button type="button" className="tasting-glass-step" onClick={() => go(at - 1)} disabled={at === 0} aria-label={t('tastings.table.previous', 'Previous wine')}>
          <Icon icon={ChevronLeft} size={22} />
        </button>
        <div className="tasting-glass-title">
          <span className="tasting-glass-letter">{t('tastings.table.wine', { letter: glass.letter, defaultValue: 'Wine {{letter}}' })}</span>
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

      {glass.wine
        ? <p className="tasting-glass-wine">{wineLine(glass.wine)}</p>
        : <p className="tasting-glass-wine tasting-glass-wine--hidden">{t('tastings.table.hidden', 'Served blind')}</p>}

      {glass.revealed ? (
        <div className="tasting-glass-locked">
          <p className="tasting-glass-locked-line"><Icon icon={Lock} size="sm" /> {t('tastings.table.revealed', 'Revealed. Scores are locked.')}</p>
          <dl className="tasting-glass-figures">
            <div>
              <dt>{t('tastings.results.group', 'Group')}</dt>
              <dd>{glass.result && glass.result.average !== null ? scoreText(glass.result.average, tasting.scale) : '–'}</dd>
            </div>
            <div>
              <dt>{t('tastings.results.you', 'You')}</dt>
              <dd>{glass.my && glass.my.score !== null ? scoreText(glass.my.score, glass.my.scale) : '–'}</dd>
            </div>
          </dl>
          {glass.my && glass.my.note && <p className="tasting-glass-mynote">{glass.my.note}</p>}
          <button type="button" className="btn btn-secondary" onClick={onShowResults}>{t('tastings.table.seeResults', 'See the results')}</button>
        </div>
      ) : canScore ? (
        <div className="tasting-glass-entry" key={glass.letter}>
          {tasting.ownScale && (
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
          <ScoreInput value={entry.score} scale={scale} onChange={(score) => entries.edit(glass.letter, { score })} />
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
              aria-describedby="tasting-note-shown"
            />
          </label>
          <p className="help-text tasting-note-shown" id="tasting-note-shown">{shownAtRevealText(t)}</p>
          {asked.length > 0 && (
            <fieldset className="tasting-guess">
              <legend>{t('tastings.guess.yours', 'Your guess')}</legend>
              <WineFacts
                fields={asked}
                value={entry.guess}
                onChange={(guess) => entries.edit(glass.letter, { guess })}
                vocabulary={vocabulary}
                // A row without its wine is somebody else's bottle, on the host's screen: no line-up to pick from.
                lineup={(tasting.flight || []).filter((row) => row.wine)}
                currency={tasting.currency}
              />
            </fieldset>
          )}
          <p className={`tasting-save-state tasting-save-state--${state}`} role="status">
            {state === 'saved' && <><Icon icon={Check} size="sm" /> {t('tastings.table.saved', 'Saved')}</>}
            {state === 'saving' && t('common.saving', 'Saving…')}
            {state === 'waiting' && <><Icon icon={CloudOff} size="sm" /> {t('tastings.table.kept', 'Kept on this phone. It is sent as soon as there is a connection.')}</>}
            {state === 'empty' && t('tastings.table.hint', 'Drag, tap − and +, or type a score.')}
          </p>
        </div>
      ) : (
        <p className="tasting-glass-locked-line">{t('tastings.table.notOpen', 'This wine cannot be scored right now.')}</p>
      )}

      <ol className="tasting-dots" aria-label={t('tastings.table.allWines', 'All wines')}>
        {glasses.map((g, i) => {
          const scored = entries.entryOf(g.letter).score !== null;
          const kind = g.revealed ? 'revealed' : scored ? 'scored' : 'open';
          // The state is in the name, not in the colour alone.
          const name = g.revealed
            ? t('tastings.table.wineRevealed', { letter: g.letter, defaultValue: 'Wine {{letter}}, revealed' })
            : scored
              ? t('tastings.table.wineScored', { letter: g.letter, defaultValue: 'Wine {{letter}}, scored' })
              : t('tastings.table.wine', { letter: g.letter, defaultValue: 'Wine {{letter}}' });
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
    </section>
  );
}

TastingTable.propTypes = {
  tasting: PropTypes.object.isRequired,
  entries: PropTypes.object.isRequired,
  vocabulary: PropTypes.object,
  onShowResults: PropTypes.func.isRequired,
};
