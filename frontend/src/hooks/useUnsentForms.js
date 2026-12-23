import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { keepUnsent, readUnsentForms } from '../utils/tastingStore';

// What the forms of a tasting save in one piece (the name of the evening, what
// a wine is) goes the way a taster's entries do (hooks/useTastingEntries): it
// is on the phone before it is sent, and a send that got no answer is made
// again until there is one. What the server refuses is dropped, and the page
// says why.
//
// One keeper holds all of it for the page of a tasting (TastingRoom provides
// it), not each form for itself: a form that goes off screen with its tab
// loses nothing, and what it typed is still sent. A form that stands on no
// such page keeps its own.

const RETRY_MS = 6000;

export const UnsentForms = createContext(null);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The keeper of one tasting's forms. `null` for the id keeps nothing.
 * → { of(name), put(name, value, send), takeUp(name, send), discard }
 *   of       { value, waiting } of what was saved under that name and has no answer yet, else null; `waiting` once a send
 *            got none
 *   put      save it: `send(value, again)` resolves to false when there was no answer that settles it, to anything else
 *            when there was. One send at a time, the newest value after the one on its way
 *   takeUp   a form is there again that knows how to send what an earlier visit left
 *   discard  nothing of it stays on this phone
 */
export function useUnsentForms(tastingId) {
  const kept = useRef(null);
  if (!kept.current || kept.current.id !== tastingId) {
    const left = tastingId ? Object.entries(readUnsentForms(tastingId)) : [];
    kept.current = { id: tastingId, forms: new Map(left.map(([name, value]) => [name, { value, send: null, waiting: true, sending: false }])) };
  }
  const [drawn, redraw] = useState(0);

  const go = useCallback(async (name) => {
    const { id, forms } = kept.current;
    const form = forms.get(name);
    if (!form || !form.send || form.sending) return;
    form.sending = true;
    let sent;
    let answer;
    do {
      sent = form.value;
      try { answer = await form.send(sent, form.waiting); } catch { answer = false; }
    } while (form.value !== sent);
    form.sending = false;
    form.waiting = answer === false;
    // Not where it was discarded meanwhile, or taken up by another page.
    if (!form.waiting && forms.get(name) === form) {
      forms.delete(name);
      keepUnsent(id, name, undefined);
    }
    redraw((n) => n + 1);
  }, []);

  const put = useCallback((name, value, send) => {
    const { id, forms } = kept.current;
    const form = forms.get(name) || { waiting: false, sending: false };
    form.send = send;
    if (!same(form.value, value)) form.value = value;
    forms.set(name, form);
    if (id) keepUnsent(id, name, value);
    redraw((n) => n + 1);
    go(name);
  }, [go]);

  const takeUp = useCallback((name, send) => {
    const form = kept.current.forms.get(name);
    if (!form) return;
    form.send = send;
    go(name);
  }, [go]);

  const discard = useCallback(() => {
    const { id, forms } = kept.current;
    for (const name of [...forms.keys()]) keepUnsent(id, name, undefined);
    forms.clear();
    redraw((n) => n + 1);
  }, []);

  const waiting = [...kept.current.forms.values()].some((form) => form.waiting && form.send);
  useEffect(() => {
    if (!waiting) return undefined;
    const again = () => { for (const [name, form] of kept.current.forms) if (form.waiting) go(name); };
    // The browser does not always say that the connection is back.
    const timer = setInterval(again, RETRY_MS);
    window.addEventListener('online', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', again);
    };
  }, [waiting, go]);

  return useMemo(() => ({
    of: (name) => {
      const form = kept.current.forms.get(name);
      return form ? { value: form.value, waiting: form.waiting } : null;
    },
    put, takeUp, discard,
  }), [put, takeUp, discard, drawn]); // eslint-disable-line react-hooks/exhaustive-deps -- `drawn`: a new object tells the forms that something in the ref changed
}

/**
 * One form of them, by its name. `send` as above.
 * → { value, waiting, now, put }
 *   value    what was saved here and has no answer yet, undefined when nothing is
 *   waiting  a send got no answer: it is kept on the phone and made again
 *   now      the same value, read at this moment and not when the page was drawn
 *   put      save a value
 */
export function useUnsentForm(tastingId, name, send) {
  const shared = useContext(UnsentForms);
  const own = useUnsentForms(shared ? null : tastingId);
  const { of, put, takeUp } = shared || own;
  // The form may be gone when its value is sent again: what it knew last is what sends it.
  const newest = useRef(send);
  newest.current = send;
  const sender = useCallback((...args) => newest.current(...args), []);
  useEffect(() => { takeUp(name, sender); }, [name, takeUp, sender]);
  const form = of(name);
  return {
    value: form ? form.value : undefined,
    waiting: Boolean(form && form.waiting),
    now: () => (of(name) || {}).value,
    put: (value) => put(name, value, sender),
  };
}
