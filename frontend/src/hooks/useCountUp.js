import { useEffect, useState } from 'react';

const reducedMotion = () => typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-reduced-motion: reduce)').matches === true;

/**
 * A whole number that counts up to `target` when `run` is on (the cards of
 * the year-in-wine run-through). With `run` off, with less motion asked for,
 * or in a browser without animation frames, it is `target` from the start.
 */
export default function useCountUp(target, run, ms = 700) {
  const animated = run && target > 0 && typeof window.requestAnimationFrame === 'function' && !reducedMotion();
  const [value, setValue] = useState(animated ? 0 : target);

  useEffect(() => {
    if (!animated) { setValue(target); return undefined; }
    let frame;
    let start = null;
    const tick = (now) => {
      // The first frame's own clock is the start: the same clock every later frame reports.
      if (start == null) start = now;
      const t = Math.min(1, (now - start) / ms);
      setValue(Math.round(target * (1 - (1 - t) ** 3)));
      if (t < 1) frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [target, animated, ms]);

  return value;
}
