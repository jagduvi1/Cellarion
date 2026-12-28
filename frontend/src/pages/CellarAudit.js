import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../contexts/AuthContext';
import { getCellar, getCellarAudit } from '../api/cellars';
import './CellarAudit.css';
import { backLabel } from '../utils/backLabel';
import { formatVintage } from '../utils/vintage';
import { CONSUMED_LABEL_KEYS } from '../components/BottleJourney';
import { formatDate, formatDateTime } from '../utils/appLocale';
import { DOT } from '../utils/dot';
import Icon from '../components/Icon';
import { ArchiveRestore, ArrowRightLeft, ChevronLeft, ClipboardList, Droplet, FileInput, Grid3x3, History, ImagePlus, Lightbulb, LogOut, NotebookPen, Plus, RefreshCw, RotateCcw, SquarePen, Thermometer, Trash2, Truck, Undo2, UserMinus, UserPen, UserPlus, Wine } from 'lucide-react';

function formatTimestamp(ts) {
  return formatDateTime(ts, {
    year: 'numeric', month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
}

const ACTION_LABEL_KEYS = {
  'bottle.add':          'cellarAudit.actions.bottleAdd',
  'bottle.update':       'cellarAudit.actions.bottleUpdate',
  'bottle.consume':      'cellarAudit.actions.bottleConsume',
  'bottle.delete':       'cellarAudit.actions.bottleDelete',
  'bottle.move.out':     'cellarAudit.actions.bottleMoveOut',
  'bottle.move.in':      'cellarAudit.actions.bottleMoveIn',
  'bottle.bulk_move':    'cellarAudit.actions.bottleBulkMove',
  'bottle.bulk_update':  'cellarAudit.actions.bottleBulkUpdate',
  'bottle.bulk_consume': 'cellarAudit.actions.bottleBulkConsume',
  'bottle.restore':      'cellarAudit.actions.bottleRestore',
  'bottle.bulk_restore': 'cellarAudit.actions.bottleBulkRestore',
  'bottle.arrive':       'cellarAudit.actions.bottleArrive',
  'bottle.arrive.undo':  'cellarAudit.actions.bottleArriveUndo',
  'bottle.bulk_arrive':  'cellarAudit.actions.bottleBulkArrive',
  'bottle.change_wine':  'cellarAudit.actions.bottleChangeWine',
  'bottle.import':       'cellarAudit.actions.bottleImport',
  'import.photos':       'cellarAudit.actions.importPhotos',
  'image.attach':        'cellarAudit.actions.imageAttach',
  'image.link':          'cellarAudit.actions.imageLink',
  'image.default':       'cellarAudit.actions.imageDefault',
  'cellar.delete':       'cellarAudit.actions.cellarDelete',
  'cellar.share.add':    'cellarAudit.actions.cellarShareAdd',
  'cellar.share.update': 'cellarAudit.actions.cellarShareUpdate',
  'cellar.share.remove': 'cellarAudit.actions.cellarShareRemove',
  // Opened bottles, undos and the recently deleted list
  'bottle.addToHistory':    'cellarAudit.actions.bottleAddToHistory',
  'bottle.open':            'cellarAudit.actions.bottleOpen',
  'bottle.open_undo':       'cellarAudit.actions.bottleOpenUndo',
  'bottle.pour':            'cellarAudit.actions.bottlePour',
  'bottle.pour_undo':       'cellarAudit.actions.bottlePourUndo',
  'bottle.undo':            'cellarAudit.actions.bottleUndo',
  'bottle.restore_deleted': 'cellarAudit.actions.bottleRestoreDeleted',
  'bottle.bulk_delete':     'cellarAudit.actions.bottleBulkDelete',
  // The cellar itself and what hangs off it
  'cellar.create':              'cellarAudit.actions.cellarCreate',
  'cellar.update':              'cellarAudit.actions.cellarUpdate',
  'cellar.restore':             'cellarAudit.actions.cellarRestore',
  'cellar.share.invite':        'cellarAudit.actions.cellarShareInvite',
  'climate.config.updated':     'cellarAudit.actions.climateConfigUpdate',
  'lights.map.saved':           'cellarAudit.actions.lightsMapSave',
  'lights.map.removed':         'cellarAudit.actions.lightsMapRemove',
  'personal_data.entry_create': 'cellarAudit.actions.personalDataAdd',
  // Racks: the rack icon, the label says what happened
  'rack.create':       'cellarAudit.actions.rackCreate',
  'rack.update':       'cellarAudit.actions.rackUpdate',
  'rack.delete':       'cellarAudit.actions.rackDelete',
  'rack.arrange':      'cellarAudit.actions.rackArrange',
  'rack.move_bottles': 'cellarAudit.actions.rackMoveBottles',
  'rack.slot_assign':  'cellarAudit.actions.rackSlotAssign',
  'rack.slot_clear':   'cellarAudit.actions.rackSlotClear',
  'rack.slot_move':    'cellarAudit.actions.rackSlotMove',
  'rack.slot_disable': 'cellarAudit.actions.rackSlotDisable',
  'rack.slot_enable':  'cellarAudit.actions.rackSlotEnable',
  // Wine lists: the wine list icon, the label says what happened
  'winelist.create':       'cellarAudit.actions.wineListCreate',
  'winelist.update':       'cellarAudit.actions.wineListUpdate',
  'winelist.delete':       'cellarAudit.actions.wineListDelete',
  'winelist.duplicate':    'cellarAudit.actions.wineListDuplicate',
  'winelist.entry.add':    'cellarAudit.actions.wineListEntryAdd',
  'winelist.entry.update': 'cellarAudit.actions.wineListEntryUpdate',
  'winelist.logo':         'cellarAudit.actions.wineListLogo',
  'winelist.publish':      'cellarAudit.actions.wineListPublish',
  'winelist.unpublish':    'cellarAudit.actions.wineListUnpublish'
};

const ACTION_ICONS = {
  'bottle.add':          Plus,
  'bottle.update':       SquarePen,
  'bottle.consume':      LogOut,
  'bottle.delete':       Trash2,
  'bottle.move.out':     ArrowRightLeft,
  'bottle.move.in':      ArrowRightLeft,
  'bottle.bulk_move':    ArrowRightLeft,
  'bottle.bulk_update':  SquarePen,
  'bottle.bulk_consume': LogOut,
  'bottle.restore':      RotateCcw,
  'bottle.bulk_restore': RotateCcw,
  'bottle.arrive':       Truck,
  'bottle.arrive.undo':  Undo2,
  'bottle.bulk_arrive':  Truck,
  'bottle.change_wine':  RefreshCw,
  'bottle.import':       FileInput,
  'import.photos':       ImagePlus,
  'image.attach':        ImagePlus,
  'image.link':          ImagePlus,
  'image.default':       ImagePlus,
  'cellar.delete':       Trash2,
  'cellar.share.add':    UserPlus,
  'cellar.share.update': UserPen,
  'cellar.share.remove': UserMinus,
  'bottle.addToHistory':    History,
  'bottle.open':            Wine,
  'bottle.open_undo':       Undo2,
  'bottle.pour':            Droplet,
  'bottle.pour_undo':       Undo2,
  'bottle.undo':            Undo2,
  'bottle.restore_deleted': ArchiveRestore,
  'bottle.bulk_delete':     Trash2,
  'cellar.create':              Plus,
  'cellar.update':              SquarePen,
  'cellar.restore':             ArchiveRestore,
  'cellar.share.invite':        UserPlus,
  'climate.config.updated':     Thermometer,
  'lights.map.saved':           Lightbulb,
  'lights.map.removed':         Lightbulb,
  'personal_data.entry_create': NotebookPen,
  'rack.create':       Grid3x3,
  'rack.update':       Grid3x3,
  'rack.delete':       Grid3x3,
  'rack.arrange':      Grid3x3,
  'rack.move_bottles': Grid3x3,
  'rack.slot_assign':  Grid3x3,
  'rack.slot_clear':   Grid3x3,
  'rack.slot_move':    Grid3x3,
  'rack.slot_disable': Grid3x3,
  'rack.slot_enable':  Grid3x3,
  'winelist.create':       ClipboardList,
  'winelist.update':       ClipboardList,
  'winelist.delete':       ClipboardList,
  'winelist.duplicate':    ClipboardList,
  'winelist.entry.add':    ClipboardList,
  'winelist.entry.update': ClipboardList,
  'winelist.logo':         ClipboardList,
  'winelist.publish':      ClipboardList,
  'winelist.unpublish':    ClipboardList
};

// Rows that store the name of the cellar, rack or wine list they changed.
const NAMED_ACTIONS = new Set(['cellar.create', 'cellar.update', 'rack.create', 'rack.update', 'winelist.create']);

function fmtVal(val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}/.test(val)) {
    return formatDate(val, { year: 'numeric', month: 'short', day: 'numeric' }) || String(val);
  }
  return String(val);
}

function formatDetail(action, detail, t) {
  if (!detail || Object.keys(detail).length === 0) return null;
  if (action === 'bottle.add' && detail.wineName) {
    return `${detail.wineName}${detail.vintage ? ` · ${formatVintage(detail.vintage, t)}` : ''}${detail.onOrder ? ` · ${t('onOrder.badge')}` : ''}`;
  }
  if (action === 'bottle.change_wine' && detail.toWine) {
    return `${detail.fromWine || '—'} → ${detail.toWine}${detail.vintage ? ` · ${formatVintage(detail.vintage, t)}` : ''}`;
  }
  if (action === 'bottle.consume' && detail.reason) {
    // Stored as a code ("drank", "gifted"); show the history's label, as the
    // bulk take-out below does.
    return t(CONSUMED_LABEL_KEYS[detail.reason] || '', detail.reason);
  }
  if (action === 'bottle.move.out' || action === 'bottle.move.in') {
    const wine = detail.wineName ? `${detail.wineName}${detail.vintage ? ` · ${formatVintage(detail.vintage, t)}` : ''} ` : '';
    // A move that handed the bottle to or from another account names that
    // account's cellar only in that account's own log (services/rackOps).
    const other = t('cellarAudit.otherAccountCellar');
    return action === 'bottle.move.out'
      ? `${wine}→ ${detail.toCellarName || (detail.toOtherAccount ? other : '—')}`
      : `${wine}← ${detail.fromCellarName || (detail.fromOtherAccount ? other : '—')}`;
  }
  // The one summary row a bulk action writes on top of its per-bottle rows.
  if (action === 'bottle.bulk_move') {
    return t('cellarAudit.bulkMoveDetail', { moved: detail.moved ?? 0, count: detail.requested ?? 0 });
  }
  if (action === 'bottle.bulk_arrive') {
    return t('cellarAudit.bulkArriveDetail', { done: detail.done ?? 0, count: detail.requested ?? 0 });
  }
  if (action === 'bottle.bulk_restore') {
    return t('cellarAudit.bulkRestoreDetail', { done: detail.done ?? 0, count: detail.requested ?? 0 });
  }
  if (action === 'bottle.bulk_update' || action === 'bottle.bulk_consume') {
    // Field names and reasons are stored as codes; show their labels.
    const what = action === 'bottle.bulk_update'
      ? (Array.isArray(detail.fields) ? detail.fields.map((f) => t(`cellarAudit.field.${f}`, f)).join(', ') : '')
      : (detail.reason ? t(CONSUMED_LABEL_KEYS[detail.reason] || '', detail.reason) : '');
    return t('cellarAudit.bulkDoneDetail', { done: detail.done ?? 0, count: detail.requested ?? 0, what });
  }
  if (action === 'bottle.bulk_delete') {
    return t('cellarAudit.bulkDeleteDetail', { done: detail.deleted ?? 0, count: detail.requested ?? 0 });
  }
  if (NAMED_ACTIONS.has(action) && detail.name) return detail.name;
  if (action === 'cellar.share.invite') {
    return t('cellarAudit.sharedAs', { user: detail.invitedEmail, role: t(`roles.${detail.role}`, detail.role) });
  }
  if (action === 'cellar.share.add') {
    return t('cellarAudit.sharedAs', { user: detail.sharedWith, role: t(`roles.${detail.role}`, detail.role) });
  }
  if (action === 'cellar.share.update') {
    return t('cellarAudit.roleChanged', { from: t(`roles.${detail.from}`, detail.from), to: t(`roles.${detail.to}`, detail.to) });
  }
  if (action === 'bottle.update' && detail.changes) {
    const entries = Object.entries(detail.changes);
    if (entries.length === 0) return null;
    return entries
      .map(([field, change]) => {
        // Normal shape is { from, to }; guard against a bare value (a legacy
        // row, or any writer that logs { field: newValue }) so a single odd
        // entry can't crash the whole audit page.
        const from = change && typeof change === 'object' ? change.from : undefined;
        const to = change && typeof change === 'object' ? change.to : change;
        // Field names are stored as codes; show their labels, as bulk edits do.
        return `${t(`cellarAudit.field.${field}`, field)}: ${fmtVal(from)} → ${fmtVal(to)}`;
      })
      .join(DOT);
  }
  return null;
}

function CellarAudit() {
  const { t } = useTranslation();
  const { id } = useParams();
  const { apiFetch } = useAuth();
  const [logs, setLogs] = useState([]);
  const [cellarName, setCellarName] = useState('');
  const [cellarColor, setCellarColor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    // Fetch cellar + audit in parallel
    Promise.all([
      getCellar(apiFetch, id).then(r => r.json()),
      getCellarAudit(apiFetch, id).then(r => r.json())
    ]).then(([cellarData, auditData]) => {
      if (cellarData.cellar) {
        setCellarName(cellarData.cellar.name);
        setCellarColor(cellarData.cellar.userColor || null);
      }
      if (auditData.logs)    setLogs(auditData.logs);
      if (auditData.error)   setError(auditData.error);
    }).catch(() => setError('Network error'))
      .finally(() => setLoading(false));
  }, [id, apiFetch]);

  const h1Style = cellarColor
    ? { borderLeft: `4px solid ${cellarColor}`, paddingLeft: '0.75rem' }
    : {};

  return (
    <div className="cellar-audit-page">
      <div className="audit-header">
        <Link to={`/cellars/${id}`} className="back-link">
          <Icon icon={ChevronLeft} />
          {backLabel(t('cellarAudit.backToCellar'))}
        </Link>
        <h1 style={h1Style}>{cellarName ? `${cellarName} — ${t('cellarAudit.auditLogTitle')}` : t('cellarAudit.auditLogTitle')}</h1>
        <p className="page-subtitle">{t('cellarAudit.last100Events')}</p>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {loading ? (
        <div className="loading">{t('cellarAudit.loadingAudit')}</div>
      ) : logs.length === 0 ? (
        <div className="empty-state"><p>{t('cellarAudit.noEvents')}</p></div>
      ) : (
        <div className="cellar-audit-list">
          {logs.map(log => {
            const detail = formatDetail(log.action, log.detail, t);
            return (
              <div key={log._id} className="cellar-audit-item">
                <div className="cellar-audit-icon">
                  {ACTION_ICONS[log.action] ? <Icon icon={ACTION_ICONS[log.action]} /> : '•'}
                </div>
                <div className="cellar-audit-body">
                  <div className="cellar-audit-primary">
                    <span className="cellar-audit-label">
                      {ACTION_LABEL_KEYS[log.action] ? t(ACTION_LABEL_KEYS[log.action]) : log.action}
                    </span>
                    {detail && (
                      <span className="cellar-audit-detail">— {detail}</span>
                    )}
                  </div>
                  <div className="cellar-audit-meta">
                    <span className="cellar-audit-user">
                      {log.actor?.userId?.username || t('cellarAudit.anonymous')}
                      {log.detail?.addOn?.name && ` ${t('cellarAudit.withAddOn', '(with the add-on {{name}})', { replace: { name: log.detail.addOn.name } })}`}
                    </span>
                    <span className="cellar-audit-sep">·</span>
                    <span className="cellar-audit-time">
                      {formatTimestamp(log.timestamp)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default CellarAudit;
