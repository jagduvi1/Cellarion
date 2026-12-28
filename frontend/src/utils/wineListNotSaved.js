import { friendlyError } from './friendlyError';

/**
 * Why a wine list was not saved, in words. A save that puts another member's
 * private draft on the list is refused whole, and so is every save after it for
 * as long as the wine is on there. So that wine is named: the server answers the
 * ids it was sent, and `wines`, the editor's rows, have the names.
 *
 * @param {Error} failure  of useWineListAutosave
 * @param {Array<{ wine: { _id: string, name: string } }>} wines
 * @param {Function} t
 */
export function reasonNotSaved(failure, wines, t) {
  if (failure.body?.code === 'wine_list_private_wine') {
    const refused = failure.body.wineIds || [];
    const names = new Map(wines.filter(({ wine }) => refused.includes(wine._id)).map(({ wine }) => [wine._id, wine.name]));
    if (names.size) return t('wineLists.othersDraft', { count: names.size, wines: [...names.values()].join(', ') });
  }
  return friendlyError(failure, t);
}
