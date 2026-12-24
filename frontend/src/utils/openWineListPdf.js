import { previewWineListPdf } from '../api/wineLists';
import { responseError } from './friendlyError';

/**
 * Opens the printable menu of a wine list, as it is saved, in a new tab, and
 * says so when it could not be made. For everyone who can open the list: the
 * editor's button and the Wine lists page.
 */
export async function openWineListPdf(apiFetch, listId, t) {
  try {
    const res = await previewWineListPdf(apiFetch, listId);
    if (!res.ok) {
      alert(await responseError(res, t));
      return;
    }
    window.open(URL.createObjectURL(await res.blob()), '_blank');
  } catch {
    alert(t('wineLists.pdfFailed'));
  }
}
