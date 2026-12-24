import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { keepUnsent, readUnsent } from '../utils/tastingStore';

// What the forms of a tasting save in one piece (the name of the evening, what
// a wine is) goes the way a taster's entries do (hooks/useTastingEntries): it
// is on the phone before it is sent, and a send that got no answer is made
// again until there is one. What the server refuses is dropped, and the page
// says why.
//
// One keeper holds all of it for the page of a tasting (TastingRoom provides
// it), not each form for itself: a form that goes off screen with its tab
// loses nothing, and what it typed is still sent. A form that stands on no
// such page keeps its own for as long as it is there.

const RETRY_MS = 6000;
const KEPT_AS = 'forms';

export const UnsentForms = createContext(null);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// What is held of one tasting's forms, and the copy of it on the phone. Without a `by` there is none: `onPhone` then
// answers with the value it is asked about, as if it were there.
const holderFor = (by, id) => ({
  by,
  id,
  // Which forms are kept, by name: all of them, until some are discarded.
  keeps: () => true,
  forms: new Map(Object.entries(by ? readUnsent(by, id, KEPT_AS) : {}).map(([name, value]) => [name, { value, send: null, waiting: true, sending: false }])),
  onPhone: (name, value) => (by ? readUnsent(by, id, KEPT_AS)[name] : value),
  write: (name, value) => { if (by) keepUnsent(by, id, KEPT_AS, name, value); },
});

/**
 * The keeper of one tasting's forms. `by` is whose they are on this phone (utils/tastingSession); without one nothing
 * is written to it.
 * → { of(name), put(name, value, send), takeUp(name, send), discard }
 *   of       { value, waiting } of what was saved under that name and has no answer yet, else null; `waiting` once a send
 *            got none
 *   put      save it: `send(value, again)` resolves to false when there was no answer that settles it, to anything else
 *            when there was. One send at a time, the newest value after the one on its way
 *   takeUp   a form is there again that knows how to send what an earlier visit left
 *   discard  nothing of it stays on this phone, and nothing is kept from now on: a form may still save what is typed in
 *            it as it goes off the screen. With `except` (a form's name) that one goes on as before
 */
export function useUnsentForms(by = null, tastingId = null) {
  const kept = useRef(null);
  if (!kept.current || kept.current.by !== by || kept.current.id !== tastingId) kept.current = holderFor(by, tastingId);
  const [drawn, redraw] = useState(0);

  const go = useCallback(async (name) => {
    const { forms, onPhone, write } = kept.current;
    const form = forms.get(name);
    if (!form || !form.send || form.sending) return;
    // The phone's value is the one that counts, as for a taster's entries: another page on this seat may have sent it
    // since, or changed it.
    const newest = onPhone(name, form.value);
    if (newest === undefined) {
      forms.delete(name);
      redraw((n) => n + 1);
      return;
    }
    if (!same(newest, form.value)) form.value = newest;
    form.sending = true;
    let sent;
    let answer;
    do {
      sent = form.value;
      try { answer = await form.send(sent, form.waiting); } catch { answer = false; }
    } while (form.value !== sent);
    form.sending = false;
    form.waiting = answer === false;
    // Not where it was discarded meanwhile, nor a newer value that another page on this seat keeps there.
    if (!form.waiting && forms.get(name) === form) {
      forms.delete(name);
      if (same(onPhone(name, sent), sent)) write(name, undefined);
    }
    redraw((n) => n + 1);
  }, []);

  const put = useCallback((name, value, send) => {
    const { keeps, forms, write } = kept.current;
    if (!keeps(name)) return;
    const form = forms.get(name) || { waiting: false, sending: false };
    form.send = send;
    if (!same(form.value, value)) form.value = value;
    forms.set(name, form);
    write(name, value);
    redraw((n) => n + 1);
    go(name);
  }, [go]);

  const takeUp = useCallback((name, send) => {
    const form = kept.current.forms.get(name);
    if (!form) return;
    form.send = send;
    go(name);
  }, [go]);

  const discard = useCallback(({ except } = {}) => {
    const { keeps, forms, write } = kept.current;
    // What was discarded before stays so.
    kept.current.keeps = (name) => name === except && keeps(name);
    for (const name of [...forms.keys()]) {
      if (kept.current.keeps(name)) continue;
      write(name, undefined);
      forms.delete(name);
    }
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
export function useUnsentForm(name, send) {
  const shared = useContext(UnsentForms);
  const own = useUnsentForms();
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
