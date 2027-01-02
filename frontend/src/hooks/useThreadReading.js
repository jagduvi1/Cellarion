import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { saveThreadPlace } from '../api/discussions';

// The place is sent once the reading has paused for this long, and not more
// often than this: every one of them is a write, and a member has a limited
// number of those. What is not sent yet goes when the page is left.
export const PAUSE_MS = 3000;
export const AT_MOST_EVERY_MS = 60000;

/**
 * Follows somebody through a thread (`thread` from useThreadReplies): answers
 * the number of the reply they have come to, loads more before they get to
 * either end of what is on the page, and, where `keeps` is true, tells the
 * server the furthest reply that was on their screen (PUT
 * /api/discussions/:idOrSlug/place), so that the thread opens there next time.
 */
export default function useThreadReading({ thread, threadId, apiFetch, keeps }) {
  const [at, setAt] = useState(1);
  const { scroll, loadMore, edges, replies } = thread;
  // Before the landing, which is a layout effect of the page around this one.
  useLayoutEffect(() => {
    scroll.onStand = setAt;
    return () => { scroll.onStand = null; };
  }, [scroll]);

  const edgesNow = useRef(edges);
  edgesNow.current = edges;
  const repliesNow = useRef(replies);
  repliesNow.current = replies;

  // The furthest reply seen and the last one the server was told of.
  const furthest = useRef({ number: thread.place?.read ?? 0, id: null });
  const told = useRef(furthest.current.number);
  const sentAt = useRef(0);
  const timer = useRef(null);
  const keepsNow = useRef(keeps);
  useLayoutEffect(() => { keepsNow.current = keeps; }, [keeps]);

  const send = useCallback(() => {
    clearTimeout(timer.current);
    const { number, id } = furthest.current;
    if (!keepsNow.current || number <= told.current) return;
    const before = told.current;
    told.current = number;
    sentAt.current = Date.now();
    // Best effort: a place that does not arrive is sent again with the next one.
    saveThreadPlace(apiFetch, threadId, id)
      .then((res) => { if (!res.ok) told.current = Math.min(told.current, before); })
      .catch(() => { told.current = Math.min(told.current, before); });
  }, [apiFetch, threadId]);

  const note = useCallback((number) => {
    // Nobody has seen a thread that was opened in a tab behind this one.
    if (!keepsNow.current || document.visibilityState === 'hidden') return;
    if (number > furthest.current.number) {
      furthest.current = { number, id: repliesNow.current.find((r) => r.number === number)?._id };
    }
    if (furthest.current.number <= told.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(send, Math.max(PAUSE_MS, sentAt.current + AT_MOST_EVERY_MS - Date.now()));
  }, [send]);

  const look = useCallback(() => {
    const now = scroll.look();
    if (!now) return;
    setAt(now.at);
    note(now.seen);
    // A side that failed waits for the button: asking again on every scroll
    // would not help anybody.
    if (now.above && !edgesNow.current.above.error) loadMore('above');
    if (now.below && !edgesNow.current.below.error && !scroll.inComposer()) loadMore('below');
  }, [scroll, loadMore, note]);

  useEffect(() => {
    let frame = null;
    const soon = () => { frame ??= requestAnimationFrame(() => { frame = null; look(); }); };
    const options = { passive: true, capture: true };
    const hands = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    // A box in the page that scrolls by itself is a folded post in which the
    // browser's own search has found something (components/thread/FoldedText).
    const found = (e) => { if (e.target instanceof Element) scroll.letGo(); };
    window.addEventListener('scroll', soon, { passive: true });
    window.addEventListener('scroll', found, options);
    window.addEventListener('resize', soon);
    hands.forEach((type) => window.addEventListener(type, scroll.letGo, options));
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', soon);
      window.removeEventListener('scroll', found, options);
      window.removeEventListener('resize', soon);
      hands.forEach((type) => window.removeEventListener(type, scroll.letGo, options));
    };
  }, [look, scroll]);

  // Also without a scroll: after the landing, and when more replies have come.
  useEffect(() => { look(); }, [look, replies]);

  // Letters, pictures and the composer arrive late and change the height of the page.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(() => scroll.settle());
    watch.observe(document.body);
    return () => watch.disconnect();
  }, [scroll]);

  useEffect(() => {
    const hideOrShow = () => { if (document.visibilityState === 'hidden') send(); else look(); };
    document.addEventListener('visibilitychange', hideOrShow);
    window.addEventListener('pagehide', send);
    return () => {
      document.removeEventListener('visibilitychange', hideOrShow);
      window.removeEventListener('pagehide', send);
      send();
    };
  }, [send, look]);

  return at;
}
