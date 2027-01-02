import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { topBarHeight } from '../../utils/threadScroll';
import './FoldedText.css';

// A folded text shows its first lines, and only a text of more than twice that
// is folded: hiding three lines behind a button helps nobody.
const SHOWN_LINES = 6;
const FOLDED_FROM_LINES = 15;

/**
 * A post that is folded to its first lines when it is very long. What counts is
 * the height it really has on this screen, so the same post can be folded on a
 * phone and whole on a computer. `whole` shows all of it, for a post somebody
 * asked for.
 *
 * The hidden part stays in the page, for search engines and for the browser's
 * own search. That search, and the Tab key on a link, scroll the hidden part
 * into the box: the text then unfolds.
 */
export default function FoldedText({ html, whole = false, className = '' }) {
  const { t } = useTranslation();
  const box = useRef(null);
  // The same object for the same text: React writes the HTML again for a new
  // one, and what the reader has selected or searched for is gone.
  const content = useMemo(() => ({ __html: html }), [html]);
  const [foldedTo, setFoldedTo] = useState(null); // px, or null where the text is short
  const [open, setOpen] = useState(whole);
  const [asked, setAsked] = useState(whole);
  if (whole !== asked) { setAsked(whole); if (whole) setOpen(true); }

  useLayoutEffect(() => {
    const el = box.current;
    const measure = () => {
      const line = parseFloat(getComputedStyle(el).lineHeight) || 26;
      setFoldedTo(el.scrollHeight >= line * FOLDED_FROM_LINES ? Math.round(line * SHOWN_LINES) : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [html]);

  const shut = foldedTo !== null && !open;

  const unfoldWhereFound = () => {
    const el = box.current;
    const inside = el.scrollTop;
    if (!shut || inside === 0) return;
    flushSync(() => setOpen(true));
    el.scrollTop = 0;
    window.scrollBy({ top: inside, behavior: 'instant' });
  };

  const toggle = () => {
    flushSync(() => setOpen(!open));
    if (!open) return;
    // The end of a long post is far below its beginning: fold it under the
    // reader and they stand somewhere further down the thread.
    const above = box.current.getBoundingClientRect().top - topBarHeight() - 64;
    if (above < 0) window.scrollBy({ top: above, behavior: 'instant' });
  };

  return (
    <>
      <div
        ref={box}
        className={`${className}${shut ? ' folded-text' : ''}`}
        style={shut ? { maxHeight: foldedTo } : undefined}
        onScroll={unfoldWhereFound}
        dangerouslySetInnerHTML={content}
      />
      {foldedTo !== null && (
        <button type="button" className="folded-text__toggle" aria-expanded={open} onClick={toggle}>
          {open ? t('discussions.thread.showLess') : t('discussions.thread.showAll')}
        </button>
      )}
    </>
  );
}

FoldedText.propTypes = {
  html: PropTypes.string.isRequired,
  whole: PropTypes.bool,
  className: PropTypes.string,
};
