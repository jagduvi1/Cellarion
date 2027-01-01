import { useEffect, useRef, useState } from 'react';

// For how long after a pointer let go a change is still the browser's own.
const ECHO_MS = 500;
// How far along the line, in px, a press goes before the slider is drawn and not just touched.
const DRAWN_PX = 8;

/**
 * A range input whose value counts when the hand lets go of it.
 *
 * A browser moves a slider to a finger the moment it lands on it, before it
 * knows whether the finger will scroll the page. So what a finger does there is
 * shown at once (`held`) and told once, when it is lifted (`onSet`); where the
 * page took the touch to scroll, nobody is told of it.
 *
 * Neither a pressed mouse nor a key scrolls the page, so those are told as they
 * go. `untilLetGo` holds them too, for a value that costs something to change.
 * Such a value has to be drawn: a press alone chooses nothing, be it a finger
 * that stops a page running on by itself, or a mouse, which Firefox moves the
 * slider to as well.
 *
 * `read(number, byPointer)` makes what is held and told of the input's number;
 * null leaves the slider where it is.
 * Returns `held`, null while nobody holds the slider, and the input's `handlers`.
 */
export default function useHeldSlider({ read, onSet, untilLetGo = false }) {
  // Who has the slider: 'pointer' or 'keys'; 'page' from when the page took the touch until it is lifted; null for nobody.
  const hand = useRef(null);
  // The ref for the event that ends it, the state to draw it.
  const value = useRef(null);
  const letGoAt = useRef(-Infinity);
  // The pointer that has it: { id, x: where it landed, counts: whether its value is told when it lets go }.
  const press = useRef(null);
  const [held, setHeld] = useState(null);

  const hold = (next) => { value.current = next; setHeld(next); };
  const letGo = (e) => {
    const next = value.current;
    const from = hand.current;
    hand.current = null;
    if (next === null) return;
    if (from === 'pointer') letGoAt.current = e.timeStamp;
    hold(null);
    if (from !== 'pointer' || press.current.counts) onSet(next);
  };
  const keyUp = (e) => { if (hand.current === 'keys') letGo(e); };

  // Heard on the window: a pen may be lifted beside the slider. Capturing it
  // would bring that to the slider too, but a captured pen no longer moves it in
  // Chrome, nor a captured mouse in Safari. Renewed with every render, as the
  // handlers on the input are.
  useEffect(() => {
    const ifMine = (then) => (e) => { if (hand.current === 'pointer' && e.pointerId === press.current.id) then(e); };
    const heard = Object.entries({
      pointermove: ifMine((e) => { if (Math.abs(e.clientX - press.current.x) >= DRAWN_PX) press.current.counts = true; }),
      pointerup: ifMine(letGo),
      pointercancel: ifMine(() => { hand.current = 'page'; hold(null); }),
    });
    heard.forEach(([type, listener]) => window.addEventListener(type, listener));
    return () => heard.forEach(([type, listener]) => window.removeEventListener(type, listener));
  });

  return {
    held,
    handlers: {
      onChange: (e) => {
        if (hand.current === 'page') return;
        // Firefox places the slider once more as the mouse button comes up, and
        // a tap is followed by a mouse press of its own.
        if (!hand.current && e.timeStamp - letGoAt.current < ECHO_MS) return;
        const next = read(Number(e.target.value), hand.current === 'pointer');
        if (next === null) return;
        if (hand.current) hold(next);
        else onSet(next);
      },
      onPointerDown: (e) => {
        hand.current = untilLetGo || e.pointerType !== 'mouse' ? 'pointer' : null;
        press.current = { id: e.pointerId, x: e.clientX, counts: !untilLetGo };
        letGoAt.current = -Infinity;
      },
      // A touch the page took has no pointer up, only these.
      onTouchEnd: letGo,
      onTouchCancel: () => { hold(null); hand.current = null; },
      onKeyDown: () => {
        if (hand.current === 'pointer') return;
        hand.current = untilLetGo ? 'keys' : null;
        letGoAt.current = -Infinity;
      },
      onKeyUp: keyUp,
      onBlur: keyUp,
    },
  };
}
