import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import YearCard from './YearCard';
import { CARD_MS } from '../../utils/yearInWine';

/**
 * The run-through of a year (pages/YearInWine): one poster at a time, on by
 * itself every CARD_MS, its drawing coming in as it opens. A tap or → moves
 * on, ← goes back, Skip or Escape ends it. The money card waits while it is
 * covered: what it cost is shown only when asked for. `onDone` is called
 * once, when the last card has been shown or the run-through is skipped.
 */
export default function YearStory({ y, cards, names, money, onReveal, onDecline, onDone }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const doneRef = useRef(false);
  const stageRef = useRef(null);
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

  useEffect(() => {
    if (waiting) return undefined;
    const timer = setTimeout(next, CARD_MS);
    return () => clearTimeout(timer);
  }, [waiting, money, next]);

  useEffect(() => {
    stageRef.current?.focus();
  }, []);

  const onKeyDown = (e) => {
    if (e.key === 'ArrowRight') { e.preventDefault(); next(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); back(); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(); }
  };

  // A tap anywhere on the card moves on, except on its own buttons and links.
  const onStageClick = (e) => {
    if (e.target.closest('button, a')) return;
    next();
  };

  return (
    // The keys work from the stage and from the buttons under it alike.
    <section className="yiw-story" aria-label={t('yearInWine.story.label')} onKeyDown={onKeyDown}>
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
                className={`yiw-progress-fill${i < index ? ' is-done' : ''}${i === index ? (waiting ? ' is-waiting' : ' is-running') : ''}`}
                style={i === index ? { animationDuration: `${CARD_MS}ms` } : undefined}
                key={i === index ? `${index}-${money}` : c}
              />
            </span>
          ))}
        </div>
        <div className="yiw-card-body" aria-live="polite" key={id}>
          <YearCard id={id} y={y} names={names} animate money={money} onReveal={onReveal} onDecline={onDecline} />
        </div>
      </div>
      <div className="yiw-story-controls">
        <span className="yiw-story-count">{t('yearInWine.story.progress', { n: index + 1, total: cards.length })}</span>
        <button type="button" className="btn btn-small btn-secondary" onClick={back} disabled={index === 0}>{t('yearInWine.story.back')}</button>
        <button type="button" className="btn btn-small btn-secondary" onClick={next}>{t('yearInWine.story.next')}</button>
        <button type="button" className="btn btn-small btn-secondary" onClick={finish}>{t('yearInWine.story.skip')}</button>
      </div>
    </section>
  );
}
