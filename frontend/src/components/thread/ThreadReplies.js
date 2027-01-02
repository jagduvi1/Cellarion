import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../contexts/AuthContext';
import { getThreadTimeline } from '../../api/discussions';
import useThreadReading from '../../hooks/useThreadReading';
import { friendlyError } from '../../utils/friendlyError';
import { authorDisplayName } from '../../utils/deletedUser';
import { topBarHeight } from '../../utils/threadScroll';
import ReplyCard from '../ReplyCard';
import ThreadSlider from './ThreadSlider';
import './ThreadReplies.css';

/** A thread has the slider from this many replies. */
export const SLIDER_FROM_REPLIES = 15;
const JUMP_ERROR_MS = 10000;

/** The way on for whoever has come to the end of what is loaded before the next replies did, or where they did not come. */
function MoreReplies({ edge, label, onLoad }) {
  const { t } = useTranslation();
  return (
    <div className="thread-more">
      {edge.error && <p className="alert alert-error" role="alert">{friendlyError(edge.error, t)}</p>}
      <button type="button" className="btn btn-secondary" onClick={onLoad} disabled={edge.loading}>
        {edge.loading ? t('common.loading') : label}
      </button>
    </div>
  );
}

MoreReplies.propTypes = {
  edge: PropTypes.shape({ loading: PropTypes.bool.isRequired, error: PropTypes.object }).isRequired,
  label: PropTypes.string.isRequired,
  onLoad: PropTypes.func.isRequired,
};

/**
 * When each reply was written and by whom, for the slider: of a reply on the
 * page from the reply itself, of the others from the server's short list
 * (backend services/threadReplies getTimeline). Without an answer the slider
 * shows numbers.
 */
function useTimeline({ apiFetch, threadId, replies, wanted }) {
  const { t } = useTranslation();
  const [timeline, setTimeline] = useState(null);
  useEffect(() => {
    if (!wanted) return undefined;
    let current = true;
    getThreadTimeline(apiFetch, threadId)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (current) setTimeline(data); })
      .catch(() => { /* the slider shows numbers */ });
    return () => { current = false; };
  }, [apiFetch, threadId, wanted]);

  return useMemo(() => {
    const points = timeline?.points ?? [];
    const known = new Map(points.map((p) => [p.number, p]));
    const loaded = new Map(replies.map((r) => [r.number, r]));
    const nearest = (number) => {
      if (points.length === 0 || known.has(number) || number > points.at(-1).number) return number;
      return points.reduce((best, p) => (Math.abs(p.number - number) < Math.abs(best - number) ? p.number : best), 1);
    };
    const describe = (number) => {
      const reply = loaded.get(number);
      if (reply) return { date: reply.createdAt, name: authorDisplayName(reply.author, t, t('common.unknown')) };
      const point = known.get(number);
      if (point) return { date: point.at, name: authorDisplayName(timeline.writers[point.by], t, t('common.unknown')) };
      // One that was left out of the list of a very long thread: about then, by nobody we know.
      return { date: known.get(nearest(number))?.at };
    };
    return { describe, nearest };
  }, [timeline, replies, t]);
}

/**
 * The replies of a thread (`thread` from hooks/useThreadReplies), with the line
 * where the new ones begin and, in a long thread, the slider: beside them on a
 * wide screen, behind a small button at the bottom on a narrow one.
 */
function ThreadReplies({ thread, threadId, onReply, onEdit, onDelete, onReport }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  const { replies, total, place, edges, target, going, jumpError, forgetJumpError, loadMore, goTo } = thread;
  const at = useThreadReading({ thread, threadId, apiFetch, keeps: !!user && !user.isDemo });

  const hasSlider = total >= SLIDER_FROM_REPLIES;
  const { describe, nearest } = useTimeline({ apiFetch, threadId, replies, wanted: hasSlider });
  const [cameFrom, setCameFrom] = useState(null); // the reply whose quote was tapped
  const [sliderOpen, setSliderOpen] = useState(false);
  const opener = useRef(null);

  // The slider stands below the top bar, whose height is only known here.
  const [below, setBelow] = useState(topBarHeight);
  useEffect(() => {
    const measure = () => setBelow(topBarHeight());
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  useEffect(() => {
    if (!jumpError) return undefined;
    const timer = setTimeout(forgetJumpError, JUMP_ERROR_MS);
    return () => clearTimeout(timer);
  }, [jumpError, forgetJumpError]);

  const openQuote = useCallback(async (reply) => {
    if (await goTo({ number: reply.quote.number }, { whole: true, focus: true })) setCameFrom(reply.number);
  }, [goTo]);
  const goBack = async () => { if (await goTo({ number: cameFrom }, { focus: true })) setCameFrom(null); };

  const closeSlider = () => {
    if (!sliderOpen) return;
    setSliderOpen(false);
    opener.current?.focus({ preventScroll: true });
  };

  const isNew = useCallback((reply) => !!place && place.newCount > 0 && reply.number > place.read
    && !reply.isDeleted && reply.author?._id !== user?.id, [place, user?.id]);

  // Following somebody through the thread draws the slider again and again, not the replies.
  const list = useMemo(() => replies.flatMap((reply) => {
    const isTarget = target?.id === reply._id;
    const card = (
      <ReplyCard
        key={reply._id}
        reply={reply}
        discussionId={threadId}
        isNew={isNew(reply)}
        lit={isTarget ? target.key : undefined}
        whole={isTarget && target.whole}
        onOpenQuote={openQuote}
        onReply={onReply}
        onEdit={onEdit}
        onDelete={onDelete}
        onReport={onReport}
      />
    );
    if (!place?.newCount || reply.number !== place.firstNew) return [card];
    return [
      <p key="new" className="thread-new-line" data-thread-line>{t('discussions.thread.newReplies', { count: place.newCount })}</p>,
      card,
    ];
  }), [replies, target, threadId, isNew, openQuote, onReply, onEdit, onDelete, onReport, place, t]);

  if (replies.length === 0) return <p className="discussion-detail__no-replies">{t('discussions.noReplies')}</p>;

  return (
    <div className="thread" style={{ '--thread-top': `${below}px` }}>
      {thread.hasAbove && <MoreReplies edge={edges.above} label={t('discussions.thread.loadEarlier')} onLoad={() => loadMore('above')} />}
      <div ref={thread.scroll.list}>{list}</div>
      {thread.hasBelow && <MoreReplies edge={edges.below} label={t('discussions.loadMoreReplies')} onLoad={() => loadMore('below')} />}

      {hasSlider && (
        <div className={`thread-side${sliderOpen ? ' thread-side--open' : ''}`}>
          <button type="button" className="thread-side__veil" onClick={closeSlider} tabIndex={-1} aria-label={t('common.close')} />
          <ThreadSlider
            id="thread-slider"
            total={total}
            at={going ?? at}
            read={place?.newCount ? place.read : null}
            describe={describe}
            nearest={nearest}
            onGo={(number, how) => { goTo({ number }); if (!how?.byKey) closeSlider(); }}
            onClose={closeSlider}
            autoFocus={sliderOpen}
          />
        </div>
      )}

      <div className="thread-dock">
        {jumpError && (
          <div className="thread-dock__error alert alert-error" role="alert">
            {friendlyError(jumpError.error, t)}
            <button type="button" className="btn btn-secondary btn-small" onClick={jumpError.retry}>{t('common.retry')}</button>
          </div>
        )}
        {hasSlider && (
          <button
            ref={opener}
            type="button"
            className="thread-dock__button thread-dock__place"
            aria-expanded={sliderOpen}
            aria-controls="thread-slider"
            title={t('discussions.thread.place')}
            onClick={() => (sliderOpen ? closeSlider() : setSliderOpen(true))}
          >
            {t('discussions.thread.numberOf', { number: going ?? at, total })}
          </button>
        )}
        {cameFrom !== null && (
          <button type="button" className="thread-dock__button thread-dock__back" onClick={goBack}>
            {t('discussions.thread.backTo', { number: cameFrom })}
          </button>
        )}
      </div>
    </div>
  );
}

ThreadReplies.propTypes = {
  thread: PropTypes.object.isRequired,
  threadId: PropTypes.string.isRequired,
  onReply: PropTypes.func,
  onEdit: PropTypes.func,
  onDelete: PropTypes.func,
  onReport: PropTypes.func,
};

export default memo(ThreadReplies);
