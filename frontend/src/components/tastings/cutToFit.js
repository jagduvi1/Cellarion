const ELLIPSIS = '…';

/**
 * Cut the text of `el`, a box of a few lines (line-clamp), to what stands in
 * it, and end it with an ellipsis. On a page the browser draws that ellipsis
 * itself; html-to-image's copy of the box has none, and a name that was cut
 * would read as the whole name of another wine. A text that fits is left alone.
 * What fits on the page fits in the picture: there the letters are a touch smaller.
 */
export default function cutToFit(el) {
  // Letters reach a little out of their line, so only half a line more is a line too many.
  const spare = (parseFloat(window.getComputedStyle(el).lineHeight) || 0) / 2;
  const fits = () => el.scrollHeight - el.clientHeight <= spare;
  if (fits()) return;
  const letters = [...el.textContent];
  const upTo = (n) => letters.slice(0, n).join('').replace(/[\s—,.-]+$/, '') + ELLIPSIS;
  let fitting = 0;
  let tooLong = letters.length;
  while (tooLong - fitting > 1) {
    const n = Math.floor((fitting + tooLong) / 2);
    el.textContent = upTo(n);
    if (fits()) fitting = n;
    else tooLong = n;
  }
  el.textContent = upTo(fitting);
}
