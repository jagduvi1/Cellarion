import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { updateWineList } from '../api/wineLists';
import { httpError } from '../utils/friendlyError';

export const AUTOSAVE_DELAY = 1500;

/** Somebody else changed the list: the one refusal that loading it again puts right. */
export const LIST_CHANGED = 'wine_list_changed';
// The refusals no later save gets past.
const ENDS_SAVING = [LIST_CHANGED, 'wine_list_read_only', 'wine_list_not_found'];
const endsSaving = (failure) => ENDS_SAVING.includes(failure?.body?.code);
// Refusals of what a save holds: the server has read it, and did not write it.
const refusesText = (failure) => failure?.status === 400 || failure?.status === 413;

const closing = new Map(); // list id → the saving of an editor that has closed, as a promise
/**
 * Settles once an editor of this list that has closed is done saving. For the one
 * that opens next (utils/loadWineListEditor): a list read before that is an old
 * one, and the first save made on it would read as somebody else's change.
 */
export const savedOnClosing = (listId) => closing.get(listId);

/**
 * Saves a wine list as it is edited, a moment after the last change and when the
 * editor closes.
 *
 * Several people can have one list open, so a save states the version it was
 * made on (expectVersion): that of the list as it was read, or as the last save
 * answered it. Hence one save at a time, the one on closing included. The server
 * refuses a save made on an older version, and one of a member who may not
 * change the list any more. That ends the saving: nothing is sent again, and what
 * was typed stays on the page until the list is loaded anew.
 *
 * A save without an answer may have been carried out all the same. It is sent
 * once more before anything newer, until an answer says what became of it: the
 * server answers a save that changes nothing with the version the list has now,
 * while a newer one on the old version would read as somebody else's change.
 *
 * @param {string} listId
 * @param {string|null} payload  what PUT /api/wine-lists/:id takes, as text; null until the list is loaded
 * @param {(failure: Error) => void} onLost  the save on closing failed: there is no editor left to say so
 * @returns {{
 *   saveState: 'saved'|'unsaved'|'saving'|'error',
 *   failure: Error|null,       why the last save failed, for utils/friendlyError; without a
 *                              status when the request never got through
 *   ended: boolean,            the saving has ended (failure says why)
 *   save: (payload: string) => void,   save now
 *   loaded: (payload: string, version: number) => void,   the list was read: saving starts from there
 * }}
 */
export default function useWineListAutosave(listId, payload, onLost) {
  const { apiFetch } = useAuth();
  const [saveState, setSaveState] = useState('saved');
  const [failure, setFailure] = useState(null);
  const [round, setRound] = useState(0); // counts the saves: after each, what is typed is looked at again

  // `saved` is what the server has, `unanswered` what it may have, `refused` the last that failed.
  const known = useRef({ version: undefined, saved: null, unanswered: null, refused: null, ended: false });
  const running = useRef(null); // the save on its way, as a promise
  const newest = useRef(null);
  newest.current = { payload, onLost };

  // One PUT. Null when it was saved, else why not.
  const put = useCallback(async (text) => {
    const now = known.current;
    let failed;
    try {
      const res = await updateWineList(apiFetch, listId, { ...JSON.parse(text), expectVersion: now.version });
      if (res.ok) {
        const { __v: version } = await res.json();
        Object.assign(now, { version, saved: text, unanswered: null, refused: null });
        return null;
      }
      failed = httpError(res, await res.json().catch(() => null));
    } catch (err) {
      failed = err;
    }
    // A 5xx may come from in between: it does not say what the server did either.
    if (!failed.status || failed.status >= 500) now.unanswered = text;
    else if (refusesText(failed)) now.unanswered = null;
    return failed;
  }, [apiFetch, listId]);

  // Save `text` now; does nothing while another save is on its way, for after
  // that one the effect below looks again. A promise of why it failed, or null.
  const save = useCallback((text) => {
    const now = known.current;
    if (running.current || now.ended) return null;
    setSaveState('saving');
    running.current = (async () => {
      const again = now.unanswered;
      let failed = again && again !== text ? await put(again) : null;
      // Refused for what it holds, the older text was never written: the newer one
      // can go. After any other answer it may have been.
      if (!failed || refusesText(failed)) failed = await put(text);
      if (failed) now.refused = text;
      now.ended = endsSaving(failed);
      running.current = null;
      setFailure(failed);
      setSaveState(failed ? 'error' : 'saved');
      setRound((n) => n + 1);
      return failed;
    })();
    return running.current;
  }, [put]);

  const loaded = useCallback((text, version) => {
    known.current = { version, saved: text, unanswered: null, refused: null, ended: false };
    setFailure(null);
    setSaveState('saved');
  }, []);

  useEffect(() => {
    const now = known.current;
    if (!payload || now.ended) return undefined;
    if (payload === now.saved && !now.unanswered) {
      if (!running.current) setSaveState('saved');
      return undefined;
    }
    // What just failed is not sent again until something changes or Save is
    // pressed: no hammering a broken connection.
    if (payload === now.refused) {
      setSaveState('error');
      return undefined;
    }
    setSaveState('unsaved');
    const timer = setTimeout(() => save(payload), AUTOSAVE_DELAY);
    return () => clearTimeout(timer);
  }, [payload, round, save]);

  // Warn before closing the tab with unsaved changes
  useEffect(() => {
    if (saveState === 'saved') return undefined;
    const onBeforeUnload = (e) => { e.preventDefault(); };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [saveState]);

  // On the way to another page of the app: beforeunload does not fire then, and
  // the timer is gone, so what was typed last is saved here, also when the save
  // before it was refused or got no answer: a busy server or a sign-in that ran
  // out may be over, and if not, it is said. It waits for the save on its way,
  // whose answer has the version this one is made on.
  useEffect(() => () => {
    const { payload: last } = newest.current;
    const now = known.current;
    const before = running.current;
    if (!last) return;
    const saving = (async () => {
      let failed = await before;
      const refusedJustNow = failed && last === now.refused;
      if (now.unanswered || (last !== now.saved && !refusedJustNow)) {
        const lastSave = save(last);
        if (lastSave) failed = await lastSave;
      }
      if (failed) newest.current.onLost(failed);
    })().finally(() => { if (closing.get(listId) === saving) closing.delete(listId); });
    closing.set(listId, saving);
  }, [listId, save]);

  return { saveState, failure, ended: endsSaving(failure), save, loaded };
}
