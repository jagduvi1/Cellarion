import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { keepUnsent, readUnsent } from '../utils/tastingStore';
import { onSignOut } from '../utils/signedOut';
import { isSameText } from '../utils/plainText';

const KEPT_AS = 'writeup';
const FIELD = 'text';

const readKept = (by, id) => {
  const kept = readUnsent(by, id, KEPT_AS)[FIELD];
  return typeof kept?.text === 'string' ? { text: kept.text, over: kept.over || null } : undefined;
};

/**
 * What a host types as the write-up of a tasting. Unlike a setting or a score it
 * is sent only when they press a button: the page may be public, and half a
 * sentence is not. So it is kept on the phone from the first letter on, whatever
 * tab, reload or lost connection comes in between, and taken from there once
 * the server has it. It goes with the host's seat, or at sign-out, like
 * everything kept here (utils/tastingStore).
 *
 * It may wait here for days, and be written on another device meanwhile. A text
 * that is replaced is kept nowhere, so with the draft is kept which text it was
 * typed over: by when that one was last changed, which is how the server knows it
 * too. Where another one is there by now the draft is `behind`, and the host says
 * which of the two it is to be before anything is sent.
 *
 * What the server would write down as the text it has (utils/plainText) is that
 * text, and nothing to keep or to choose between: an empty line at the end, or
 * the space before the next word. The field shows it as it was typed all the same.
 *
 * `by` is whose it is on this device (utils/tastingSession), `stored` the text
 * the server has and `editedAt` when that was last changed, or null.
 * → { text, over, changed, behind, type(text), sent(text, editedAt), keepMine(), takeStored() }
 *   text        what the field shows: what was typed, else the stored text
 *   over        the text it replaces, as `editedAt`
 *   changed     would the server have another text than the stored one by it?
 *   behind      and typed over another one than that?
 *   sent        the server took this text, changed at `editedAt`: the field follows the stored one
 *               again, unless somebody typed on meanwhile, which is then typed over this one
 *   keepMine    they have read the stored text, and theirs is to replace it
 *   takeStored  what was typed goes
 */
export default function useWriteupDraft({ by, id, stored, editedAt }) {
  const version = editedAt || null;
  // { text, over }; undefined while the field shows the stored text.
  const [typed, setTyped] = useState(() => readKept(by, id));
  const latest = useRef(typed);
  const show = useCallback((next) => { latest.current = next; setTyped(next); }, []);
  // Signed out, in this tab or another one: a page still open keeps nothing here any more.
  const signedOut = useRef(false);
  useEffect(() => onSignOut(() => { signedOut.current = true; show(undefined); }), [show]);
  // The server has it: the answer to an earlier save was lost, or it was written on another device too, or no more than
  // a space was typed. It goes from the phone, and what is typed on from here is typed over the stored text.
  const isThere = typed !== undefined && isSameText(typed.text, stored);
  useLayoutEffect(() => {
    if (!isThere || !latest.current) return undefined;
    const kept = readKept(by, id);
    if (kept && isSameText(kept.text, stored)) keepUnsent(by, id, KEPT_AS, FIELD, undefined);
    show({ text: latest.current.text, over: version });
    // Another text is stored by then: the field follows that one, unless somebody has typed on meanwhile.
    return () => { if (latest.current && isSameText(latest.current.text, stored)) show(undefined); };
  }, [isThere, by, id, stored, version, show]);
  const keep = (next) => {
    if (signedOut.current) return;
    show(next);
    keepUnsent(by, id, KEPT_AS, FIELD, next && !isSameText(next.text, stored) ? next : undefined);
  };
  const changed = typed !== undefined && !isThere;
  return {
    text: typed ? typed.text : stored,
    over: typed ? typed.over : version,
    changed,
    behind: changed && typed.over !== version,
    type: (text) => keep(text === stored ? undefined : { text, over: latest.current ? latest.current.over : version }),
    sent: (text, sentAt) => {
      const now = latest.current;
      const next = now && now.text !== text ? { text: now.text, over: sentAt || null } : undefined;
      show(next);
      // Another tab may keep its own words here, typed over the text from before.
      if (readKept(by, id)?.text === (now ? now.text : text)) keepUnsent(by, id, KEPT_AS, FIELD, next);
    },
    keepMine: () => { if (latest.current) keep({ text: latest.current.text, over: version }); },
    takeStored: () => keep(undefined),
  };
}
