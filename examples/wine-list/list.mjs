// What a member types, made into the wines Cellarion is asked about.

export const MAX_WINES = 50; // The most that POST /api/wines/check-list takes at once.
export const TYPES = ['red', 'white', 'rosé', 'sparkling', 'dessert', 'fortified'];

/**
 * One wine on each line: `Producer; Wine; Country; type; vintage`. The last two may be left out.
 * To read a photo of a menu, put your text recognition or AI in the place of this function
 * and return the same shape.
 */
export function readList(text) {
  const wines = [];
  const problems = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    const [producer = '', name = '', country = '', type = '', vintage = ''] = line.split(';').map((part) => part.trim());
    const isType = !type || TYPES.includes(type.toLowerCase());
    const isVintage = /^((19|20)\d\d|NV)?$/i.test(vintage);
    if (!producer || !name || !country || !isType || !isVintage) problems.push({ line: index + 1, text: line.trim() });
    else wines.push({ newWine: { producer, name, country, ...(type && { type: type.toLowerCase() }) }, vintage: vintage.toUpperCase() || null });
  });
  return { wines, problems };
}
