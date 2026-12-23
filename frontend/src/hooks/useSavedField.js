import { useState } from 'react';
import { useUnsentForm } from './useUnsentForms';

/**
 * A field of a tasting's settings that is saved when the host leaves it, and
 * follows the tasting while they are elsewhere. A text that did not get
 * through stays in the field, and on the phone, until the server has answered
 * (hooks/useUnsentForms); one it refused gives way to what is stored.
 *
 * `name` is what the text is kept under, `stored` the setting as the field
 * shows it, and `save(text, again)` resolves like TastingRoom's act.
 * → { text, waiting, type(text), leave(text), save(text) }
 *   text     what the field shows
 *   waiting  is it kept here after a send that got no answer?
 *   type     somebody is in the field, and this is in it
 *   leave    they left it: `text` is saved, or nothing is where none is given, and the field follows the tasting again
 *   save     save a text without anybody having been in the field. Like `leave`, only one that is new
 */
export default function useSavedField({ tastingId, name, stored, save }) {
  const { value: unsent, waiting, put } = useUnsentForm(tastingId, `setting.${name}`, save);
  // The text while somebody is in the field, else null.
  const [typing, setTyping] = useState(null);
  const last = unsent ?? stored;
  const saveNew = (text) => { if (text !== last) put(text); };
  return {
    text: typing ?? last,
    waiting,
    type: setTyping,
    leave: (text) => { setTyping(null); if (text !== undefined) saveNew(text); },
    save: saveNew,
  };
}
