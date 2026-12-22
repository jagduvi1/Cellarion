import { useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Check, CloudOff, Lock } from 'lucide-react';
import Icon from '../Icon';
import ScoreInput, { scoreText } from './ScoreInput';
import WineFacts from './WineFacts';
import { scaleLabel } from '../../utils/ratingUtils';
import { LIMITS, SCALES, wineLine } from '../../config/tastings';

const SWIPE_PX = 60;

/**
 * At the table: one glass at a time, by its letter. The taster scores it,
 * writes a line if they want, and swipes on. What they enter is kept on the
 * phone first (hooks/useTastingEntries), so the page never waits for the
 * network. A revealed glass shows its wine and is locked.
 */
export default function TastingTable({ tasting, entries, vocabulary, onShowResults }) {
  const { t } = useTranslation();
  const glasses = tasting.glasses || [];
  // Open on the first glass still to do, not on glass A every time.
  const firstOpen = useMemo(() => {
    const at = glasses.findIndex((g) => !g.revealed && !(g.my && g.my.score !== null));
    return at === -1 ? 0 : at;
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- where to open is decided once
  const [index, setIndex] = useState(firstOpen);
  const touch = useRef(null);
  const at = Math.min(index, Math.max(0, glasses.length - 1));
  const glass = glasses[at];

  // A glass taken out of the flight (the host removed a late wine) can leave the index past the end.
  useEffect(() => { if (index !== at) setIndex(at); }, [index, at]);

  if (!glass) return <p className="empty-state">{t('tastings.table.noWines', 'No wines in this tasting yet.')}</p>;

  const go = (to) => {
    if (to < 0 || to >= glasses.length || to === at) return;
    entries.flush();
    setIndex(to);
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
    <section className="tasting-table" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd} aria-live="polite">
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
        <div className="tasting-glass-entry">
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
            />
          </label>
          {asked.length > 0 && (
            <fieldset className="tasting-guess">
              <legend>{t('tastings.guess.yours', 'Your guess')}</legend>
              <WineFacts
                fields={asked}
                value={entry.guess}
                onChange={(guess) => entries.edit(glass.letter, { guess })}
                vocabulary={vocabulary}
                lineup={tasting.flight || []}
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
          return (
            <li key={g.letter}>
              <button
                type="button"
                className={`tasting-dot tasting-dot--${kind}${i === at ? ' tasting-dot--current' : ''}`}
                onClick={() => go(i)}
                aria-current={i === at ? 'true' : undefined}
                aria-label={t('tastings.table.wine', { letter: g.letter, defaultValue: 'Wine {{letter}}' })}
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
