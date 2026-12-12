import { useCallback, useEffect, useRef, useState } from 'react';
import { bulkEditBottles } from '../api/bottles';
import { CURRENCIES, normalizeCurrency } from '../config/currencies';
import { parseVintageInput } from '../utils/vintage';

/**
 * Edit mode of the analytics table: Vintage, Price and Currency typed in
 * place, one cell after another, spreadsheet style.
 *
 * Changes save on their own, but in batches: each one waits a moment, and
 * everything waiting goes to POST /api/bottles/bulk-edit in one request.
 * One request per cell would spend the member's write budget (60 per 15
 * minutes on a default install) before one page of prices was filled in.
 *
 * The table's rows are never changed here. What was typed lives in `cells`
 * on top of them until edit mode ends; the table then reloads, so the rows
 * stay where they are while the member works down a sorted column.
 */

// Catalogue key → the bottle field it edits.
export const EDITABLE_COLUMNS = {
  'bottle.vintage': { field: 'vintage', kind: 'vintage' },
  'purchase.price': { field: 'price', kind: 'price' },
  'purchase.currency': { field: 'currency', kind: 'currency' },
};

// Wait this long after the last change before saving, but never longer than
// MAX_WAIT_MS after the first unsaved one. A failed save is tried again after RETRY_MS.
const QUIET_MS = 4000;
const MAX_WAIT_MS = 30000;
const RETRY_MS = 30000;
// The server's per-request cap (BULK_MAX in routes/bottlesBulk.js).
const BATCH_MAX = 500;

/** The columns to ask the server for while editing: a price cell needs its bottle's currency. */
export function columnsForEditing(columns) {
  return columns.includes('purchase.price') && !columns.includes('purchase.currency')
    ? [...columns, 'purchase.currency']
    : columns;
}

const cellKey = (id, col) => `${id}|${col}`;
const isEmpty = (v) => v === null || v === undefined || v === '';

/** What an input shows for a stored value. */
export function editText(col, value) {
  if (isEmpty(value)) return '';
  return String(value);
}

/**
 * What was typed → { ok, value } | { ok: false, error }. A price takes a
 * comma as the decimal mark and spaces between thousands; an empty price
 * clears it. An empty vintage is "NV", as everywhere else in the app.
 */
export function parseCellInput(col, text, t) {
  const kind = EDITABLE_COLUMNS[col]?.kind;
  const raw = String(text ?? '').trim();
  if (kind === 'price') {
    if (!raw) return { ok: true, value: null };
    const cleaned = raw.replace(/[\s ]/g, '').replace(',', '.');
    const n = /^\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : NaN;
    if (!Number.isFinite(n)) return { ok: false, error: t('analytics.edit.badPrice', 'Type a price, like 249 or 249.50') };
    return { ok: true, value: n };
  }
  if (kind === 'vintage') {
    if (!raw) return { ok: true, value: 'NV' };
    const v = parseVintageInput(raw, t);
    if (v === 'NV' || v === 'Unknown' || /^(19|20)\d{2}$/.test(v)) return { ok: true, value: v };
    return { ok: false, error: t('analytics.edit.badVintage', 'Type a year, NV or Unknown') };
  }
  if (kind === 'currency') {
    const code = normalizeCurrency(raw);
    return CURRENCIES.includes(code) ? { ok: true, value: code } : { ok: false, error: t('analytics.edit.badCurrency', 'Pick a currency') };
  }
  return { ok: false, error: '' };
}

const sameValue = (a, b) => (isEmpty(a) && isEmpty(b)) || String(a) === String(b);

/**
 * The edit state of the table. `rowValue(row, col)` is the value a cell
 * shows: what was typed this session, else the row's own value.
 * Returns the cells, the per-cell actions, a summary for the status line,
 * and finish() — save what is waiting, then say whether edit mode may end.
 */
export function useTableEdits({ apiFetch, t, preferredCurrency }) {
  const [cells, setCells] = useState({});
  const [retrying, setRetrying] = useState(false);
  const cellsRef = useRef(cells);
  cellsRef.current = cells;
  // id → { fields: { field: value }, keys: { cellKey: rev } } — what the next save sends.
  const queueRef = useRef(new Map());
  // cellKey → a number that grows with each change: an answer about an
  // older change never overwrites the state of a newer one.
  const revRef = useRef(new Map());
  const timersRef = useRef({ quiet: null, max: null, retry: null });
  const inFlightRef = useRef(null);
  // The cells showing a refusal, kept in step at once (state renders later):
  // finish() must count a refusal that arrived in the save it just awaited.
  const refusedRef = useRef(new Set());
  const flushNowRef = useRef(null);

  const patchCell = useCallback((key, patch) => {
    setCells((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));
  }, []);

  // The server refused a value: the cell keeps the text that was typed (so it
  // can be fixed) and shows the last value that was really saved.
  const refuse = useCallback((key, error) => {
    refusedRef.current.add(key);
    setCells((prev) => {
      const c = prev[key] || {};
      return { ...prev, [key]: { ...c, status: 'error', error, draft: c.draft ?? editText(null, c.value), value: c.prevValue } };
    });
  }, []);

  const clearTimers = () => {
    const tm = timersRef.current;
    clearTimeout(tm.quiet); clearTimeout(tm.max); clearTimeout(tm.retry);
    timersRef.current = { quiet: null, max: null, retry: null };
  };

  // Send everything waiting, one request per BATCH_MAX bottles. Resolves when done.
  const sendQueued = useCallback(async () => {
    clearTimers();
    if (!queueRef.current.size) return;
    const batch = [...queueRef.current.entries()];
    queueRef.current = new Map();
    setCells((prev) => {
      const next = { ...prev };
      for (const [, q] of batch) for (const k of Object.keys(q.keys)) next[k] = { ...next[k], status: 'saving' };
      return next;
    });
    const current = (k, rev) => revRef.current.get(k) === rev;
    for (let i = 0; i < batch.length; i += BATCH_MAX) {
      const part = batch.slice(i, i + BATCH_MAX);
      let res = null;
      let body = null;
      try {
        res = await bulkEditBottles(apiFetch, part.map(([id, q]) => ({ id, fields: q.fields })));
        body = await res.json().catch(() => ({}));
      } catch { res = null; }

      if (!res || res.status === 429 || res.status >= 500) {
        // Not refused, just not saved yet: back in the queue (a newer change
        // to the same field, typed meanwhile, wins), and tried again later.
        for (const [id, q] of part) {
          const waiting = queueRef.current.get(id) || { fields: {}, keys: {} };
          for (const [f, v] of Object.entries(q.fields)) if (!(f in waiting.fields)) waiting.fields[f] = v;
          for (const [k, rev] of Object.entries(q.keys)) if (!(k in waiting.keys)) waiting.keys[k] = rev;
          queueRef.current.set(id, waiting);
          for (const [k, rev] of Object.entries(q.keys)) if (current(k, rev)) patchCell(k, { status: 'pending' });
        }
        setRetrying(true);
        timersRef.current.retry = setTimeout(() => { flushNowRef.current(); }, RETRY_MS);
        continue;
      }
      setRetrying(false);
      if (!res.ok) {
        // The request itself was refused (malformed): every cell in it shows why.
        for (const [, q] of part) {
          for (const [k, rev] of Object.entries(q.keys)) {
            if (current(k, rev)) refuse(k, body?.error || t('analytics.edit.notSaved', 'Not saved'));
          }
        }
        continue;
      }
      const savedById = new Map((body.saved || []).map((s) => [s.id, s]));
      const skippedById = new Map((body.skipped || []).map((s) => [s.id, s]));
      for (const [id, q] of part) {
        const saved = savedById.get(id);
        const skipped = skippedById.get(id);
        for (const [k, rev] of Object.entries(q.keys)) {
          if (!current(k, rev)) continue;
          const col = k.slice(k.indexOf('|') + 1);
          if (saved) {
            refusedRef.current.delete(k);
            patchCell(k, { status: 'saved', error: null, value: saved[EDITABLE_COLUMNS[col].field] });
          } else {
            const error = skipped?.reason === 'not_found'
              ? t('analytics.edit.notAllowed', "You can't change this bottle")
              : (skipped?.error || t('analytics.edit.notSaved', 'Not saved'));
            refuse(k, error);
          }
        }
      }
    }
  }, [apiFetch, patchCell, refuse, t]);

  const flushNow = useCallback(async () => {
    if (inFlightRef.current) await inFlightRef.current;
    const p = sendQueued();
    inFlightRef.current = p;
    await p;
    if (inFlightRef.current === p) inFlightRef.current = null;
  }, [sendQueued]);
  flushNowRef.current = flushNow;

  const schedule = useCallback(() => {
    const tm = timersRef.current;
    if (tm.retry) return; // a retry is already on its way and takes the new changes along
    clearTimeout(tm.quiet);
    tm.quiet = setTimeout(() => { flushNow(); }, QUIET_MS);
    if (!tm.max) tm.max = setTimeout(() => { flushNow(); }, MAX_WAIT_MS);
  }, [flushNow]);

  const queue = useCallback((id, col, value) => {
    const key = cellKey(id, col);
    const rev = (revRef.current.get(key) || 0) + 1;
    revRef.current.set(key, rev);
    const q = queueRef.current.get(id) || { fields: {}, keys: {} };
    q.fields[EDITABLE_COLUMNS[col].field] = value;
    q.keys[key] = rev;
    queueRef.current.set(id, q);
  }, []);

  /** The value a cell shows: this session's, else the row's. */
  const rowValue = useCallback((row, col) => {
    const c = cellsRef.current[cellKey(row.id, col)];
    return c && 'value' in c ? c.value : row.values[col];
  }, []);

  /** The currency a price cell is in: the bottle's own (an import stores the one picked for it), else the member's. */
  const priceCurrency = useCallback((row) => rowValue(row, 'purchase.currency') || preferredCurrency || '', [rowValue, preferredCurrency]);

  const setDraft = useCallback((id, col, text) => patchCell(cellKey(id, col), { draft: text }), [patchCell]);

  // Drop what is typed but not queued; a refusal shown on the cell goes with it.
  const dropDraft = useCallback((key) => {
    refusedRef.current.delete(key);
    setCells((prev) => {
      const c = prev[key];
      if (!c) return prev;
      const { draft, ...rest } = c;
      return { ...prev, [key]: rest.status === 'error' ? { ...rest, status: undefined, error: null } : rest };
    });
  }, []);

  /** Escape: take back what was typed in the cell since its last saved or queued value. */
  const revert = useCallback((id, col) => dropDraft(cellKey(id, col)), [dropDraft]);

  /** Leaving a cell (or picking a currency): check what was typed and queue it. */
  const commit = useCallback((row, col, text) => {
    const key = cellKey(row.id, col);
    const parsed = parseCellInput(col, text, t);
    if (!parsed.ok) {
      refusedRef.current.add(key);
      patchCell(key, { draft: text, status: 'error', error: parsed.error });
      return;
    }
    const before = rowValue(row, col);
    if (sameValue(before, parsed.value)) { dropDraft(key); return; }
    // A price on a bottle with no currency at all is in the one the cell showed.
    if (col === 'purchase.price' && !isEmpty(parsed.value) && isEmpty(rowValue(row, 'purchase.currency')) && preferredCurrency) {
      queue(row.id, 'purchase.currency', preferredCurrency);
      patchCell(cellKey(row.id, 'purchase.currency'), { value: preferredCurrency, prevValue: null, status: 'pending', error: null });
    }
    queue(row.id, col, parsed.value);
    refusedRef.current.delete(key);
    setCells((prev) => ({ ...prev, [key]: { value: parsed.value, prevValue: before ?? null, status: 'pending', error: null } }));
    schedule();
  }, [t, rowValue, preferredCurrency, queue, patchCell, dropDraft, schedule]);

  /**
   * End of edit mode: save what is waiting now. Resolves true when nothing
   * is left unsaved — or when the member chose to drop the cells the server
   * refused — and the table may leave edit mode and reload.
   */
  const finish = useCallback(async () => {
    await flushNow();
    if (queueRef.current.size) return false; // the server could not be reached: keep editing, keep the changes
    const refused = refusedRef.current.size;
    if (refused && !window.confirm(t('analytics.edit.dropRefused', '{{count}} changes could not be saved. Leave edit mode without them?', { count: refused }))) {
      return false;
    }
    clearTimers();
    setCells({});
    revRef.current = new Map();
    refusedRef.current = new Set();
    setRetrying(false);
    return true;
  }, [flushNow, t]);

  // Leaving the page mid-batch: send what is waiting, and let the browser
  // warn before a reload or a closed tab drops it.
  useEffect(() => {
    const warn = (e) => {
      if (!queueRef.current.size && !inFlightRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      if (queueRef.current.size) flushNowRef.current?.();
      clearTimers();
    };
  }, []);

  const all = Object.values(cells);
  const summary = {
    waiting: all.filter((c) => c.status === 'pending' || c.status === 'saving').length,
    refused: all.filter((c) => c.status === 'error').length,
    saved: all.filter((c) => c.status === 'saved').length,
    retrying,
  };

  return { cells, cellKey, rowValue, priceCurrency, setDraft, revert, commit, finish, summary };
}

/**
 * One editable cell. Tab and Shift+Tab move along the row (the browser's
 * own focus order); Enter and Shift+Enter, ↓ and ↑ move down and up the
 * column; Escape takes back what was typed in the cell.
 */
export function EditableCell({ edit, row, col, rowIndex, colIndex, label, t }) {
  const key = edit.cellKey(row.id, col);
  const cell = edit.cells[key] || {};
  const kind = EDITABLE_COLUMNS[col].kind;
  const shown = 'draft' in cell ? cell.draft : editText(col, edit.rowValue(row, col));

  const moveTo = (el, dRow) => {
    const table = el.closest('table');
    const next = table?.querySelector(`[data-edit-row="${rowIndex + dRow}"][data-edit-col="${colIndex}"]`);
    if (next) next.focus();
    else if (kind !== 'currency') edit.commit(row, col, el.value); // the last row: save, stay put
  };

  const onKeyDown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); moveTo(e.currentTarget, e.shiftKey ? -1 : 1); return; }
    if (kind !== 'currency' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      moveTo(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      edit.revert(row.id, col);
      const el = e.currentTarget;
      if (kind !== 'currency') setTimeout(() => el.select?.(), 0);
    }
  };

  const status = cell.status ? ` at-edit-${cell.status}` : '';
  const common = {
    'data-edit-row': rowIndex,
    'data-edit-col': colIndex,
    'aria-label': t('analytics.edit.cellLabel', '{{column}}, row {{row}}', { column: label, row: rowIndex + 1 }),
    'aria-invalid': cell.status === 'error' ? true : undefined,
    onKeyDown,
  };

  return (
    <span className={`at-edit-cell${status}`}>
      {kind === 'currency' ? (
        <select
          {...common}
          className="at-edit-input"
          value={editText(col, edit.rowValue(row, col))}
          onChange={(e) => edit.commit(row, col, e.target.value)}
        >
          {!edit.rowValue(row, col) && <option value="">—</option>}
          {[...new Set([...CURRENCIES, edit.rowValue(row, col)].filter(Boolean))].map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      ) : (
        <span className="at-edit-field">
          <input
            {...common}
            className="at-edit-input"
            type="text"
            inputMode={kind === 'price' ? 'decimal' : 'text'}
            autoComplete="off"
            value={shown}
            onFocus={(e) => e.target.select()}
            onChange={(e) => edit.setDraft(row.id, col, e.target.value)}
            onBlur={(e) => edit.commit(row, col, e.target.value)}
          />
          {kind === 'price' && <span className="at-edit-suffix">{edit.priceCurrency(row)}</span>}
        </span>
      )}
      {cell.status === 'error' && cell.error && <span className="at-edit-message" role="alert">{cell.error}</span>}
    </span>
  );
}

/** The line above the table in edit mode: how to move, and where the saving stands. */
export function EditStatus({ summary, hasEditableColumn, t }) {
  let state;
  if (summary.retrying) state = t('analytics.edit.retrying', 'Could not reach the server. Your changes are kept and will be saved when it answers.');
  else if (summary.waiting) state = t('analytics.edit.waiting', '{{count}} changes waiting to be saved…', { count: summary.waiting });
  else if (summary.refused) state = t('analytics.edit.refused', '{{count}} changes could not be saved: see the cells marked in red.', { count: summary.refused });
  else if (summary.saved) state = t('analytics.edit.allSaved', 'All changes saved.');
  return (
    <div className="at-edit-status" role="status">
      <span>
        {hasEditableColumn
          ? t('analytics.edit.hint', 'Tab moves along the row, Enter moves down, Esc takes back a cell. Changes save on their own.')
          : t('analytics.edit.noColumns', 'Add the Vintage, Price or Currency column to edit it here.')}
      </span>
      {state && <span className={`at-edit-state${summary.retrying || (summary.refused && !summary.waiting) ? ' at-edit-state-warn' : ''}`}>{state}</span>}
    </div>
  );
}
