/**
 * The arithmetic of the map by region (components/charts/RegionMap): which views a member's
 * places make, how a view is fitted into its frame, and which dots become one because they
 * would cover each other. No React and no drawing.
 *
 * A place is what GET /api/stats/overview answers in `regionMap.places`:
 * { id, name, country, code, lat, lng, count }.
 */

const EUROPE = 'AD AL AT BA BE BG BY CH CZ DE DK EE ES FI FR GB GI GR HR HU IE IS IT LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SK SM UA XK';
const AREAS = {
  europe: EUROPE,
  northAmerica: 'US CA MX CR CU DO GT HN JM NI PA PR SV TT',
  southAmerica: 'AR BO BR CL CO EC PE PY UY VE',
  africa: 'AO BW CV DZ EG ET KE LY MA MG MU MZ NA RE SN SZ TN TZ UG ZA ZM ZW',
  westAsia: 'AM AZ CY GE IL IQ IR JO LB PS SY TR',
  asia: 'BT CN HK ID IN JP KG KH KR KZ LA LK MM MN MO MY NP PH PK SG TH TJ TM TW UZ VN',
  oceania: 'AU NZ PF NC FJ',
};
const areaOf = Object.fromEntries(Object.entries(AREAS).flatMap(([area, codes]) => codes.split(' ').map((code) => [code, area])));

const total = (places) => places.reduce((sum, place) => sum + place.count, 0);
const groupBy = (places, keyOf) => {
  const groups = new Map();
  for (const place of places) {
    const key = keyOf(place);
    if (key) groups.set(key, [...(groups.get(key) || []), place]);
  }
  return [...groups];
};

/**
 * The views these places make, in the order they are offered: the world, then each part of
 * it and each country, those with the most bottles first. A view that would show the same
 * as another one is left out: the world with one part, a country that is all there is of
 * its part, a country with one region. [{ key, kind: 'world' | 'area' | 'country', of, places }]
 */
export function viewsOf(places) {
  const areas = groupBy(places, (place) => areaOf[place.code]).map(([of, inside]) => ({ key: `area:${of}`, kind: 'area', of, places: inside }));
  const sizes = new Map(areas.map((area) => [area.of, area.places.length]));
  const countries = groupBy(places, (place) => place.code)
    .filter(([code, inside]) => inside.length > 1 && inside.length < (sizes.get(areaOf[code]) || Infinity))
    .map(([of, inside]) => ({ key: `country:${of}`, kind: 'country', of, places: inside }));
  // An area has at least the bottles of each of its countries, and comes first on a tie.
  const parts = [...areas, ...countries].sort((a, b) => total(b.places) - total(a.places));
  const isOneArea = areas.length === 1 && areas[0].places.length === places.length;
  return isOneArea ? parts : [{ key: 'world', kind: 'world', of: null, places }, ...parts];
}

/** The view the map opens with: the part of the world with the most bottles. */
export const firstView = (views) => views.find((view) => view.kind === 'area') || views[0];

/** The view one step closer that has all these places, or null. `from` is the view they are seen in. */
export function closerView(views, from, places) {
  const [{ code }] = places;
  const isOneCountry = places.every((place) => place.code === code);
  const inCountry = isOneCountry && from.kind !== 'country' && views.find((view) => view.key === `country:${code}`);
  const inArea = from.kind === 'world' && places.every((place) => areaOf[place.code] === areaOf[code]) && views.find((view) => view.key === `area:${areaOf[code]}`);
  // From the world into the part of it first: a jump past it would lose where one is.
  return inArea || inCountry || null;
}

const RAD = Math.PI / 180;
const yOf = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * RAD) / 2));
const latOf = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;
// How many degrees a frame shows at least: closer in there would be nothing to see but land.
const MIN_DEGREES = { world: 60, area: 16, country: 7 };

/**
 * A Mercator view of these places in a frame: { center: [lng, lat], scale }, as d3's
 * geoMercator takes them (react-simple-maps projectionConfig), with `pad` pixels around.
 */
export function fit(view, { width, height, pad }) {
  const lngs = view.places.map((place) => place.lng);
  const ys = view.places.map((place) => yOf(place.lat));
  const [west, east, south, north] = [Math.min(...lngs), Math.max(...lngs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min(
    (width - 2 * pad) / ((east - west) * RAD || 1e-6),
    (height - 2 * pad) / (north - south || 1e-6),
    width / (MIN_DEGREES[view.kind] * RAD),
  );
  return { center: [(west + east) / 2, latOf((south + north) / 2)], scale };
}

/** Where a place is drawn in that frame. */
export const pointIn = ({ center, scale }, { width, height }, place) => ({
  x: width / 2 + scale * (place.lng - center[0]) * RAD,
  y: height / 2 - scale * (yOf(place.lat) - yOf(center[1])),
});

/**
 * The dots of a view, the biggest first: [{ id, x, y, r, count, places }]. In the world each
 * part of it is one dot, in the middle of its bottles. Closer in it is a dot for each
 * region, and two that would cover each other are one with both regions in it.
 */
export function dotsOf(view, frame, { min, max }) {
  const at = fit(view, frame);
  const most = Math.max(...view.places.map((place) => place.count));
  const radius = (count) => min + (max - min) * Math.sqrt(Math.min(count, most) / most);
  const spots = [...view.places].sort((a, b) => b.count - a.count).map((place) => ({ place, ...pointIn(at, frame, place) }));
  const dots = [];
  if (view.kind === 'world') {
    for (const [, inside] of groupBy(spots, ({ place }) => areaOf[place.code] || place.id)) {
      const places = inside.map(({ place }) => place);
      const middle = (axis) => inside.reduce((sum, spot) => sum + spot[axis] * spot.place.count, 0) / total(places);
      dots.push({ id: places[0].id, x: middle('x'), y: middle('y'), places });
    }
  } else {
    for (const { place, x, y } of spots) {
      const r = radius(place.count);
      const over = dots.find((dot) => Math.hypot(dot.x - x, dot.y - y) < Math.max(dot.r, r) * 0.75);
      if (over) over.places.push(place);
      else dots.push({ id: place.id, x, y, r, places: [place] });
    }
  }
  return dots.map((dot) => ({ ...dot, count: total(dot.places), r: radius(total(dot.places)) })).sort((a, b) => b.r - a.r);
}

const LETTER = 6.4; // the width of an average letter of a label, in pixels
const LINE = 12;

/**
 * Where a name fits beside its dot without lying on another dot or name: to the right, to
 * the left, above, below, or nowhere. [{ id, name, x, y }] for the dots that got one.
 */
export function labelsOf(dots, { width, height }, nameOf) {
  const taken = dots.map((dot) => [dot.x - dot.r, dot.y - dot.r, dot.x + dot.r, dot.y + dot.r]);
  const labels = [];
  for (const dot of dots) {
    if (dot.places.length > 1) continue;
    const name = nameOf(dot.places[0]);
    const w = name.length * LETTER;
    const spots = [[dot.x + dot.r + 4, dot.y + 4], [dot.x - dot.r - 4 - w, dot.y + 4], [dot.x - w / 2, dot.y - dot.r - 5], [dot.x - w / 2, dot.y + dot.r + LINE]];
    const spot = spots.find(([x, y]) => x > 2 && x + w < width - 2 && y - LINE > 0 && y < height - 2
      && !taken.some(([left, top, right, bottom]) => x < right && x + w > left && y - LINE < bottom && y > top));
    if (!spot) continue;
    taken.push([spot[0], spot[1] - LINE, spot[0] + w, spot[1]]);
    labels.push({ id: dot.id, name, x: spot[0], y: spot[1] });
  }
  return labels;
}
