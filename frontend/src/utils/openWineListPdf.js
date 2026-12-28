import { previewWineListPdf } from '../api/wineLists';
import { responseError } from './friendlyError';

/**
 * Opens the printable menu of a wine list, as it is saved, in a new tab, and
 * says so when it could not be made. For everyone who can open the list: the
 * editor's button and the Wine lists page.
 *
 * To be called in the tap itself. The tab is opened there and then, and gets the
 * menu when it is made: a browser lets a page open a tab only at a tap, and a
 * long list takes longer to print than a tap counts.
 */
export async function openWineListPdf(apiFetch, listId, t) {
  const tab = window.open('', '_blank');
  if (tab?.document?.body) tab.document.body.textContent = t('common.loading');
  let problem;
  try {
    const res = await previewWineListPdf(apiFetch, listId);
    if (res.ok) {
      const url = URL.createObjectURL(await res.blob());
      if (tab) tab.location.replace(url);
      else if (!window.open(url, '_blank')) problem = t('wineLists.tabBlocked');
    } else {
      problem = await responseError(res, t);
    }
  } catch {
    problem = t('wineLists.pdfFailed');
  }
  if (!problem) return;
  tab?.close();
  alert(problem);
}
