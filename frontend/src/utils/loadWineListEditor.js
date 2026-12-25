import { getCellarWines, getWineList } from '../api/wineLists';
import { savedOnClosing } from '../hooks/useWineListAutosave';
import { apiJson } from './apiJson';
import { loadOwnKeys, usesOwnFields } from './wineListFieldChoices';
import { NO_OWN_KEYS } from './wineListFields';
import { keyOf } from './wineListSections';

/**
 * What the wine list editor opens a list with: the list itself (`__v` is its
 * version, `userRole` what the member may do with it), the wines to pick from
 * with their live stock, and the own data fields on offer.
 *
 * @returns {Promise<{ list: Object, wines: Array, ownKeys: Map }>}
 * @throws {Error} when one of them cannot be read, for utils/friendlyError
 */
export async function loadWineListEditor(apiFetch, cellarId, listId) {
  await savedOnClosing(listId);
  const [{ resolvedWines, ...list }, inCellar, firstKeys] = await Promise.all([
    apiJson(getWineList(apiFetch, listId)),
    apiJson(getCellarWines(apiFetch, cellarId)),
    loadOwnKeys(apiFetch, listId).catch(() => null),
  ]);
  // Only a list that uses own fields needs them (usesOwnFields says why): it
  // asks once more, and is not opened without them.
  const ownKeys = firstKeys || (usesOwnFields(list) ? await loadOwnKeys(apiFetch, listId) : NO_OWN_KEYS);

  // Wines already on the list but out of stock are absent from the picker data:
  // merged in (stock 0), so that their entries stay editable.
  const pickerKeys = new Set(inCellar.map(keyOf));
  const extras = (resolvedWines || [])
    .filter((rw) => !pickerKeys.has(rw.key))
    .map(({ wine, vintage, bottleSize, stock, avgPrice, fieldValues, note }) => (
      { wine, vintage, bottleSize, stock, avgPrice, fieldValues, note }));

  return { list, wines: [...inCellar, ...extras], ownKeys };
}
