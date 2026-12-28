// A producer that was renamed, or that is known by two names. The wine is stored under the
// name in use today and carries the others in `otherProducers`: { name, kind, lastVintage }.
// Twin of backend/src/utils/producerNames.js (producerOnLabel).

/** The name that stood on the label in this year: the stored one, unless an older name is known to have been in use then. */
export function producerOnLabel(wine, vintage) {
  const year = Number(vintage);
  if (!wine?.otherProducers?.length || !Number.isInteger(year) || year <= 0) return wine?.producer;
  const inUse = wine.otherProducers
    .filter((other) => other.kind === 'former' && other.lastVintage && year <= other.lastVintage)
    .sort((a, b) => a.lastVintage - b.lastVintage);
  return inUse[0]?.name || wine.producer;
}

/** What to say beside the name that is shown: "now X", "formerly Y", "also known as Z". Empty for a producer with one name. */
export function otherProducerWords(wine, shown, t) {
  const others = wine?.otherProducers || [];
  if (!others.length) return '';
  const current = others.find((other) => other.kind === 'current')?.name || wine.producer;
  const named = (kind) => others.filter((other) => other.kind === kind && other.name !== shown).map((other) => other.name).join(', ');
  if (shown !== current) return t('producerNames.now', { name: current });
  const [former, also] = [named('former'), named('also')];
  return [former && t('producerNames.formerly', { name: former }), also && t('producerNames.also', { name: also })].filter(Boolean).join(' · ');
}
