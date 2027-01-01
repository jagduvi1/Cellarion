import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, GripVertical, Star } from 'lucide-react';
import Icon from '../Icon';
import './CellarOrderEditor.css';

const moved = (list, from, to) => {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
};

/**
 * My Cellars → Change order: the cellars as rows that are dragged by their grip or moved
 * with the arrows (keyboard, screen readers). The starred cellar always comes first, so it
 * has neither. Nothing is saved until "Save": `onSave` gets every cellar id in the new order.
 */
export default function CellarOrderEditor({ cellars, starredId, saving, error, onSave, onCancel }) {
  const { t } = useTranslation();
  const starred = cellars.find((c) => c._id === starredId) || null;
  const [rows, setRows] = useState(() => cellars.filter((c) => c !== starred));
  const [dragging, setDragging] = useState(null);
  const [said, setSaid] = useState('');
  const rowEls = useRef(new Map());
  const first = starred ? 2 : 1;

  const say = (cellar, index) => setSaid(t('cellars.order.nowAt', '{{name}} is now number {{place}}', { name: cellar.name, place: index + first }));

  const step = (index, by) => {
    const to = index + by;
    if (to < 0 || to >= rows.length) return;
    setRows(moved(rows, index, to));
    say(rows[index], to);
  };

  // While a row is dragged the pointer is followed on the window: React moves the row in
  // the page as the order changes, and a moved element loses the pointer it had captured.
  useEffect(() => {
    if (!dragging) return undefined;
    const follow = (e) => {
      setRows((list) => {
        const from = list.findIndex((c) => c._id === dragging);
        // The new place: how many of the other rows have their middle above the pointer.
        const to = list.filter((c) => {
          if (c._id === dragging) return false;
          const box = rowEls.current.get(c._id)?.getBoundingClientRect();
          return box && box.top + box.height / 2 < e.clientY;
        }).length;
        return to === from ? list : moved(list, from, to);
      });
    };
    const stop = () => setDragging(null);
    window.addEventListener('pointermove', follow);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointermove', follow);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [dragging]);

  const grab = (e, id) => {
    if (e.button) return;
    e.preventDefault();
    setDragging(id);
  };

  const arrow = (cellar, index, by, icon, label) => {
    const off = index + by < 0 || index + by >= rows.length;
    return (
      <button
        type="button"
        className="cellar-order-arrow"
        aria-label={label}
        // Not `disabled`: the button keeps the focus when its row reaches the end.
        aria-disabled={off || undefined}
        onClick={() => step(index, by)}
      >
        <Icon icon={icon} size={18} />
      </button>
    );
  };

  return (
    <div className="cellar-order">
      <p className="cellar-order-hint">
        {t('cellars.order.hint', 'Drag the cellars into the order you want.')}
        {starred && ` ${t('cellars.order.starredFirst', 'Your starred cellar always comes first.')}`}
      </p>
      <ol className="cellar-order-list">
        {starred && (
          <li className="cellar-order-row cellar-order-row--starred">
            <span className="cellar-order-star"><Icon icon={Star} size={18} fill="currentColor" /></span>
            <span className="cellar-order-name">{starred.name}</span>
          </li>
        )}
        {rows.map((cellar, i) => (
          <li
            key={cellar._id}
            ref={(el) => { if (el) rowEls.current.set(cellar._id, el); else rowEls.current.delete(cellar._id); }}
            className={`cellar-order-row${dragging === cellar._id ? ' cellar-order-row--dragging' : ''}`}
          >
            <span className="cellar-order-grip" data-testid={`grip-${cellar._id}`} onPointerDown={(e) => grab(e, cellar._id)}>
              <Icon icon={GripVertical} size={20} />
            </span>
            <span className="cellar-order-name">{cellar.name}</span>
            {arrow(cellar, i, -1, ArrowUp, t('cellars.order.up', 'Move {{name}} up', { name: cellar.name }))}
            {arrow(cellar, i, 1, ArrowDown, t('cellars.order.down', 'Move {{name}} down', { name: cellar.name }))}
          </li>
        ))}
      </ol>
      <div className="cellar-order-said" role="status">{said}</div>
      {error && <div className="alert alert-error">{error}</div>}
      <div className="form-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving}
          onClick={() => onSave([...(starred ? [starred] : []), ...rows].map((c) => c._id))}
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>{t('common.cancel')}</button>
      </div>
    </div>
  );
}
