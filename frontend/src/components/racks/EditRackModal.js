import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Modal from '../Modal';
import { cabinetShelfAlternate, cabinetShelfSideways, cabinetShelfTwoDeep, cabinetBays, getTotalSlots } from '../../utils/rackLayouts';
import { wallFromRack, toTypeConfig, usageByBox } from '../../utils/wallEdit';
import WallBuilder from './WallBuilder';
import { WALL_MAX_SLOTS } from '../../utils/wallLayout';

/**
 * Rename a rack and set its group — the room or appliance it belongs to
 * (a basement is usually several racks, not one).
 * The group input suggests the cellar's existing group names so "Basement"
 * keeps one spelling across racks; an empty group means ungrouped.
 *
 * For a wine cabinet it also edits the two DRAWING-ONLY options, two-deep and
 * nesting: both change how the cabinet is drawn and neither changes its
 * capacity or where a bottle sits, so they are safe to flip on a loaded rack —
 * except two-deep on a shelf whose rows alternate, where it decides which
 * rows are the narrow ones (6/5 vs 5/6) and so is part of the shape.
 * Two deep is set for the whole cabinet or shelf by shelf: the cabinet's box
 * sets every shelf, and stays as created while any shelf is locked.
 * The shape itself (shelves, bottles across, rows per shelf, and whether the
 * rows alternate in width) stays creation-only, because changing it would
 * renumber the slots and move every bottle — same reason the honeycomb
 * options are creation-only. On a cabinet whose rows alternate, nesting is
 * implied (a narrow row lies in the grooves of the wide row below), so the
 * nesting box is shown ticked and locked.
 * Head to tail is drawing only too, and only for shelves that lie one deep:
 * with every shelf two deep it is off.
 * How each shelf's bottles lie (front to back, one across the front, all
 * across) is mostly drawing as well, so it is edited here on a loaded
 * cabinet. The exception: on a stacked one-deep shelf a bottle across the front leaves one
 * fewer on the level above, so there Two deep stays as created and the
 * route refuses switching that bottle on a loaded cabinet.
 *
 * A wall is the one rack whose SHAPE is edited here: its boxes are numbered
 * one after the other, and the server keeps every bottle in its box when
 * the wall changes (backend utils/wallGeometry planWallEdit). The builder
 * is told which boxes hold bottles, so it does not offer what the server
 * would refuse.
 */
export default function EditRackModal({ rack, groups = [], onSave, onClose }) {
  const { t } = useTranslation();
  const [name, setName] = useState(rack.name || '');
  const [group, setGroup] = useState(rack.group || '');
  const isCabinet = rack.type === 'cabinet' && !rack.isModular;
  const isWall = rack.type === 'wall' && !rack.isModular;
  const [wall, setWall] = useState(() => (isWall ? wallFromRack(rack) : null));
  const wallUsage = useMemo(() => (isWall ? usageByBox(rack) : null), [isWall, rack]);
  // Nesting is implied on every bay that alternates; the box is locked only
  // when all of them do (otherwise it still governs the other bays).
  const altList = isCabinet ? cabinetShelfAlternate(rack.rows, rack.typeConfig) : [];
  const alternate = isCabinet && altList.every(Boolean);
  // Two-deep decides which rows of an alternating bay are the narrow ones, so
  // on such a shelf it stays as created; the route refuses the flip on a
  // loaded rack.
  const anyAlternate = altList.some(Boolean);
  const storedSide = isCabinet ? cabinetShelfSideways(rack.rows, rack.typeConfig) : [];
  const [sideways, setSideways] = useState(storedSide);
  // Same for a stacked shelf with a bottle across the front: two deep decides
  // whether the levels above hold one fewer. Read from the dialog's own lie
  // list, so switching a shelf back to front to back frees Two deep at once
  // (the route still refuses the flip on a loaded rack).
  const bays = isCabinet
    ? cabinetBays(rack.rows, rack.cols, { ...(rack.typeConfig || {}), shelfSideways: sideways.some(Boolean) ? sideways : undefined })
    : [];
  const stackedAcross = bays.some((b) => b.sideways === 'front' && b.rows > 1);
  const shelfLocked = bays.map((b) => b.alternate || (b.sideways === 'front' && b.rows > 1));
  const twoDeepLocked = anyAlternate || stackedAcross;
  // Each shelf's setting and the cabinet's own: the cabinet's box sets every
  // shelf, and follows them when they all agree.
  const [deep, setDeep] = useState(() => (isCabinet ? cabinetShelfTwoDeep(rack.rows, rack.typeConfig) : []));
  const [twoDeep, setTwoDeep] = useState(() => (
    deep.length > 0 && deep.every((d) => d === deep[0]) ? deep[0] : rack.typeConfig?.twoDeep !== false
  ));
  const anyOneDeep = deep.some((d) => !d);
  const [stagger, setStagger] = useState(alternate || rack.typeConfig?.stagger !== false);
  const [headToTail, setHeadToTail] = useState(rack.typeConfig?.headToTail === true);
  // Not where every shelf is locked two deep: it could never be ticked there.
  const showHeadToTail = deep.some((d, i) => !d || !shelfLocked[i]);
  const setSide = (i, value) => setSideways((prev) => prev.map((v, k) => (k === i ? value : v)));
  const setEveryShelfDeep = (value) => { setTwoDeep(value); setDeep((prev) => prev.map(() => value)); };
  const setShelfDeep = (i, value) => {
    const next = deep.map((d, k) => (k === i ? value : d));
    setDeep(next);
    if (next.every((d) => d === value)) setTwoDeep(value);
  };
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
    // A cabinet's typeConfig is replaced wholesale by the route, so send the
    // stored shape back untouched alongside the flags being changed. The lie
    // list is stored only while some shelf lies sideways, the two-deep list
    // only where the shelves differ from each other.
    const shelfSideways = sideways.some(Boolean) ? sideways : undefined;
    const shelfTwoDeep = deep.some((d) => d !== deep[0]) ? deep : undefined;
    const result = await onSave({
      name: trimmed,
      group: group.trim(),
      ...(isCabinet ? { typeConfig: { ...(rack.typeConfig || {}), twoDeep, shelfTwoDeep, stagger, headToTail: anyOneDeep && headToTail, shelfSideways } } : {}),
      ...(isWall ? { rows: wall.rows, cols: wall.cols, typeConfig: toTypeConfig(wall) } : {}),
    });
    if (result?.ok) {
      onClose();
    } else {
      setError(result?.error || t('racks.editFailed', 'Could not save the rack.'));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={isWall ? t('racks.wall.editTitle', 'Wall: name, group and boxes') : t('racks.editRackTitle', 'Rack name and group')}
      onClose={onClose} showClose trapFocus wide={isWall}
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

        {isWall && (
          <fieldset className="form-group edit-rack-wall">
            <legend>{t('racks.wall.editLegend', 'The wall')}</legend>
            <small className="help-text">{t('racks.wall.editHint', 'Add, change or resize the boxes. Every bottle stays in its box.')}</small>
            <WallBuilder wall={wall} onChange={setWall} usage={wallUsage} disabled={saving} />
          </fieldset>
        )}

        {isCabinet && (
          <>
            <label className="form-group">
              <span>
                <input type="checkbox" checked={twoDeep} onChange={(e) => setEveryShelfDeep(e.target.checked)} disabled={saving || twoDeepLocked} />
                {' '}{t('racks.cabinetTwoDeepLabel', 'Two deep (neck to neck)')}
              </span>
            </label>
            <label className="form-group">
              <span>
                <input type="checkbox" checked={stagger} onChange={(e) => setStagger(e.target.checked)} disabled={saving || alternate} />
                {' '}{t('racks.cabinetStaggerLabel', 'Stacked rows nest (staggered)')}
              </span>
            </label>
            {showHeadToTail && (
              <>
                <label className="form-group">
                  <span>
                    <input type="checkbox" checked={anyOneDeep && headToTail} onChange={(e) => setHeadToTail(e.target.checked)} disabled={saving || !anyOneDeep} aria-describedby="edit-rack-h2t-help" />
                    {' '}{t('racks.cabinetHeadToTailLabel', 'Bottles lie head to tail')}
                  </span>
                </label>
                <small className="help-text edit-rack-option-help" id="edit-rack-h2t-help">
                  {!anyOneDeep
                    ? t('racks.cabinetHeadToTailNeedsSingle', 'Head to tail is for bottles that lie one deep: untick Two deep first.')
                    : t('racks.cabinetHeadToTailHelp', 'For bottles that lie one deep, base forward and neck forward in turn, so a row fits more. Every other bottle is drawn neck forward. Drawing only — the number of bottles and the slot numbers stay the same.')}
                </small>
              </>
            )}
            <fieldset className="form-group edit-rack-sideways">
              {/* Top shelf first, as in the create form (the shelf view
                  numbers from the bottom, so say which end is 1). */}
              <legend>{t('racks.cabinetSidewaysEditLabel', 'How each shelf\'s bottles lie, top shelf first')}</legend>
              {sideways.map((v, i) => {
                const shelf = t('racks.cabinetShelfN', { n: i + 1 });
                return (
                  <div key={i} className="edit-rack-sideways-row">
                    <span>{shelf}</span>
                    <label className="edit-rack-shelf-deep">
                      <input
                        type="checkbox"
                        checked={!!deep[i]}
                        onChange={(e) => setShelfDeep(i, e.target.checked)}
                        disabled={saving || shelfLocked[i]}
                        aria-label={`${shelf} ${t('racks.cabinetShelfTwoDeepShort', 'two deep')}`}
                      />
                      <span>{t('racks.cabinetShelfTwoDeepShort', 'two deep')}</span>
                    </label>
                    <select
                      value={v}
                      onChange={(e) => setSide(i, e.target.value)}
                      disabled={saving}
                      aria-label={`${shelf} ${t('racks.cabinetShelfSidewaysShort', 'bottles lie')}`}
                    >
                      <option value="">{t('racks.cabinetSidewaysNone', 'front to back')}</option>
                      <option value="front">{t('racks.cabinetSidewaysFront', 'one across the front')}</option>
                      <option value="all">{t('racks.cabinetSidewaysAll', 'all across')}</option>
                    </select>
                  </div>
                );
              })}
              <small className="help-text edit-rack-option-help">
                {t('racks.cabinetSidewaysHelp', 'Bottles lie: front to back, one bottle lying across the front of the others (as in a slim fridge), or all lying across (as in a bottom bin). On a one-deep shelf stacked in levels, the level above a bottle lying across rests on the bottles behind it, so it holds one fewer. Otherwise the number of bottles and the slot numbers stay the same.')}
              </small>
            </fieldset>
            <small className="help-text">
              {anyAlternate ? `${t('racks.cabinetTwoDeepLocked', 'Two deep is part of the shape on a shelf whose rows alternate — it sets which rows are the narrow ones — so it stays as created there.')} ` : ''}
              {stackedAcross ? `${t('racks.cabinetTwoDeepLockedAcross', 'On a stacked shelf with a bottle lying across the front, two deep is part of the shape: it decides how many bottles the levels above hold, so it stays as created there.')} ` : ''}
              {alternate ? `${t('racks.cabinetAlternateNests', 'Rows that alternate in width always nest: each narrow row lies in the grooves of the wide row below it.')} ` : ''}
              {t('racks.cabinetEditHint', 'These options only change how the cabinet is drawn — the number of bottles it holds and where each bottle sits stay the same. To change the shelves themselves, create a new cabinet.')}
            </small>
          </>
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
