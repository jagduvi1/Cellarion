import { useEffect, useRef } from 'react';

/**
 * Runs `last`, as it was drawn last, when the component goes off the screen. A
 * field that is taken away with somebody still in it hears of no blur: the page
 * is put away, or the tasting turns to its next stage on another device. What is
 * saved when the field is left is saved then.
 */
export default function useWhenGone(last) {
  const newest = useRef(last);
  newest.current = last;
  useEffect(() => () => { newest.current(); }, []);
}
