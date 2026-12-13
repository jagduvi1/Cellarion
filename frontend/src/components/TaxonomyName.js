import useTaxonomyNames from '../hooks/useTaxonomyNames';
import { taxonomyName } from '../utils/taxonomyName';

/**
 * A country or region in the reader's language, as text.
 *
 * The same as `taxonomyName(taxon, useTaxonomyNames())`, as an element: a
 * page over the file-size cap can show a localised name with one import and
 * no hook line of its own. `taxon` is a populated country or region, or just
 * its stored name.
 */
export default function TaxonomyName({ taxon }) {
  return taxonomyName(taxon, useTaxonomyNames());
}
