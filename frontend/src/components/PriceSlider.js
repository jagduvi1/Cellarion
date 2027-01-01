import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import useHeldSlider from '../hooks/useHeldSlider';
import { priceText } from '../utils/filterLabels';
import './PriceSlider.css';

// How wide the area of a handle is that a finger can take, in px.
const HANDLE = 40;

// Where the two bounds stand among the amounts of their handles: one between
// two stops stands on the outer one, and no bound at its own end.
function placesOf(amounts, min, max) {
  const last = amounts.max.length - 1;
  const above = max === '' ? -1 : amounts.max.findIndex((amount) => amount >= Number(max));
  const highest = above === -1 ? last : above;
  const lowest = min === '' ? 0 : Math.max(0, amounts.min.filter((amount) => amount <= Number(min)).length - 1);
  return { min: Math.min(lowest, highest), max: highest };
}

/**
 * The price range as a slider with two handles over the cellar's own `prices`:
 * { stops, lowest, highest } (backend services/bottlePrice priceStops). `min`
 * and `max` are the bounds as text, '' for none. `onSet(side, text)` is told
 * once, when a handle is let go: 'min' or 'max' with its amount, '' at its own
 * end.
 */
export default function PriceSlider({ prices, min, max, currency, onSet }) {
  const { t } = useTranslation();
  const box = useRef(null);
  const last = prices.stops.length - 1;
  // The end stops are rounded outwards. A handle drawn all the way over to the
  // other one's end stands for the exact price there: the stop would leave out
  // that bottle too, and find none.
  const amounts = { min: [...prices.stops.slice(0, -1), prices.highest], max: [prices.lowest, ...prices.stops.slice(1)] };
  const at = placesOf(amounts, min, max);

  // Handles that lie over each other: which one the hand took is chance, so the
  // way it is drawn decides which one moves.
  const overlap = () => at.min === at.max
    || ((at.max - at.min) / last) * ((box.current?.clientWidth || Infinity) - HANDLE) < HANDLE;
  const read = (taken) => (place, byPointer) => {
    // One handle at a time: drawn together by two fingers they could pass each other.
    if ((taken === 'min' ? highest : lowest).held) return null;
    let side = taken;
    if (byPointer && overlap()) side = place < at.min ? 'min' : place > at.max ? 'max' : taken;
    // A handle stops at the other one.
    return { side, place: side === 'min' ? Math.min(place, at.max) : Math.max(place, at.min) };
  };
  const settle = ({ side, place }) => {
    if (place === (side === 'min' ? 0 : last)) onSet(side, '');
    // Back where it stood: an exact amount between two stops stays.
    else if (place !== at[side]) onSet(side, String(amounts[side][place]));
  };
  const lowest = useHeldSlider({ read: read('min'), onSet: settle, untilLetGo: true });
  const highest = useHeldSlider({ read: read('max'), onSet: settle, untilLetGo: true });

  const moving = lowest.held || highest.held;
  const places = moving ? { ...at, [moving.side]: moving.place } : at;
  const textOf = (side, bound) => priceText(moving?.side === side || bound === '' ? amounts[side][places[side]] : Number(bound), currency);
  const texts = { min: textOf('min', min), max: textOf('max', max) };
  const handle = (side, slider, name, onTop) => (
    <input
      type="range"
      className={`price-slider-handle${onTop ? ' price-slider-handle--top' : ''}`}
      min={0}
      max={last}
      step={1}
      value={places[side]}
      {...slider.handlers}
      aria-label={name}
      aria-valuetext={texts[side]}
    />
  );

  return (
    <div className="price-slider">
      {/* The handles say these themselves. */}
      <div className="price-slider-amounts" aria-hidden="true">
        <span>{texts.min}</span>
        <span>{texts.max}</span>
      </div>
      <div
        ref={box}
        className="price-slider-line"
        style={{ '--price-handle': `${HANDLE}px`, '--price-from': places.min / last, '--price-to': places.max / last }}
      >
        {/* The handle with room left to move lies on top where they meet. */}
        {handle('min', lowest, t('cellarDetail.priceLowest', 'Lowest price'), at.min > last / 2)}
        {handle('max', highest, t('cellarDetail.priceHighest', 'Highest price'))}
      </div>
    </div>
  );
}
