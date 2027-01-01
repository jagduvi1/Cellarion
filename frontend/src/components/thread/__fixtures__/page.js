/**
 * A page with heights, for the tests of a forum thread: jsdom lays nothing out,
 * and where a thread opens and what stays still is all about where things are.
 *
 * Every reply is REPLY px high, the line above the new ones LINE, a "load more"
 * button MORE, and the composer COMPOSER, in the order they stand in the page
 * and after HEAD px of thread header, which `growHeader` adds to. A reply with
 * LONG_TEXT in it is LONG px higher until it is folded. There is no top bar.
 */
export const SCREEN = 800;
export const HEAD = 400;
export const REPLY = 200;
export const LONG = 1000;
export const LONG_TEXT = 'A very long post.';
export const LINE = 40;
export const MORE = 60;
export const COMPOSER = 300;
// Where utils/threadScroll puts a reply: this far under the top.
export const GAP = 16;

const HEIGHTS = [['[data-reply-number]', REPLY], ['[data-thread-line]', LINE], ['.thread-more', MORE], ['.discussion-detail__reply-form', COMPOSER]];
const BLOCKS = HEIGHTS.map(([selector]) => selector).join(', ');
const unfolded = (el) => el.querySelector('.reply-card__body')?.textContent.includes(LONG_TEXT) && !el.querySelector('.folded-text');
const heightOf = (el) => HEIGHTS.find(([selector]) => el.matches(selector))[1] + (unfolded(el) ? LONG : 0);

const box = (top, height) => ({ top, height, bottom: top + height, left: 0, right: 700, width: 700, x: 0, y: top, toJSON() {} });

/** Puts the layout in place and answers what a test does and asks. */
export function layOutPage() {
  let y = 0;
  let head = HEAD;
  const blocks = () => [...document.querySelectorAll(BLOCKS)];
  const height = () => head + blocks().reduce((sum, el) => sum + heightOf(el), 0);
  const move = (to) => {
    const next = Math.max(0, Math.min(to, height() - SCREEN));
    if (next === y) return;
    y = next;
    window.dispatchEvent(new Event('scroll'));
  };
  const spies = [
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      const block = this.closest(BLOCKS);
      if (!block) return box(-y, height());
      let top = head - y;
      for (const el of blocks()) { if (el === block) break; top += heightOf(el); }
      return box(top, heightOf(block));
    }),
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function inside() { return this.textContent.includes(LONG_TEXT) ? LONG : 0; }),
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockImplementation(height),
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => y),
  ];
  const before = { innerHeight: window.innerHeight, scrollBy: window.scrollBy };
  window.innerHeight = SCREEN;
  window.scrollBy = ({ top }) => move(y + top);
  return {
    /** Scrolls like a hand: the page is told of the hand first. */
    scrollTo(to) { window.dispatchEvent(new Event('wheel')); move(to); },
    growHeader(px) { head += px; },
    top: (number) => document.querySelector(`[data-reply-number="${number}"]`)?.getBoundingClientRect().top ?? null,
    height,
    get y() { return y; },
    restore() { spies.forEach((spy) => spy.mockRestore()); Object.assign(window, before); },
  };
}
