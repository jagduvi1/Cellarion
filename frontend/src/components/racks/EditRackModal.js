import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import IntegerField from '../IntegerField';
import { getTotalSlots } from '../../utils/rackLayouts';
import { wallFromRack, toTypeConfig, usageByBox } from '../../utils/wallEdit';
import { cabinetFormFromRack, cabinetEditUsage, cabinetShapeChanged, shelfOriginsOf } from '../../utils/cabinetEdit';
import { createRackTypeConfig } from '../../utils/rackTypeConfig';
import WallBuilder from './WallBuilder';
import CabinetShapeFields from './CabinetShapeFields';
import ShelfOneAtField from './ShelfOneAtField';
import RackRowsField from './RackRowsField';
import { WALL_MAX_SLOTS } from '../../utils/wallLayout';
import { hasNumberedShelves, shelfOneAtOf } from '../../utils/shelfNumber';
import { rowEnds, rowOriginsFromRack, rowsUpdate } from '../../utils/rackRows';

// The server's bound for a rack's columns (backend models/Rack.js).
const MAX_BOTTLES_ACROSS = 20;
// Wide enough for a shelf's fields to share one line on a desktop.
const CABINET_BOX = { maxWidth: 'min(96vw, 880px)' };

/**
 * Rename a rack and set its group — the room or appliance it belongs to
 * (a basement is usually several racks, not one).
 * The group input suggests the cellar's existing group names so "Basement"
 * keeps one spelling across racks; an empty group means ungrouped.
 *
 * An open shelf and a wine cabinet also say which shelf is shelf 1. That is
 * sent only when it was changed: a rename must not write it on a rack stored
 * without it. It is the number beside a shelf and nothing else, so it goes
 * without the shape.
 *
 * A grid, an open shelf, a honeycomb and a stack get or lose rows here, at the
 * top or the bottom (RackRowsField, utils/rackRows).
 *
 * Two racks have their whole SHAPE edited here, while they are in use.
 *
 * A wine cabinet: its shelves, with the fields the new-rack form has
 * (CabinetShapeFields) — rows, width, alternating rows, two deep and how the
 * bottles lie for each shelf, and shelves moved, added or taken out. The
 * cabinet is numbered shelf after shelf, row after row, and the server keeps
 * every bottle on its shelf, in its row and in its place in the row; an edit
 * that would leave a bottle without a place is refused (backend
 * utils/rackGeometry planCabinetEdit). The fields say which bottles those
 * are before the save is tried; the server's answer is the one that counts.
 * The shelves are sent only when the form changed them, and then with the
 * rack's `renumberedAt` as this page holds it (`expectRenumberedAt`): the server
 * refuses a change made on a copy whose slot numbers have moved since, so a
 * save repeated after a lost answer cannot move the shelves twice.
 *
 * A wall: its boxes are numbered one after the other, and the server keeps
 * every bottle in its box when the wall changes (backend utils/wallGeometry
 * planWallEdit). The builder is told which boxes hold bottles, so it does
 * not offer what the server would refuse.
 */
export default function EditRackModal({ rack, groups = [], onSave, onClose }) {
  const { t } = useTranslation();
  const [name, setName] = useState(rack.name || '');
  const [group, setGroup] = useState(rack.group || '');
  const isCabinet = rack.type === 'cabinet' && !rack.isModular;
  const isWall = rack.type === 'wall' && !rack.isModular;
  const [wall, setWall] = useState(() => (isWall ? wallFromRack(rack) : null));
  const wallUsage = useMemo(() => (isWall ? usageByBox(rack) : null), [isWall, rack]);
  const [cabinet, setCabinet] = useState(() => (isCabinet ? cabinetFormFromRack(rack) : null));
  // The rack as the form was built from it. The page hands over a newer copy
  // when an answer from the server lands while the dialog is open; what is
  // sent, and the numbering it says it read, are those of the copy the form
  // shows.
  const [formed] = useState(rack);
  const cabinetUsage = useMemo(() => (isCabinet ? cabinetEditUsage(rack, cabinet) : null), [isCabinet, rack, cabinet]);
  const numbered = hasNumberedShelves(rack);
  const [shelfOneAt, setShelfOneAt] = useState(() => shelfOneAtOf(rack));
  const hasRows = rowEnds(rack).length > 0;
  const [rowOrigins, setRowOrigins] = useState(() => (hasRows ? rowOriginsFromRack(rack) : null));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) { setError(t('racks.nameRequired', 'Give the rack a name.')); return; }
    const wallTotal = isWall ? getTotalSlots('wall', wall.rows, wall.cols, { boxes: wall.boxes }) : 0;
    if (isWall && wallTotal === 0) {
      setError(t('racks.wall.needsBoxEdit', 'A wall needs at least one box that holds bottles.'));
      return;
    }
    // The builder says so under the wall; here it only stops the save.
    if (wallTotal > WALL_MAX_SLOTS) return;
    setSaving(true);
    setError('');
    // A cabinet whose shelves the form changed is sent whole, as the new-rack
    // form sends one, with the shelf each shelf was when shelves were moved,
    // added or taken out. A rename sends no shape at all.
    const reshaped = isCabinet && cabinetShapeChanged(formed, cabinet);
    const shelfOrigins = reshaped ? shelfOriginsOf(cabinet, formed.rows) : undefined;
    const result = await onSave({
      name: trimmed,
      group: group.trim(),
      ...(numbered && shelfOneAt !== shelfOneAtOf(formed) ? { shelfOneAt } : {}),
      ...(reshaped ? {
        rows: cabinet.rows,
        cols: cabinet.cols,
        typeConfig: createRackTypeConfig({ type: 'cabinet', rows: cabinet.rows, cols: cabinet.cols, typeConfig: cabinet.typeConfig }),
        ...(shelfOrigins ? { shelfOrigins } : {}),
        expectRenumberedAt: formed.renumberedAt || null,
      } : {}),
      ...(hasRows ? rowsUpdate(formed, rowOrigins) : {}),
      ...(isWall ? { rows: wall.rows, cols: wall.cols, typeConfig: toTypeConfig(wall) } : {}),
    });
    // The page closed the dialog itself (the rack had changed underneath it).
    if (result?.closed) return;
    if (result?.ok) {
      onClose();
    } else {
      setError(result?.error || t('racks.editFailed', 'Could not save the rack.'));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={isWall
        ? t('racks.wall.editTitle', 'Wall: name, group and boxes')
        : isCabinet
          ? t('racks.cabinetEditTitle', 'Cabinet: name, group and shelves')
          : hasRows
            ? t('racks.rowsEdit.title', 'Rack: name, group and rows')
            : t('racks.editRackTitle', 'Rack name and group')}
      onClose={onClose} showClose trapFocus wide={isWall}
      boxStyle={isCabinet ? CABINET_BOX : undefined}
    >
      <form onSubmit={submit} className="edit-rack-form">
        <label className="form-group">
          <span>{t('racks.nameLabel')}</span>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required disabled={saving} autoFocus />
        </label>
        <label className="form-group">
          <span>{t('racks.groupLabel', 'Group')}</span>
          <input
            type="text"
            list="edit-rack-group-options"
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            maxLength={40}
            placeholder={t('racks.groupPlaceholder', 'e.g. Basement, Kitchen fridge')}
            disabled={saving}
          />
          <datalist id="edit-rack-group-options">
            {groups.map((g) => <option key={g} value={g} />)}
          </datalist>
          <small className="help-text">{t('racks.groupHint', 'Optional. Racks with the same group are shown together — a room, a fridge, a cooler. Leave it empty for no group.')}</small>
        </label>

        {numbered && <ShelfOneAtField value={shelfOneAt} onChange={setShelfOneAt} disabled={saving} />}

        {hasRows && <RackRowsField rack={formed} value={rowOrigins} onChange={setRowOrigins} disabled={saving} />}

        {isWall && (
          <fieldset className="form-group edit-rack-wall">
            <legend>{t('racks.wall.editLegend', 'The wall')}</legend>
            <small className="help-text">{t('racks.wall.editHint', 'Add, change or resize the boxes. Every bottle stays in its box.')}</small>
            <WallBuilder wall={wall} onChange={setWall} usage={wallUsage} disabled={saving} />
          </fieldset>
        )}

        {isCabinet && (
          <fieldset className="form-group edit-rack-cabinet" disabled={saving}>
            <legend>{t('racks.cabinetEditLegend', 'The shelves')}</legend>
            <small className="help-text">{t('racks.cabinetEditShelvesHint', 'Change the shelves to match your cabinet. Every bottle keeps its shelf, its row and its place in the row.')}</small>
            <label className="form-group">
              <span>{t('racks.bottlesAcrossLabel', 'Bottles across')}</span>
              <IntegerField
                min={1} max={MAX_BOTTLES_ACROSS}
                value={cabinet.cols}
                onCommit={(cols) => setCabinet((prev) => ({ ...prev, cols }))}
              />
            </label>
            <CabinetShapeFields newRack={cabinet} setNewRack={setCabinet} usage={cabinetUsage} shelfOneAt={shelfOneAt} shelvesBefore={formed.rows} />
          </fieldset>
        )}

        {error && <p className="error-message" role="alert">{error}</p>}

        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>{t('common.cancel')}</button>
          <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? t('common.saving') : t('racks.saveRack')}</button>
        </div>
      </form>
    </Modal>
  );
}
