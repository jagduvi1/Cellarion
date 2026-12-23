import { useRef, useState } from 'react';
import { useUnsentForm } from './useUnsentForms';

/**
 * A field of a tasting's settings that is saved when the host leaves it, and
 * follows the tasting while they are elsewhere. A text that did not get
 * through stays in the field, and on the phone, until the server has answered
 * (hooks/useUnsentForms); one it refused gives way to what is stored.
 *
 * A field shows what was in it when somebody came to it for as long as they
 * are there, so what they found and left as it was is nothing they said: it is
 * not saved over what the setting has become on another screen meanwhile.
 *
 * `name` is what the text is kept under, `stored` the setting as the field
 * shows it, and `save(text, again, shown)` resolves like TastingRoom's act.
 * → { text, waiting, isNew(text), type(text), leave(text, shown), save(text) }
 *   text     what the field shows
 *   waiting  is it kept here after a send that got no answer?
 *   isNew    is there anything to save in this text?
 *   type     somebody is in the field, and this is in it
 *   leave    they left it: `text` is saved, or nothing is where none is given, and the field follows the tasting again.
 *            `shown` is what they were told it does, where that decides whether it may be done: it is kept with the text,
 *            so a send that is made again says what they knew then
 *   save     save a text without anybody having been in the field. Like `leave`, only one that is new
 */
export default function useSavedField({ name, stored, save }) {
  const { value: kept, waiting, put } = useUnsentForm(`setting.${name}`, (value, again) => {
    const { text, shown } = partsOf(value);
    return save(text, again, shown);
  });
  // The text while somebody is in the field, else null, and the one they found there.
  const [typing, setTyping] = useState(null);
  const found = useRef(null);
  const last = kept === undefined ? stored : partsOf(kept).text;
  const isNew = (text) => text !== last && !(typing !== null && text === found.current);
  const saveNew = (text, shown) => { if (isNew(text)) put(shown === undefined ? text : { text, shown }); };
  return {
    text: typing ?? last,
    waiting,
    isNew,
    type: (text) => {
      if (typing === null) found.current = last;
      setTyping(text);
    },
    leave: (text, shown) => { setTyping(null); if (text !== undefined) saveNew(text, shown); },
    save: (text) => saveNew(text),
  };
}

// What is kept of a field: its text, or the text with what the person was shown.
const partsOf = (value) => (value && typeof value === 'object' ? value : { text: value });
