import { useEffect, useRef, useState } from 'react';
import { keepUnsent, readUnsent } from '../utils/tastingStore';
import { onSignOut } from '../utils/signedOut';

const KEPT_AS = 'writeup';
const FIELD = 'text';

/**
 * What a host types as the write-up of a tasting. Unlike a setting or a score it
 * is sent only when they press a button: the page may be public, and half a
 * sentence is not. So it is kept on the phone from the first letter on, whatever
 * tab, reload or lost connection comes in between, and taken from there once
 * the server has it. It goes with the host's seat, or at sign-out, like
 * everything kept here (utils/tastingStore).
 *
 * `by` is whose it is on this device (utils/tastingSession), `stored` the text
 * the server has.
 * → { text, changed, type(text), sent(text) }
 *   text     what the field shows: what was typed, else the stored text
 *   changed  is it another text than the stored one?
 *   sent     the server took this text: the field follows the stored one again, unless somebody typed on meanwhile
 */
export default function useWriteupDraft({ by, id, stored }) {
  // undefined while nothing is typed that the server does not have.
  const [typed, setTyped] = useState(() => readUnsent(by, id, KEPT_AS)[FIELD]);
  // Signed out, in this tab or another one: a page still open keeps nothing here any more.
  const over = useRef(false);
  useEffect(() => onSignOut(() => { over.current = true; setTyped(undefined); }), []);
  const keep = (text) => {
    if (over.current) return;
    setTyped(text);
    keepUnsent(by, id, KEPT_AS, FIELD, text);
  };
  return {
    text: typed ?? stored,
    changed: typed !== undefined && typed !== stored,
    type: (text) => keep(text === stored ? undefined : text),
    sent: (text) => {
      setTyped((now) => (now === text ? undefined : now));
      if (readUnsent(by, id, KEPT_AS)[FIELD] === text) keepUnsent(by, id, KEPT_AS, FIELD, undefined);
    },
  };
}
