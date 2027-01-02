/**
 * Where a reader stands in a forum thread, in pixels: the one place that
 * measures the page and scrolls it. Used by hooks/useThreadReplies, which
 * changes what is on the page, and hooks/useThreadReading, which reads off
 * which reply somebody has come to.
 *
 * Replies are found by `data-reply-number` inside `list`, and a line between
 * two of them by `data-thread-line`.
 */

// The space between the top bar and the reply a jump goes to.
const GAP = 16;
// How much of a reply has to be on the screen before it counts as seen: its
// writer and about the first line.
const SEEN_PX = 60;

const rect = (el) => el.getBoundingClientRect();
const scrollBy = (top) => { if (Math.abs(top) >= 1) window.scrollBy({ top, behavior: 'instant' }); };

/** The height of the top bar, which stays over the page. It varies: the menu of an admin takes several rows. */
export function topBarHeight() {
  const bar = document.querySelector('.navbar');
  return bar && getComputedStyle(bar).position === 'sticky' ? rect(bar).height : 0;
}

const bottomEdge = () => window.innerHeight - (document.querySelector('.bottom-nav')?.offsetHeight || 0);

/** The last of the elements, which stand in reading order, that `test` is true for. -1 for none. */
function lastWhere(elements, test) {
  let [low, high] = [0, elements.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (test(rect(elements[middle]))) low = middle + 1; else high = middle;
  }
  return low - 1;
}

export default function createThreadScroll() {
  const list = { current: null };
  const composer = { current: null };
  // The reply the last jump went to, { number, top, layout }: it stays where it
  // was put while the letters and the pictures around it arrive, until the
  // reader scrolls. It also is "the reply you are at" near the end of the page,
  // where the last ones cannot reach the top.
  let pinned = null;
  // The Reply button took the reader to the composer, or is on the way there.
  let toComposer = false;

  const find = (number) => list.current?.querySelector(`[data-reply-number="${number}"]`) ?? null;
  const all = () => [...(list.current?.querySelectorAll('[data-reply-number]') ?? [])];
  const numberOf = (el) => Number(el.dataset.replyNumber);

  const inComposer = () => {
    const box = composer.current;
    if (!box) return false;
    return toComposer || (box.contains(document.activeElement) && rect(box).top < bottomEdge() && rect(box).bottom > 0);
  };

  // Where a reply stands in the page and how long the page is: a scroll changes
  // neither, whoever scrolls.
  const layoutAt = (reply) => [rect(reply).top + window.scrollY, document.documentElement.scrollHeight];
  const mark = (reply) => { pinned.top = rect(reply).top; pinned.layout = layoutAt(reply); };

  const align = () => {
    const reply = pinned && find(pinned.number);
    if (!reply) return;
    const before = reply.previousElementSibling;
    const start = before?.hasAttribute('data-thread-line') ? before : reply;
    scrollBy(rect(start).top - topBarHeight() - GAP);
    mark(reply);
  };

  return {
    list,
    composer,
    inComposer,
    /** Called with the number of a reply that was jumped to. */
    onStand: null,

    /** Puts a reply at the top of the screen, with the line above it if it has one. */
    standAt(number) {
      pinned = { number, top: 0, layout: [0, 0] };
      align();
      this.onStand?.(number);
    },

    /** Moves the keyboard to a reply. Only then can it be focused: a click in any other one leaves the focus alone. */
    focus(number) {
      const reply = find(number);
      reply?.setAttribute('tabindex', '-1');
      reply?.focus({ preventScroll: true });
    },

    /** The page changed its height: whoever has just jumped still stands at the same reply. */
    settle: align,

    /** The reader has taken over, with a finger, a wheel or a key. */
    letGo() {
      pinned = null;
      toComposer = false;
    },

    /** The page is about to scroll down to the composer. */
    leaveForComposer() {
      pinned = null;
      toComposer = true;
    },

    /**
     * Runs `change`, which puts more replies on the page at once, and keeps
     * what is being read where it is. While the beginning of the list is on the
     * screen nothing has to be kept: what comes in comes in below that.
     */
    keep(change) {
      const replies = all();
      const top = topBarHeight();
      let still = null;
      if (replies.length > 0 && rect(replies[0]).top < top) {
        const next = replies[lastWhere(replies, (r) => r.bottom <= top) + 1];
        still = next && rect(next).top < bottomEdge() ? next : null;
      }
      if (!still && inComposer()) still = composer.current;
      const before = still && rect(still).top;
      change();
      if (still?.isConnected) scrollBy(rect(still).top - before);
      const held = pinned && find(pinned.number);
      if (held) mark(held);
    },

    /**
     * What the reader sees now: { at, seen, above, below }, or null without
     * replies. `at` is the number of the reply being read and `seen` of the last
     * one on the screen (0 for none); `above` and `below` say that the end of
     * what is loaded is less than a screen away.
     */
    look() {
      const replies = all();
      if (replies.length === 0) return null;
      const top = topBarHeight();
      const bottom = bottomEdge();

      // The reply that was jumped to has moved. The page did that, if it is laid
      // out anew: back to its place. If not, the reader did, with something that
      // is no hand on the page: the scrollbar or the browser's own search.
      const held = pinned && find(pinned.number);
      if (held && layoutAt(held).some((px, i) => Math.abs(px - pinned.layout[i]) > 1)) align();
      else if (!held || Math.abs(rect(held).top - pinned.top) > 2) pinned = null;

      // The line a reply has to pass to be the one that is read. Near the top of
      // the screen, and at the very end of the page near the bottom, or the last
      // short replies would never be reached.
      const far = document.documentElement.scrollHeight - window.innerHeight;
      const through = far > 0 ? Math.min(1, window.scrollY / far) : 0;
      const line = top + 30 + Math.max(0, bottom - top - 130) * through ** 6;

      const at = pinned?.number ?? numberOf(replies[Math.max(0, lastWhere(replies, (r) => r.top <= line))]);
      const last = lastWhere(replies, (r) => r.top + Math.min(r.height, SEEN_PX) <= bottom);
      return {
        at,
        seen: last < 0 ? 0 : numberOf(replies[last]),
        above: rect(replies[0]).top > top - window.innerHeight,
        below: rect(replies.at(-1)).bottom < bottom + window.innerHeight,
      };
    },
  };
}
