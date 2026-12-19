import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getAnalyticsCatalogue, runAnalyticsQuery } from '../api/analytics';
import { listCellars } from '../api/cellars';
import { csvEscape } from '../utils/importReport';
import downloadBlob from '../utils/downloadBlob';
import AnalyticsCharts from './AnalyticsCharts';
import { EDITABLE_COLUMNS, columnsForEditing, useTableEdits, EditableCell, EditStatus } from './AnalyticsTableEdit';
import { ANALYTICS_PRESETS } from '../utils/analyticsPresets';
import { humanMeasureLabel } from '../utils/analyticsLabels';
import {
  isRatingField, ratingMeasureField, viewerRatingScale, ratingSuffix, formatRatingCell, ratingFieldLabel,
} from '../utils/analyticsRatings';
import {
  listDashboards, createDashboard, updateDashboard,
  listViews, saveView, updateView, deleteView, starPreset,
} from '../api/analytics';
import { useFeature } from '../utils/featureFlags';
import Icon from './Icon';
import { Star } from 'lucide-react';
import './AnalyticsTable.css';
import { DOT } from '../utils/dot';

/**
 * The self-service analytics table — the Table tab of the Dashboard page.
 * Columns come from the field catalogue (including the user's own typed
 * personal keys and the public registry vocabulary), filters and sorting run
 * server-side through /api/analytics/query, and the CSV export is exactly the
 * current query.
 *
 * The scope pill is a design requirement, not decoration: whether consumed
 * bottles count changes nearly every number, so the active scope must be
 * visible at all times, never applied invisibly.
 */

const DEFAULT_COLUMNS = ['wine.producer', 'wine.name', 'bottle.vintage', 'wine.region', 'purchase.price', 'bottle.status'];
const PAGE_SIZE = 50;
const CSV_MAX_ROWS = 10000;

const loadStoredColumns = () => {
  try {
    const raw = localStorage.getItem('cellarion_analytics_columns');
    const arr = raw ? JSON.parse(raw) : null;
    return Array.isArray(arr) && arr.length ? arr : DEFAULT_COLUMNS;
  } catch {
    return DEFAULT_COLUMNS;
  }
};

const OP_LABELS = {
  eq: '=', neq: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤',
  between: 'between', contains: 'contains', in: 'is one of',
};

// `ratingScale` = the scale the response's ratings are in (the viewer's own).
function formatValue(v, field, ratingScale = '5') {
  if (v === null || v === undefined || v === '') return '—';
  if (field && isRatingField(field.key) && typeof v === 'number') return formatRatingCell(v, ratingScale);
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (field && field.unit && field.unit !== 'currency' && typeof v === 'number') return `${v} ${field.unit}`;
  return String(v);
}

function FilterValueInput({ field, op, value, onChange }) {
  if (op === 'between') {
    const pair = Array.isArray(value) ? value : ['', ''];
    const set = (i, v) => { const next = [...pair]; next[i] = v; onChange(next); };
    const type = field.type === 'date' ? 'date' : 'number';
    return (
      <span className="at-between">
        <input type={type} value={pair[0]} onChange={(e) => set(0, e.target.value)} />
        <span>–</span>
        <input type={type} value={pair[1]} onChange={(e) => set(1, e.target.value)} />
      </span>
    );
  }
  if (field.type === 'enum') {
    if (op === 'in') {
      const arr = Array.isArray(value) ? value : [];
      const toggle = (opt) => onChange(arr.includes(opt) ? arr.filter((x) => x !== opt) : [...arr, opt]);
      return (
        <span className="at-enum-multi">
          {(field.enumOptions || []).map((opt) => (
            <label key={opt}><input type="checkbox" checked={arr.includes(opt)} onChange={() => toggle(opt)} />{opt}</label>
          ))}
        </span>
      );
    }
    return (
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="" disabled>…</option>
        {(field.enumOptions || []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
      </select>
    );
  }
  if (field.type === 'boolean') {
    return (
      <select value={value === true ? 'true' : value === false ? 'false' : ''} onChange={(e) => onChange(e.target.value === 'true')}>
        <option value="" disabled>…</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  }
  const inputType = field.type === 'date' ? 'date' : (field.type === 'integer' || field.type === 'decimal') ? 'number' : 'text';
  return <input type={inputType} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
}

export default function AnalyticsTable({ cellarId }) {
  const { t } = useTranslation();
  const { apiFetch, user } = useAuth();
  // Ratings come back in the viewer's own scale (Settings), not always stars.
  const ratingScale = viewerRatingScale(user);

  const [catalogue, setCatalogue] = useState([]);
  const [cellars, setCellars] = useState([]);
  const [columns, setColumns] = useState(loadStoredColumns);
  const [filters, setFilters] = useState([]);          // applied
  const [draftFilters, setDraftFilters] = useState([]); // being edited
  const [sort, setSort] = useState(null);
  const [scopeCellars, setScopeCellars] = useState(() => (cellarId ? [cellarId] : 'all'));
  const [bottleScope, setBottleScope] = useState('active');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  // Grouped mode: when on, the table pivots — 1-2 dimensions, count always
  // as the first measure, up to two more picked from measure-capable fields.
  // Off = the flat rows table.
  const [grouping, setGrouping] = useState({ on: false, dim1: 'wine.type', dim2: '', measures: [] });
  // How the grouped result renders — the table stays the default.
  const [chartType, setChartType] = useState('table'); // 'table' | 'bar' | 'donut' | 'line'
  const [chartMeasure, setChartMeasure] = useState(0);
  // Saved views + preset stars: the Views menu leads with the user's starred
  // set; own views are applied exactly like presets.
  const [views, setViews] = useState({ own: [], starredPresets: [] });
  const [viewsOpen, setViewsOpen] = useState(false);
  const [dashboards, setDashboards] = useState([]);
  const [pinOpen, setPinOpen] = useState(false);
  const [pinTitle, setPinTitle] = useState('');
  const [pinDash, setPinDash] = useState('');
  const [pinBoardName, setPinBoardName] = useState('');
  const queryRef = useRef(0);
  // Edit mode (components/AnalyticsTableEdit): Vintage, Price and Currency
  // typed in place. Leaving it reloads the rows (reloadKey), which stay put
  // while it is on.
  // The Edit button is behind the 'tableEdit' flag (config/featureFlags).
  const canEdit = useFeature('tableEdit');
  const [editing, setEditing] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const edit = useTableEdits({ apiFetch, t, preferredCurrency: user?.preferences?.currency || '' });

  const byKey = useMemo(() => new Map(catalogue.map((f) => [f.key, f])), [catalogue]);
  const domains = useMemo(() => {
    const order = ['wine', 'inventory', 'purchase', 'rating', 'consumption', 'open', 'maturity', 'personal', 'registry'];
    const grouped = new Map();
    for (const f of catalogue) {
      if (!grouped.has(f.domain)) grouped.set(f.domain, []);
      grouped.get(f.domain).push(f);
    }
    return [...grouped.entries()].sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  }, [catalogue]);

  // Follow in-place navigation between cellars: the component
  // stays mounted when only the route param changes, so the scope must track
  // the prop or the table keeps showing the previous cellar's bottles under
  // the new cellar's header.
  useEffect(() => {
    setScopeCellars(cellarId ? [cellarId] : 'all');
    setOffset(0);
  }, [cellarId]);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [catRes, celRes, viewRes, dashRes] = await Promise.all([
          getAnalyticsCatalogue(apiFetch), listCellars(apiFetch), listViews(apiFetch), listDashboards(apiFetch),
        ]);
        if (!live) return;
        if (catRes.ok) {
          // A rating column shows the viewer's scale, so its name drops "(stars)".
          const fields = (await catRes.json()).fields || [];
          setCatalogue(fields.map((f) => (isRatingField(f.key) ? { ...f, label: ratingFieldLabel(f.label) } : f)));
        }
        if (celRes.ok) {
          const body = await celRes.json();
          setCellars(Array.isArray(body) ? body : body.cellars || []);
        }
        if (viewRes.ok) {
          const body = await viewRes.json();
          setViews({ own: body.views || [], starredPresets: body.starredPresets || [] });
        }
        if (dashRes.ok) setDashboards((await dashRes.json()).dashboards || []);
      } catch { /* the query error path reports */ }
    })();
    return () => { live = false; };
  }, [apiFetch]);

  const query = useMemo(() => {
    if (grouping.on) {
      return {
        mode: 'grouped',
        scope: { cellars: scopeCellars, bottles: bottleScope },
        filters: filters.length ? filters : undefined,
        dimensions: grouping.dim1 ? [grouping.dim1, ...(grouping.dim2 ? [grouping.dim2] : [])] : [],
        measures: [{ field: '*', agg: 'count' }, ...grouping.measures.filter((m) => m.field && m.agg)],
      };
    }
    return {
      scope: { cellars: scopeCellars, bottles: bottleScope },
      columns,
      filters: filters.length ? filters : undefined,
      sort: sort || undefined,
      limit: PAGE_SIZE,
      offset,
    };
  }, [scopeCellars, bottleScope, columns, filters, sort, offset, grouping]);

  useEffect(() => {
    let live = true;
    const seq = ++queryRef.current;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const sent = editing && query.mode !== 'grouped' ? { ...query, columns: columnsForEditing(query.columns) } : query;
        const res = await runAnalyticsQuery(apiFetch, { ...sent, ratingScale });
        if (!live || seq !== queryRef.current) return;
        const body = await res.json();
        if (!res.ok) { setError(body.error || 'Query failed'); setData(null); }
        else setData(body);
      } catch {
        if (live && seq === queryRef.current) setError(t('analytics.networkError', 'Could not reach the server'));
      } finally {
        if (live && seq === queryRef.current) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, [apiFetch, query, ratingScale, t, editing, reloadKey]);

  // Leaving edit mode saves what is waiting first; it stays on while
  // something could not be saved (the status line says why).
  const stopEditing = async () => {
    if (!(await edit.finish())) return false;
    setEditing(false);
    setReloadKey((k) => k + 1);
    return true;
  };

  const toggleColumn = (key) => {
    setColumns((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
      if (!next.length) return prev; // never zero columns
      try { localStorage.setItem('cellarion_analytics_columns', JSON.stringify(next)); } catch {}
      return next;
    });
    setOffset(0);
  };

  const headerSort = (field) => {
    if (!field.sortable) return;
    setSort((prev) => {
      if (prev && prev.field === field.key) {
        return prev.dir === 'asc' ? { field: field.key, dir: 'desc' } : null;
      }
      return { field: field.key, dir: 'asc' };
    });
    setOffset(0);
  };

  // A preset is one click that sets the WHOLE table state — scope, filters,
  // grouping, chart, columns, sort. Everything it does is visible in the
  // controls afterwards, so a preset is a starting point, never a black box.
  const applyPreset = (key) => {
    const preset = ANALYTICS_PRESETS.find((p) => p.key === key);
    if (!preset) return;
    const s = preset.build();
    setBottleScope(s.bottleScope || 'active');
    setGrouping(s.grouping || { on: false, dim1: 'wine.type', dim2: '', measures: [] });
    setChartType(s.chartType || 'table');
    setChartMeasure(s.chartType && s.grouping?.measures?.length ? 1 : 0);
    setFilters(s.filters || []);
    setDraftFilters(s.filters || []);
    if (s.columns) setColumns(s.columns);
    setSort(s.sort || null);
    setOffset(0);
    setViewsOpen(false);
  };

  // A saved view stores the exact query body — unpack it back into the
  // controls, same visibility promise as presets.
  const applySavedView = (v) => {
    const q = v.query || {};
    setBottleScope(q.scope?.bottles || 'active');
    if (q.scope?.cellars) setScopeCellars(q.scope.cellars);
    setFilters(q.filters || []);
    setDraftFilters(q.filters || []);
    if (q.mode === 'grouped') {
      setGrouping({
        on: true,
        dim1: q.dimensions?.[0] || 'wine.type',
        dim2: q.dimensions?.[1] || '',
        measures: (q.measures || []).filter((m) => m.field !== '*'),
      });
      setChartType(v.viz && v.viz !== 'kpi' ? v.viz : 'table');
      setChartMeasure((q.measures || []).length > 1 ? 1 : 0);
    } else {
      setGrouping({ on: false, dim1: 'wine.type', dim2: '', measures: [] });
      setChartType('table');
      if (q.columns) setColumns(q.columns);
      setSort(q.sort || null);
    }
    setOffset(0);
    setViewsOpen(false);
  };

  const saveCurrentView = async () => {
    const name = window.prompt(t('analytics.saveViewPrompt', 'Name this view:'), '');
    if (!name || !name.trim()) return;
    try {
      const res = await saveView(apiFetch, {
        name: name.trim(),
        viz: grouping.on ? chartType : 'table',
        query: widgetQuery(), // page position never belongs in a saved view
      });
      const body = await res.json();
      if (!res.ok) setError(body.error || t('analytics.saveFailed', 'Could not save'));
      else setViews((v) => ({ ...v, own: [...v.own, body.view] }));
    } catch {
      setError(t('analytics.saveFailed', 'Could not save'));
    }
  };

  const toggleOwnStar = async (view) => {
    const res = await updateView(apiFetch, view.id, { starred: !view.starred }).catch(() => null);
    if (res && res.ok) {
      setViews((v) => ({ ...v, own: v.own.map((x) => (x.id === view.id ? { ...x, starred: !view.starred } : x)) }));
    }
  };

  const togglePresetStar = async (key) => {
    const res = await starPreset(apiFetch, key).catch(() => null);
    if (res && res.ok) {
      const body = await res.json();
      setViews((v) => ({
        ...v,
        starredPresets: body.starred
          ? [...v.starredPresets, key]
          : v.starredPresets.filter((k) => k !== key),
      }));
    }
  };

  const removeOwnView = async (view) => {
    // A deleted view cannot be recovered, so one misclick must not do it.
    if (!window.confirm(t('analytics.deleteViewConfirm', 'Delete the view "{{name}}"?', { name: view.name }))) return;
    const res = await deleteView(apiFetch, view.id).catch(() => null);
    if (res && res.ok) setViews((v) => ({ ...v, own: v.own.filter((x) => x.id !== view.id) }));
  };

  // The stored widget query must not carry the table's PAGE position: a
  // pinned list would open on the dashboard mid-list, or falsely empty.
  const widgetQuery = () => {
    const { limit, offset, ...rest } = query;
    return rest;
  };

  const pinToDashboard = async () => {
    const title = pinTitle.trim().slice(0, 80);
    if (!title) return;
    // Viz stays honest: a grouped view looked at as a table pins as a
    // table widget; nothing is coerced to bars.
    const widget = { title, viz: grouping.on ? chartType : 'table', size: 'half', query: widgetQuery() };
    try {
      // Fresh dashboard list FIRST: pinning onto a mount-time
      // snapshot replaced the whole widgets array and silently deleted
      // anything another tab had added since.
      const dashRes = await listDashboards(apiFetch);
      const fresh = dashRes.ok ? ((await dashRes.json()).dashboards || []) : dashboards;
      setDashboards(fresh);
      let res;
      if (pinDash && pinDash !== '__new' && fresh.some((d) => d.id === pinDash)) {
        const target = fresh.find((d) => d.id === pinDash);
        res = await updateDashboard(apiFetch, pinDash, { widgets: [...(target.widgets || []), widget] });
      } else {
        // New board with a USER-EDITABLE name (the hardcoded
        // 'My cellar' 409'd forever once such a board existed — now a
        // collision is an error the user can fix by typing another name).
        const name = pinBoardName.trim().slice(0, 60) || t('analytics.defaultBoardName', 'My cellar');
        res = await createDashboard(apiFetch, name, [widget]);
      }
      const body = await res.json();
      if (!res.ok) setError(body.error || t('analytics.saveFailed', 'Could not save'));
      else {
        const after = await listDashboards(apiFetch);
        if (after.ok) setDashboards((await after.json()).dashboards || []);
        setPinOpen(false);
        setPinTitle('');
        setError(null);
      }
    } catch {
      setError(t('analytics.saveFailed', 'Could not save'));
    }
  };

  // A rating filter remembers the scale its value is typed in (the viewer's).
  const newFilter = (f) => ({ field: f.key, op: f.ops[0], value: '', ...(isRatingField(f.key) ? { scale: ratingScale } : {}) });
  const addDraftFilter = () => {
    const first = catalogue.find((f) => f.filterable);
    if (!first) return;
    setDraftFilters((prev) => [...prev, newFilter(first)]);
  };
  const applyFilters = () => {
    const ready = draftFilters.filter((f) => f.value !== '' && f.value !== undefined && f.value !== null
      && !(Array.isArray(f.value) && (!f.value.length || f.value.some((v) => v === ''))));
    setFilters(ready);
    setOffset(0);
  };
  const clearFilters = () => { setDraftFilters([]); setFilters([]); setOffset(0); };

  const exportCsv = useCallback(async () => {
    setExporting(true);
    try {
      let csv;
      if (query.mode === 'grouped') {
        // Grouped exports are one bounded response — the current buckets.
        const res = await runAnalyticsQuery(apiFetch, { ...query, ratingScale });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || 'export failed');
        const header = [
          ...body.dimensionKeys.map((k) => csvEscape(byKey.get(k)?.label || k)),
          // A rating measure's numbers are in the viewer's scale: the header says which.
          ...body.measureLabels.map((l) => csvEscape(ratingMeasureField(l) ? `${l} (${ratingSuffix(body.ratingScale || ratingScale)})` : l)),
        ].join(',');
        const lines = body.buckets.map((b) => [
          ...b.dimensions.map((d) => csvEscape(d ?? '')),
          ...b.measures.map((m) => csvEscape(m ?? '')),
        ].join(','));
        csv = header + '\n' + lines.join('\n');
      } else {
        const rows = [];
        let at = 0;
        let total = Infinity;
        while (at < Math.min(total, CSV_MAX_ROWS)) {
          const res = await runAnalyticsQuery(apiFetch, { ...query, ratingScale, limit: 200, offset: at });
          const body = await res.json();
          if (!res.ok) throw new Error(body.error || 'export failed');
          total = body.total;
          rows.push(...body.rows);
          if (!body.rows.length) break;
          at += body.rows.length;
        }
        // A rating column's numbers are in the viewer's scale: the header says which.
        const header = columns.map((k) => csvEscape((byKey.get(k)?.label || k) + (isRatingField(k) ? ` (${ratingSuffix(ratingScale)})` : ''))).join(',');
        const lines = rows.map((r) => columns.map((k) => {
          const v = r.values[k];
          return csvEscape(Array.isArray(v) ? v.join('; ') : v ?? '');
        }).join(','));
        const truncated = total > CSV_MAX_ROWS ? `\n"— truncated at ${CSV_MAX_ROWS} of ${total} rows"` : '';
        csv = header + '\n' + lines.join('\n') + truncated;
      }
      // UTF-8 BOM so Excel opens Swedish/French characters correctly.
      downloadBlob('﻿' + csv, 'cellarion-analytics.csv', 'text/csv;charset=utf-8');
    } catch {
      setError(t('analytics.exportFailed', 'Export failed — try again'));
    } finally {
      setExporting(false);
    }
  }, [apiFetch, query, ratingScale, columns, byKey, t]);

  const scopeNames = data?.scope?.cellars?.map((c) => c.name) || [];
  const shownColumns = columns.filter((k) => byKey.has(k));
  const editableShown = shownColumns.filter((k) => EDITABLE_COLUMNS[k]);

  return (
    <div className="analytics-table">
      {/* Scope pill + toolbar — the scope is ALWAYS visible */}
      <div className="at-toolbar">
        <div className="at-scope">
          <button className="chip at-chip" onClick={() => setScopeOpen((o) => !o)} aria-expanded={scopeOpen}>
            {t(`analytics.scope.${bottleScope}`, bottleScope === 'active' ? 'Active bottles' : bottleScope === 'consumed' ? 'Consumed bottles' : 'All bottles')}
            {DOT}
            {scopeNames.length ? scopeNames.join(', ') : t('analytics.scope.allCellars', 'All cellars')}
          </button>
          {scopeOpen && (
            <div className="at-popover">
              <div className="at-popover-section">
                <strong>{t('analytics.scope.bottlesTitle', 'Bottles')}</strong>
                {['active', 'consumed', 'all'].map((s) => (
                  <label key={s}>
                    <input type="radio" name="at-bottle-scope" checked={bottleScope === s} onChange={() => { setBottleScope(s); setOffset(0); }} />
                    {t(`analytics.scope.${s}`, s)}
                  </label>
                ))}
              </div>
              <div className="at-popover-section">
                <strong>{t('analytics.scope.cellarsTitle', 'Cellars')}</strong>
                <label>
                  <input
                    type="checkbox"
                    checked={scopeCellars === 'all'}
                    onChange={() => { setScopeCellars('all'); setOffset(0); }}
                  />
                  {t('analytics.scope.allCellars', 'All cellars')}
                </label>
                {cellars.map((c) => {
                  const list = scopeCellars === 'all' ? [] : scopeCellars;
                  const on = list.includes(c._id);
                  return (
                    <label key={c._id}>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => {
                          const next = on ? list.filter((x) => x !== c._id) : [...list, c._id];
                          setScopeCellars(next.length ? next : 'all');
                          setOffset(0);
                        }}
                      />
                      {c.name}
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        <div className="at-actions">
          <div className="at-views">
            <button className="chip at-chip" onClick={() => setViewsOpen((o) => !o)} aria-expanded={viewsOpen}>
              {t('analytics.views', 'Views')}
            </button>
            {viewsOpen && (
              <div className="at-popover at-views-popover">
                {(views.own.some((v) => v.starred) || views.starredPresets.length > 0) && (
                  <div className="at-popover-section">
                    <strong><Icon icon={Star} size="sm" fill="currentColor" /> {t('analytics.starred', 'Starred')}</strong>
                    {views.own.filter((v) => v.starred).map((v) => (
                      <div key={v.id} className="at-view-row">
                        <button className="at-view-name" onClick={() => applySavedView(v)}>{v.name}</button>
                        <button className="at-star on" onClick={() => toggleOwnStar(v)} aria-label={t('analytics.unstar', 'Remove star')}><Icon icon={Star} size="sm" fill="currentColor" /></button>
                      </div>
                    ))}
                    {ANALYTICS_PRESETS.filter((p) => views.starredPresets.includes(p.key)).map((p) => (
                      <div key={p.key} className="at-view-row">
                        <button className="at-view-name" onClick={() => applyPreset(p.key)}>{t(`analytics.preset.${p.key}`, p.label)}</button>
                        <button className="at-star on" onClick={() => togglePresetStar(p.key)} aria-label={t('analytics.unstar', 'Remove star')}><Icon icon={Star} size="sm" fill="currentColor" /></button>
                      </div>
                    ))}
                  </div>
                )}
                {views.own.length > 0 && (
                  <div className="at-popover-section">
                    <strong>{t('analytics.myViews', 'My views')}</strong>
                    {views.own.map((v) => (
                      <div key={v.id} className="at-view-row">
                        <button className="at-view-name" onClick={() => applySavedView(v)}>{v.name}</button>
                        <button className={`at-star ${v.starred ? 'on' : ''}`} onClick={() => toggleOwnStar(v)} aria-label={t('analytics.star', 'Star')}><Icon icon={Star} size="sm" fill={v.starred ? 'currentColor' : 'none'} /></button>
                        <button className="at-x" onClick={() => removeOwnView(v)} aria-label={t('analytics.deleteView', 'Delete view')}>×</button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="at-popover-section">
                  <strong>{t('analytics.presets', 'Pre-built views')}</strong>
                  {ANALYTICS_PRESETS.map((p) => (
                    <div key={p.key} className="at-view-row">
                      <button className="at-view-name" onClick={() => applyPreset(p.key)}>{t(`analytics.preset.${p.key}`, p.label)}</button>
                      <button className={`at-star ${views.starredPresets.includes(p.key) ? 'on' : ''}`} onClick={() => togglePresetStar(p.key)} aria-label={t('analytics.star', 'Star')}>
                        <Icon icon={Star} size="sm" fill={views.starredPresets.includes(p.key) ? 'currentColor' : 'none'} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <button className="chip at-chip" onClick={saveCurrentView}>{t('analytics.saveView', 'Save view')}</button>
          <button
            className={`chip at-chip ${grouping.on ? 'at-apply' : ''}`}
            onClick={async () => {
              if (editing && !(await stopEditing())) return;
              setGrouping((g) => { if (!g.on && chartType === 'table') setChartType('bar'); return { ...g, on: !g.on }; });
            }}
            aria-pressed={grouping.on}
          >
            {t('analytics.summarize', 'Summarize')}
          </button>
          {!grouping.on && (
            <button className="chip at-chip" onClick={() => setPickerOpen((o) => !o)} aria-expanded={pickerOpen}>
              {t('analytics.columns', 'Columns')} ({shownColumns.length})
            </button>
          )}
          {!grouping.on && (canEdit || editing) && (
            <button
              className={`chip at-chip ${editing ? 'at-apply' : ''}`}
              onClick={() => (editing ? stopEditing() : setEditing(true))}
              aria-pressed={editing}
            >
              {editing ? t('analytics.edit.done', 'Done editing') : t('analytics.edit.start', 'Edit')}
            </button>
          )}
          <button className="chip at-chip" onClick={exportCsv} disabled={exporting || !data}>
            {exporting ? t('analytics.exporting', 'Exporting…') : t('analytics.exportCsv', 'Export CSV')}
          </button>
          <div className="at-pin">
            <button
              className="chip at-chip"
              onClick={() => {
                setPinTitle(grouping.on ? (byKey.get(grouping.dim1)?.label || '') : t('analytics.tableWidget', 'Bottle list'));
                setPinDash(dashboards[0]?.id || '__new');
                setPinBoardName(t('analytics.suggestedBoardName', 'Dashboard {{n}}', { n: dashboards.length + 1 }));
                setPinOpen((o) => !o);
              }}
              aria-expanded={pinOpen}
            >
              {t('analytics.addToDashboard', 'Add to dashboard')}
            </button>
            {pinOpen && (
              <div className="at-popover at-pin-popover">
                <div className="at-popover-section">
                  <strong>{t('analytics.widgetTitlePrompt', 'Name this dashboard widget:')}</strong>
                  <input value={pinTitle} onChange={(e) => setPinTitle(e.target.value)} maxLength={80} />
                  {dashboards.length > 0 && (
                    <select value={pinDash} onChange={(e) => setPinDash(e.target.value)}>
                      {dashboards.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                      <option value="__new">{t('analytics.newDashboardOption', '+ new dashboard')}</option>
                    </select>
                  )}
                  {(pinDash === '__new' || dashboards.length === 0) && (
                    <input
                      value={pinBoardName}
                      onChange={(e) => setPinBoardName(e.target.value)}
                      maxLength={60}
                      placeholder={t('analytics.newDashboardPrompt', 'Name the new dashboard:')}
                    />
                  )}
                  <button className="chip at-chip at-apply" onClick={pinToDashboard} disabled={!pinTitle.trim()}>
                    {t('analytics.pin', 'Pin it')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {grouping.on && (
        <div className="at-picker at-grouping">
          <div className="at-picker-domain">
            <strong>1 · {t('analytics.groupBy', 'Group by')}</strong>
            <select value={grouping.dim1} onChange={(e) => setGrouping((g) => ({ ...g, dim1: e.target.value }))}>
              {catalogue.filter((f) => f.groupable).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
            <select value={grouping.dim2} onChange={(e) => setGrouping((g) => ({ ...g, dim2: e.target.value }))}>
              <option value="">{t('analytics.noSecondDimension', '— no second dimension —')}</option>
              {catalogue.filter((f) => f.groupable && f.key !== grouping.dim1).map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
          </div>
          <div className="at-picker-domain">
            <strong>2 · {t('analytics.measures', 'Measures')}</strong>
            <span className="at-measure-fixed">{t('analytics.countAlways', 'Bottle count (always)')}</span>
            {[0, 1].map((i) => {
              const m = grouping.measures[i] || { field: '', agg: '' };
              const fieldDef = byKey.get(m.field);
              return (
                <span key={i} className="at-measure-row">
                  <select
                    value={m.field}
                    onChange={(e) => {
                      const f = byKey.get(e.target.value);
                      setGrouping((g) => {
                        const ms = [...g.measures];
                        ms[i] = e.target.value ? { field: e.target.value, agg: f?.aggregations?.[0] || 'avg' } : undefined;
                        return { ...g, measures: ms.filter(Boolean) };
                      });
                    }}
                  >
                    <option value="">{t('analytics.noMeasure', '— none —')}</option>
                    {catalogue.filter((f) => (f.aggregations || []).length).map((f) => (
                      <option key={f.key} value={f.key}>{f.label}</option>
                    ))}
                  </select>
                  {m.field && (
                    <select
                      value={m.agg}
                      onChange={(e) => setGrouping((g) => {
                        const ms = [...g.measures];
                        ms[i] = { ...ms[i], agg: e.target.value };
                        return { ...g, measures: ms };
                      })}
                    >
                      {(fieldDef?.aggregations || []).map((a) => <option key={a} value={a}>{a}</option>)}
                    </select>
                  )}
                </span>
              );
            })}
          </div>
          <div className="at-picker-domain">
            <strong>3 · {t('analytics.chart.section', 'Show as')}</strong>
            <div className="at-chart-picks">
              {['table', 'bar', 'donut', 'line'].map((ct) => {
                const disabled = (ct === 'donut' || ct === 'line') && !!grouping.dim2;
                return (
                  <button
                    key={ct}
                    className={`chip at-chip ${chartType === ct ? 'at-apply' : ''}`}
                    disabled={disabled}
                    title={disabled ? t('analytics.oneDimOnly', 'One dimension only') : undefined}
                    onClick={() => setChartType(ct)}
                  >
                    {t(`analytics.chart.${ct}`, ct === 'table' ? 'Table' : ct === 'bar' ? 'Bars' : ct === 'donut' ? 'Donut' : 'Line')}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {pickerOpen && (
        <div className="at-picker">
          {domains.map(([domain, fields]) => (
            <div key={domain} className="at-picker-domain">
              <strong>{t(`analytics.domain.${domain}`, domain)}</strong>
              {fields.map((f) => (
                <label key={f.key} title={f.type + (f.unit ? ` · ${f.unit}` : '')}>
                  <input type="checkbox" checked={columns.includes(f.key)} onChange={() => toggleColumn(f.key)} />
                  {f.label}
                </label>
              ))}
            </div>
          ))}
        </div>
      )}

      {/* Filter builder */}
      <div className="at-filters">
        {draftFilters.map((f, i) => {
          const field = byKey.get(f.field);
          if (!field) return null;
          return (
            <div key={i} className="at-filter-row">
              <select
                value={f.field}
                onChange={(e) => {
                  const nf = byKey.get(e.target.value);
                  setDraftFilters((prev) => prev.map((x, j) => (j === i ? newFilter(nf) : x)));
                }}
              >
                {catalogue.filter((c) => c.filterable).map((c) => (
                  <option key={c.key} value={c.key}>{c.label}</option>
                ))}
              </select>
              <select
                value={f.op}
                onChange={(e) => setDraftFilters((prev) => prev.map((x, j) => (j === i ? { ...x, op: e.target.value, value: '' } : x)))}
              >
                {field.ops.map((op) => <option key={op} value={op}>{OP_LABELS[op] || op}</option>)}
              </select>
              <FilterValueInput
                field={field}
                op={f.op}
                value={f.value}
                onChange={(v) => setDraftFilters((prev) => prev.map((x, j) => (j === i ? { ...x, value: v } : x)))}
              />
              {isRatingField(f.field) && <span className="at-unit">{ratingSuffix(f.scale || '5')}</span>}
              <button className="at-x" onClick={() => setDraftFilters((prev) => prev.filter((_, j) => j !== i))} aria-label={t('analytics.removeFilter', 'Remove filter')}>×</button>
            </div>
          );
        })}
        <div className="at-filter-actions">
          <button className="chip at-chip" onClick={addDraftFilter}>{t('analytics.addFilter', '+ Filter')}</button>
          {draftFilters.length > 0 && (
            <>
              <button className="chip at-chip at-apply" onClick={applyFilters}>{t('analytics.apply', 'Apply')}</button>
              <button className="chip at-chip" onClick={clearFilters}>{t('analytics.clear', 'Clear')}</button>
            </>
          )}
          {filters.length > 0 && draftFilters.length === 0 && (
            <button className="chip at-chip" onClick={clearFilters}>{t('analytics.clearApplied', 'Clear filters')}</button>
          )}
        </div>
      </div>

      {error && <div className="at-error">{error}</div>}

      {data?.mode === 'grouped' ? (
        <>
          {chartType !== 'table' && data.measureLabels.length > 1 && (
            <div className="at-chart-toolbar">
              <span className="at-measure-fixed">{t('analytics.chartMeasure', 'Chart shows:')}</span>
              <select value={chartMeasure} onChange={(e) => setChartMeasure(Number(e.target.value))}>
                {data.measureLabels.map((l, i) => (
                  <option key={l} value={i}>{humanMeasureLabel(l, byKey, t)}</option>
                ))}
              </select>
            </div>
          )}
          {chartType !== 'table' && data.buckets.length > 0 && (
            <AnalyticsCharts data={data} chartType={chartType} measureIndex={chartMeasure} />
          )}
          {data.currency && (
            <div className="at-note">
              {t('analytics.currencyNote', 'Monetary values converted to {{code}}', { code: data.currency.target })}
              {data.currency.unconvertibleRows > 0 && ' — ' + t('analytics.unconvertible', '{{count}} rows had no exchange rate and are excluded', { count: data.currency.unconvertibleRows })}
              {!data.currency.ratesAvailable && ' — ' + t('analytics.noRates', 'no exchange rates available; monetary measures are empty')}
            </div>
          )}
          {data.capped && (
            <div className="at-note">{t('analytics.bucketsCapped', 'Showing the top {{n}} groups — narrow the scope or filters for the rest', { n: data.capped.at })}</div>
          )}
          {chartType === 'table' && (
            <div className="at-scroll">
              <table>
                <thead>
                  <tr>
                    {data.dimensionKeys.map((k) => (
                      <th key={k}>{byKey.get(k)?.label || k}</th>
                    ))}
                    {data.measureLabels.map((l) => <th key={l}>{humanMeasureLabel(l, byKey, t)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {data.buckets.map((b, i) => (
                    <tr key={i}>
                      {b.dimensions.map((d, j) => (
                        <td key={j} data-label={byKey.get(data.dimensionKeys[j])?.label}>{formatValue(d, byKey.get(data.dimensionKeys[j]), data.ratingScale)}</td>
                      ))}
                      {b.measures.map((m, j) => (
                        <td key={`m${j}`} data-label={data.measureLabels[j]}>
                          {m === null || m === undefined ? '—'
                            : typeof m === 'number' && ratingMeasureField(data.measureLabels[j]) ? formatRatingCell(m, data.ratingScale || '5')
                            : typeof m === 'number' ? Math.round(m * 100) / 100 : String(m)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {loading && <div className="at-loading">{t('analytics.loading', 'Loading…')}</div>}
              {!loading && !data.buckets.length && (
                <div className="at-empty">{t('analytics.empty', 'No bottles match this scope and these filters.')}</div>
              )}
            </div>
          )}
          {chartType !== 'table' && !data.buckets.length && !loading && (
            <div className="at-empty">{t('analytics.empty', 'No bottles match this scope and these filters.')}</div>
          )}
        </>
      ) : (
        <>
          {editing && (
            <EditStatus summary={edit.summary} hasEditableColumn={editableShown.length > 0} t={t} />
          )}
          <div className="at-scroll">
            <table className={editing ? 'at-editing' : undefined}>
              <thead>
                <tr>
                  {shownColumns.map((k) => {
                    const f = byKey.get(k);
                    const sorted = sort && sort.field === k;
                    return (
                      <th
                        key={k}
                        className={f.sortable ? 'at-sortable' : ''}
                        onClick={() => headerSort(f)}
                        title={f.sortable ? t('analytics.sortHint', 'Click to sort') : t('analytics.notSortable', 'Not sortable')}
                      >
                        {f.label}{f.unit && f.unit !== 'currency' ? ` (${f.unit})` : ''}
                        {sorted ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {(data?.rows || []).map((r, rowIndex) => (
                  <tr key={r.id}>
                    {shownColumns.map((k) => (
                      <td key={k} data-label={byKey.get(k)?.label}>
                        {editing && EDITABLE_COLUMNS[k] ? (
                          <EditableCell
                            edit={edit} row={r} col={k} rowIndex={rowIndex}
                            colIndex={editableShown.indexOf(k)} label={byKey.get(k)?.label || k} t={t}
                          />
                        ) : formatValue(r.values[k], byKey.get(k), data.ratingScale)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {loading && <div className="at-loading">{t('analytics.loading', 'Loading…')}</div>}
            {!loading && data && !(data.rows || []).length && (
              <div className="at-empty">
                {filters.length > 0 ? (
                  <>
                    {t('analytics.emptyFiltered', 'No bottles match these filters.')}{' '}
                    <button className="chip at-chip" onClick={clearFilters}>{t('analytics.clearApplied', 'Clear filters')}</button>
                  </>
                ) : bottleScope === 'consumed' ? (
                  t('analytics.emptyConsumed', 'No consumed bottles in this scope — the history view fills as you drink.')
                ) : (
                  t('analytics.empty', 'No bottles match this scope and these filters.')
                )}
              </div>
            )}
          </div>

          {data && data.mode !== 'grouped' && (
            <div className="at-pager">
              <button className="chip at-chip" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                {t('analytics.prev', '‹ Previous')}
              </button>
              <span>
                {t('analytics.pageInfo', '{{from}}–{{to}} of {{total}}', {
                  from: data.total === 0 ? 0 : offset + 1,
                  to: offset + (data.rows?.length || 0),
                  total: data.total,
                })}
              </span>
              <button className="chip at-chip" disabled={offset + PAGE_SIZE >= data.total} onClick={() => setOffset(offset + PAGE_SIZE)}>
                {t('analytics.next', 'Next ›')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
