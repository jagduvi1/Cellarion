import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Pause, Play } from 'lucide-react';
import Icon from '../Icon';
import YearCard from './YearCard';
import { CARD_MS } from '../../utils/yearInWine';

/**
 * The run-through of a year (pages/YearInWine): one poster at a time, on by
 * itself every CARD_MS, its drawing coming in as it opens. A tap or → moves
 * on, ← goes back, Pause or the space bar holds a card (it then shows what was
 * left of its time), Skip or Escape ends it. The money card waits while it is
 * covered: what it cost is shown only when asked for. `onDone` is called
 * once, when the last card has been shown or the run-through is skipped.
 */
export default function YearStory({ y, cards, names, money, onReveal, onDecline, onDone }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const doneRef = useRef(false);
  const stageRef = useRef(null);
  const storyRef = useRef(null);
  // What is left of the card's time: a pause takes the time shown so far off it.
  const leftRef = useRef(CARD_MS);
  const id = cards[index];
  const waiting = id === 'money' && money === 'covered';

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  }, [onDone]);

  const next = useCallback(() => {
    if (index >= cards.length - 1) finish();
    else setIndex(index + 1);
  }, [index, cards.length, finish]);

  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  // A new card, or the cost just answered, starts a whole turn. Before the
  // timer's effect, which reads it.
  useEffect(() => {
    leftRef.current = CARD_MS;
  }, [index, money]);

  useEffect(() => {
    if (waiting || paused) return undefined;
    const started = Date.now();
    const timer = setTimeout(next, leftRef.current);
    return () => {
      clearTimeout(timer);
      leftRef.current = Math.max(0, leftRef.current - (Date.now() - started));
    };
  }, [waiting, paused, money, next]);

  // The keys work at once, and the buttons under the card are on the screen:
  // a page that is a little too tall for a phone scrolls just that much.
  useEffect(() => {
    stageRef.current?.focus();
    storyRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);

  const onKeyDown = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(); }
    // On a button the space bar presses that button.
    else if (e.key === ' ' && !e.target.closest('button, a')) { e.preventDefault(); setPaused((p) => !p); }
  };

  // A tap anywhere on the card moves on, except on its own buttons and links.
  const onStageClick = (e) => {
    if (e.target.closest('button, a')) return;
    next();
  };

  // The cost card's buttons leave the card once it is answered, and the focus
  // would be lost with them: it goes back to the stage, so the keys keep working.
  const answered = (act) => () => {
    act();
    stageRef.current?.focus({ preventScroll: true });
  };

  const fillState = (i) => {
    if (i < index) return ' is-done';
    if (i > index) return '';
    if (waiting) return ' is-waiting';
    return paused ? ' is-running is-paused' : ' is-running';
  };

  return (
    // The keys work from the stage and from the buttons under it alike.
    <section ref={storyRef} className="yiw-story" aria-label={t('yearInWine.story.label')} onKeyDown={onKeyDown}>
      <div
        ref={stageRef}
        className={`yiw-poster yiw-stage yiw-card-${id}`}
        tabIndex={0}
        onClick={onStageClick}
      >
        <div className="yiw-progress" aria-hidden="true">
          {cards.map((c, i) => (
            <span key={c} className="yiw-progress-segment">
              <span
                className={`yiw-progress-fill${fillState(i)}`}
                style={i === index ? { animationDuration: `${CARD_MS}ms` } : undefined}
                key={i === index ? `${index}-${money}` : c}
              />
            </span>
          ))}
        </div>
        {/* The region stays while its card changes: a screen reader reads each
            card as it arrives. A region that arrived with its card would say nothing. */}
        <div aria-live="polite">
          <div className="yiw-card-body" key={id}>
            <YearCard id={id} y={y} names={names} animate money={money} onReveal={answered(onReveal)} onDecline={answered(onDecline)} />
          </div>
        </div>
      </div>
      <div className="yiw-story-controls">
        <span className="yiw-story-count">{t('yearInWine.story.progress', { n: index + 1, total: cards.length })}</span>
        <button type="button" className="btn btn-small btn-secondary" onClick={back} disabled={index === 0}>{t('yearInWine.story.back')}</button>
        <button
          type="button"
          className="btn btn-small btn-secondary yiw-story-pause"
          onClick={() => setPaused((p) => !p)}
          aria-label={paused ? t('yearInWine.story.play') : t('yearInWine.story.pause')}
          title={paused ? t('yearInWine.story.play') : t('yearInWine.story.pause')}
        >
          {/* A sign, not a word: narrow enough to keep the four buttons on one row on a phone, in any language. */}
          <Icon icon={paused ? Play : Pause} size="sm" />
        </button>
        <button type="button" className="btn btn-small btn-secondary" onClick={next}>{t('yearInWine.story.next')}</button>
        <button type="button" className="btn btn-small btn-secondary" onClick={finish}>{t('yearInWine.story.skip')}</button>
      </div>
    </section>
  );
}
