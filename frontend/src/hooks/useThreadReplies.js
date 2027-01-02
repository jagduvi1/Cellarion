import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { getDiscussionReplies } from '../api/discussions';
import { httpError } from '../utils/friendlyError';
import createThreadScroll from '../utils/threadScroll';

/** How many replies come at a time. */
export const REPLIES_PER_LOAD = 30;

const IDLE = { loading: false, error: null };
const EDGES = { above: IDLE, below: IDLE };
const NOTHING = { key: 0, replies: [], total: 0 };

/** The reply an address ends in ("#reply-<id>"), or null. Notices about a reply lead to one. */
export const replyInHash = (hash) => /^#reply-([0-9a-f]{24})$/i.exec(hash)?.[1].toLowerCase() ?? null;

/**
 * The replies of a forum thread that are on the page: always one unbroken range
 * of them, which grows at either end and is replaced by a jump to a reply
 * outside it. A reply's `number` is its place in the thread and comes from the
 * server (backend services/threadReplies).
 *
 * `readerId` is the member who reads, or undefined: the server opens the thread
 * where that member stopped, and says so in `place` ({ read, newCount, firstNew }).
 */
export default function useThreadReplies({ apiFetch, threadId, readerId }) {
  const [range, setRange] = useState(NOTHING);
  const [state, setState] = useState('loading'); // 'loading' | 'open' | the error that kept it from opening
  const [edges, setEdges] = useState(EDGES);
  const [place, setPlace] = useState(null);
  const [target, setTarget] = useState(null);    // the reply of the latest jump: { id, key, whole }
  const [going, setGoing] = useState(null);      // the number of a jump that is being fetched
  const [jumpError, setJumpError] = useState(null);
  const [scroll] = useState(createThreadScroll);
  const [, setLandings] = useState(0);           // only to run the landing effect once more

  const newest = useRef(NOTHING);   // the range as it is now, for an answer that arrives later
  const turn = useRef(0);           // the latest opening or jump: an older answer is dropped
  const landing = useRef(null);     // the number to stand at once the list is on the page
  const busy = useRef(new Set());   // `${range key} ${side}` that is being loaded
  const threadNow = useRef(threadId);
  threadNow.current = threadId;

  const show = useCallback((next) => { newest.current = next; setRange(next); }, []);
  const setEdge = useCallback((side, edge) => setEdges((now) => ({ ...now, [side]: edge })), []);

  const ask = useCallback(async (params) => {
    const res = await getDiscussionReplies(apiFetch, threadId, new URLSearchParams({ limit: REPLIES_PER_LOAD, ...params }).toString());
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) throw httpError(res, data);
    return data;
  }, [apiFetch, threadId]);

  const open = useCallback(async (linkedId = null) => {
    const mine = ++turn.current;
    landing.current = null;
    scroll.letGo();
    show({ ...NOTHING, key: mine });
    setState('loading'); setEdges(EDGES); setPlace(null); setTarget(null); setGoing(null); setJumpError(null);
    try {
      let linked = linkedId;
      let data;
      try {
        data = await ask(linked ? { resume: 1, reply: linked } : { resume: 1 });
      } catch (err) {
        // A link to a reply that is not in this thread: the thread opens as it would without.
        if (!linked || err.status !== 404) throw err;
        linked = null;
        data = await ask({ resume: 1 });
      }
      if (mine !== turn.current) return;
      landing.current = linked ? data.replies.find((r) => r._id === linked)?.number : data.place?.firstNew;
      if (linked) setTarget({ id: linked, key: mine, whole: true });
      show({ key: mine, replies: data.replies, total: data.total });
      setPlace(data.place ?? null);
      setState('open');
    } catch (err) {
      if (mine === turn.current) setState(err);
    }
  }, [ask, scroll, show]);

  // Before anything is painted, so that nobody sees the top first. The very long
  // posts measure themselves in the same moment and are folded in the render
  // after this one (components/thread/FoldedText), which takes what stands below
  // them up: so this runs again after that render, and puts the reply back.
  useLayoutEffect(() => {
    if (!landing.current || !scroll.list.current) { scroll.settle(); return; }
    scroll.standAt(landing.current);
    landing.current = null;
    setLandings((n) => n + 1);
  });

  /** Loads the replies before ('above') or after ('below') the ones on the page. */
  const loadMore = useCallback(async (side) => {
    const { key, replies, total } = newest.current;
    const first = replies[0]?.number ?? 1;
    const last = replies.at(-1)?.number ?? 0;
    const job = `${key} ${side}`;
    if (busy.current.has(job) || (side === 'above' ? first <= 1 : last >= total)) return;
    busy.current.add(job);
    setEdge(side, { loading: true, error: null });
    const before = Math.min(REPLIES_PER_LOAD, first - 1);
    try {
      const data = await ask(side === 'above' ? { offset: first - 1 - before, limit: before } : { offset: last });
      if (newest.current.key !== key) return;
      // Somebody has gone to the composer meanwhile: nothing pushes it away
      // under their fingers. The rest is loaded when they read on.
      if (side === 'below' && scroll.inComposer()) { setEdge(side, IDLE); return; }
      scroll.keep(() => flushSync(() => {
        const now = newest.current;
        const known = new Set(now.replies.map((r) => r.number));
        const more = data.replies.filter((r) => !known.has(r.number));
        show({ ...now, replies: side === 'above' ? [...more, ...now.replies] : [...now.replies, ...more], total: data.total });
        setEdge(side, IDLE);
      }));
    } catch (error) {
      if (newest.current.key === key) setEdge(side, { loading: false, error });
    } finally {
      busy.current.delete(job);
    }
  }, [ask, scroll, setEdge, show]);

  /**
   * Goes to a reply, by { number } or { id }, and lights it up. `whole` unfolds
   * it, `focus` moves the keyboard there. Answers whether it got there.
   */
  const goTo = useCallback(async ({ number, id }, { whole = false, focus = false } = {}) => {
    const mine = ++turn.current;
    const wanted = (r) => (id ? r._id === id : r.number === number);
    setJumpError(null);
    let reply = newest.current.replies.find(wanted);
    let arrived = null;
    if (!reply) {
      setGoing(number ?? null);
      try {
        arrived = await ask(id ? { reply: id } : { number });
      } catch (error) {
        if (mine === turn.current) { setGoing(null); setJumpError({ error, retry: () => goTo({ number, id }, { whole, focus }) }); }
        return false;
      }
      if (mine !== turn.current) return false;
      reply = arrived.replies.find(wanted) ?? arrived.replies.at(-1);
    }
    if (!reply) { setGoing(null); return false; }
    flushSync(() => {
      setGoing(null);
      setTarget({ id: reply._id, key: mine, whole });
      if (!arrived) return;
      landing.current = reply.number;
      show({ key: mine, replies: arrived.replies, total: arrived.total });
      setEdges(EDGES);
    });
    if (!arrived) flushSync(() => scroll.standAt(reply.number));
    if (focus) scroll.focus(reply.number);
    return true;
  }, [ask, scroll, show]);

  /** A reply of the reader's own that was just stored: under the others, or at the end of the thread if that is not here. */
  const addOwn = useCallback((reply) => {
    // Somebody can open another thread while their reply is being stored.
    if (threadNow.current !== threadId) return Promise.resolve(false);
    const now = newest.current;
    if (reply.number !== (now.replies.at(-1)?.number ?? 0) + 1) return goTo({ id: reply._id }, { focus: true });
    show({ ...now, replies: [...now.replies, reply], total: Math.max(now.total, reply.number) });
    return Promise.resolve(true);
  }, [threadId, goTo, show]);

  const change = useCallback((id, fn) => {
    show({ ...newest.current, replies: newest.current.replies.map((r) => (r._id === id ? fn(r) : r)) });
  }, [show]);

  /** Shows a reply as removed, with `body` in place of its text. The quotes of it no longer lead anywhere. */
  const markRemoved = useCallback((id, body) => {
    show({
      ...newest.current,
      replies: newest.current.replies.map((r) => {
        if (r._id === id) return { ...r, body, isDeleted: true };
        return r.quote?.replyId === id ? { ...r, quote: { ...r.quote, number: undefined } } : r;
      }),
    });
  }, [show]);

  // The address decides where the thread opens, and a link to another reply of
  // the thread that is open (a notice in the bell) goes there.
  const { hash, key: visit } = useLocation();
  const address = useRef();
  address.current = { linkedId: replyInHash(hash), visit };
  const followed = useRef(null);
  useEffect(() => {
    followed.current = address.current.visit;
    open(address.current.linkedId);
  }, [open, readerId]);
  const follow = useCallback((linkedId) => {
    if (!linkedId) return;
    if (newest.current.replies.length === 0) open(linkedId);
    else goTo({ id: linkedId }, { whole: true, focus: true });
  }, [open, goTo]);
  useEffect(() => {
    if (followed.current === visit) return;
    followed.current = visit;
    follow(address.current.linkedId);
  }, [visit, follow]);
  // A tapped push notice changes only the hash of a thread that is open already,
  // and the router is not told of that.
  useEffect(() => {
    const changed = () => follow(replyInHash(window.location.hash));
    window.addEventListener('hashchange', changed);
    return () => window.removeEventListener('hashchange', changed);
  }, [follow]);

  const { replies, total } = range;
  return useMemo(() => ({
    replies, total, state, edges, place, target, going, jumpError, scroll,
    hasAbove: replies.length > 0 && replies[0].number > 1,
    hasBelow: replies.length > 0 && replies.at(-1).number < total,
    reopen: () => open(address.current.linkedId),
    forgetJumpError: () => setJumpError(null),
    loadMore, goTo, addOwn, change, markRemoved,
  }), [replies, total, state, edges, place, target, going, jumpError, scroll, open, loadMore, goTo, addOwn, change, markRemoved]);
}
