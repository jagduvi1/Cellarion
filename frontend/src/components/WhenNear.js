import { useEffect, useRef, useState } from 'react';

/**
 * Its children, from the moment the reader comes near them: for something heavy far down a
 * page, so that nobody loads it who never scrolls there. `height` keeps the room until then.
 * A browser that cannot tell shows them at once.
 */
export default function WhenNear({ height, children }) {
  const ref = useRef(null);
  const [isNear, setIsNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (isNear) return undefined;
    const watcher = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setIsNear(true); }, { rootMargin: '400px' });
    watcher.observe(ref.current);
    return () => watcher.disconnect();
  }, [isNear]);
  return isNear ? children : <div ref={ref} style={{ minHeight: height }} />;
}
