import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { CABINET_PRESETS, CABINET_PRESET_GROUPS, CABINET_MAX_ROWS_PER_SHELF, fitShelfRows, cabinetCapacity } from '../../utils/cabinetPresets';
import { cabinetShelfCols, cabinetShelfAlternate, cabinetShelfSideways, cabinetShelfTwoDeep } from '../../utils/rackLayouts';
import { moveShelf, removeShelf, addShelf, CABINET_MAX_SHELVES } from '../../utils/cabinetEdit';
import { shelfNumber } from '../../utils/shelfNumber';
import IntegerField from '../IntegerField';

// How many slots a shelf's warning names before it trails off.
const LOST_SLOTS_SHOWN = 6;

// The shape of a wine cabinet: preset, rows of bottles per shelf, two deep.
// Used by the new-rack form and, with `usage`, by the edit dialog.
// A preset is a STARTING shape — makers ship sliding shelves and tell owners
// to pull shelves out and stack bottles, so two owners of one model end up
// with different layouts. The per-shelf list is always kept the length of the
// shelves input (fitShelfRows) so a changed shelf count never desyncs it.
// `alternate` (rows alternate cols / cols−1, the honeycomb of a Liebherr
// GrandCru shelf) changes capacity and the slot numbering; and since a narrow
// row can only nest, it forces nesting.
// Every shelf can then differ from the cabinet — its rows, its width, its
// pattern and whether it lies two deep — so a preset is the maker's loading
// diagram and the owner edits it into their own cabinet (a GrandCru 5001, for
// one, has 4-wide staggered shelves top and bottom around 6-wide honeycomb
// ones; another fridge has a one-deep shelf under neck-to-neck ones).
//
// EDITING A STORED CABINET: `usage` (utils/cabinetEdit.cabinetEditUsage, one
// { held, lost } per shelf) is given by the edit dialog, and `newRack` then
// also carries `origins` (which shelf each shelf was). There is no preset to
// start from and no shelves input: a shelf is moved, removed or added here,
// with every setting of its own and its bottles. A shelf that holds bottles
// cannot be removed, and a shelf whose change would leave bottles without a
// place says which slots; the server refuses such a save.
//
// The shelves are listed top shelf first whatever their numbers are: the
// number of each follows `shelfOneAt`, the parent form's "Shelf 1 is" field,
// as it stands now. `shelvesBefore` (edit dialog) is how many shelves the
// stored cabinet has, to name the shelf each one was.
export default function CabinetShapeFields({ newRack, setNewRack, usage, shelfOneAt, shelvesBefore }) {
  const { t } = useTranslation();
  const editing = Array.isArray(usage);
  const [presetKey, setPresetKey] = useState('custom');
  const shelfRows = fitShelfRows(newRack.typeConfig?.shelfRows, newRack.rows);
  const shelfCols = cabinetShelfCols(newRack.rows, newRack.cols, newRack.typeConfig);
  const shelfAlt = cabinetShelfAlternate(newRack.rows, newRack.typeConfig);
  // The cabinet's own setting, and what each shelf ends up with.
  const twoDeep = newRack.typeConfig?.twoDeep !== false;
  const shelfDeep = cabinetShelfTwoDeep(newRack.rows, newRack.typeConfig);
  const anyOneDeep = shelfDeep.some((deep) => !deep);
  const alternate = newRack.typeConfig?.alternate === true;
  const allAlternate = shelfAlt.length > 0 && shelfAlt.every(Boolean);
  const stagger = allAlternate || newRack.typeConfig?.stagger !== false;
  const headToTail = anyOneDeep && newRack.typeConfig?.headToTail === true;
  const shelfSide = cabinetShelfSideways(newRack.rows, newRack.typeConfig);
  const preset = CABINET_PRESETS.find((p) => p.key === presetKey);
  // The shelves / bottles-across inputs live in the parent form, so editing
  // them must drop the preset label: the shape is no longer that model.
  useEffect(() => {
    if (preset && (newRack.rows !== preset.shelves || newRack.cols !== preset.cols)) setPresetKey('custom');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newRack.rows, newRack.cols]);

  const applyPreset = (key) => {
    setPresetKey(key);
    const p = CABINET_PRESETS.find((x) => x.key === key);
    if (!p) return;
    setNewRack({
      ...newRack,
      rows: p.shelves,
      cols: p.cols,
      typeConfig: {
        ...newRack.typeConfig,
        shelfRows: [...p.shelfRows], twoDeep: p.twoDeep, stagger: p.stagger !== false, alternate: p.alternate === true,
        // Always set, so a head-to-tail tick left from an earlier choice never
        // rides along onto a preset with no one-deep shelf (the server refuses that pair).
        headToTail: p.headToTail === true && (p.shelfTwoDeep ? p.shelfTwoDeep.includes(false) : p.twoDeep === false),
        shelfCols: p.shelfCols ? [...p.shelfCols] : undefined,
        shelfAlternate: p.shelfAlternate ? [...p.shelfAlternate] : undefined,
        shelfSideways: p.shelfSideways ? [...p.shelfSideways] : undefined,
        shelfTwoDeep: p.shelfTwoDeep ? [...p.shelfTwoDeep] : undefined,
      },
    });
  };
  const setShelf = (patch) => {
    setPresetKey('custom');
    setNewRack({ ...newRack, typeConfig: { ...newRack.typeConfig, ...patch } });
  };
  const setRow = (i, rows) => {
    const next = [...shelfRows];
    next[i] = rows;
    setShelf({ shelfRows: next });
  };
  const setWidth = (i, across) => {
    const next = [...shelfCols];
    next[i] = across;
    setShelf({ shelfCols: next });
  };
  const setPattern = (i, value) => {
    const next = [...shelfAlt];
    next[i] = !!value;
    setShelf({ shelfAlternate: next });
  };
  const setSide = (i, value) => {
    const next = [...shelfSide];
    next[i] = value;
    setShelf({ shelfSideways: next });
  };
  // Two deep keeps the preset's name, per shelf as for the whole cabinet.
  // Shelves that all agree again are the cabinet's own setting, so its box
  // follows them.
  const setDeep = (i, value) => {
    const next = [...shelfDeep];
    next[i] = !!value;
    const agree = next.every((deep) => deep === next[0]);
    setNewRack({
      ...newRack,
      typeConfig: { ...newRack.typeConfig, ...(agree ? { twoDeep: next[0], shelfTwoDeep: undefined } : { shelfTwoDeep: next }) },
    });
  };

  const numberOf = (i) => shelfNumber(i, shelfRows.length, shelfOneAt);
  const nameOf = (i) => t('racks.cabinetShelfN', { n: numberOf(i) });

  // What a shelf of a stored cabinet says beside its name: the number it had,
  // where that is another one, and how many bottles go with it. Both numbers
  // are counted the same way, so changing "Shelf 1 is" alone marks no shelf.
  const shelfNote = (i) => {
    const origin = newRack.origins?.[i];
    const was = Number.isInteger(origin) ? shelfNumber(origin, shelvesBefore, shelfOneAt) : null;
    const held = usage[i]?.held || 0;
    return [
      was === null ? t('racks.cabinetShelfNew', 'new') : null,
      was !== null && was !== numberOf(i) ? t('racks.cabinetShelfWas', { n: was, defaultValue: 'was shelf {{n}}' }) : null,
      held > 0 ? t('racks.cabinetShelfHolds', { count: held }) : null,
    ].filter(Boolean).join(' · ');
  };

  return (
    <>
      {!editing && (
        <div className="form-group">
          <label>{t('racks.cabinetPresetLabel', 'Start from')}</label>
          <select value={presetKey} onChange={(e) => applyPreset(e.target.value)}>
            <option value="custom">{t('racks.cabinetPresetCustom', 'Custom shape')}</option>
            {CABINET_PRESET_GROUPS.filter((group) => CABINET_PRESETS.some((p) => p.group === group)).map((group) => (
              <optgroup key={group} label={t(`racks.cabinetPresetGroup_${group}`, group)}>
                {CABINET_PRESETS.filter((p) => p.group === group).map((p) => (
                  <option key={p.key} value={p.key}>{t(`racks.cabinetPreset_${p.key}`, p.key)}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <small className="rack-field-hint">
            {t('racks.cabinetPresetHint', 'Starting shapes only. Owners pull shelves out and stack bottles, so edit the rows below to match your cabinet.')}
            {preset?.capacity
              ? ` ${t('racks.cabinetPresetCapacity', 'The maker quotes {{model}} bottles; this shape holds {{shape}}.', { model: preset.capacity, shape: cabinetCapacity(newRack.cols, shelfRows, newRack.typeConfig) })}`
              : ''}
          </small>
        </div>
      )}

      <div className="form-group">
        <label>{t('racks.cabinetShelfRowsLabel', 'Each shelf, top shelf first: rows of bottles, bottles across, rows alternating')}</label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          {shelfRows.map((v, i) => (
            <div key={i} className={`rack-shelf-row${editing ? ' rack-shelf-row--edit' : ''}`} style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem 0.6rem' }}>
              <span className={editing ? 'rack-shelf-name' : undefined} style={{ minWidth: '4.5rem' }}>
                {nameOf(i)}
                {editing && shelfNote(i) && <small className="rack-shelf-note"> · {shelfNote(i)}</small>}
              </span>
              {editing && (
                <span className="rack-shelf-actions">
                  <button
                    type="button" className="btn btn-secondary btn-small"
                    disabled={i === 0}
                    onClick={() => setNewRack(moveShelf(newRack, i, -1))}
                    aria-label={t('racks.cabinetShelfMoveUp', { n: numberOf(i), defaultValue: 'Move shelf {{n}} up' })}
                  >↑</button>
                  <button
                    type="button" className="btn btn-secondary btn-small"
                    disabled={i === shelfRows.length - 1}
                    onClick={() => setNewRack(moveShelf(newRack, i, 1))}
                    aria-label={t('racks.cabinetShelfMoveDown', { n: numberOf(i), defaultValue: 'Move shelf {{n}} down' })}
                  >↓</button>
                  <button
                    type="button" className="btn btn-secondary btn-small"
                    disabled={shelfRows.length === 1 || (usage[i]?.held || 0) > 0}
                    onClick={() => setNewRack(removeShelf(newRack, i))}
                    aria-label={t('racks.cabinetShelfRemove', { n: numberOf(i), defaultValue: 'Remove shelf {{n}}' })}
                  >✕</button>
                </span>
              )}
              {editing && <span className="rack-shelf-break" aria-hidden="true" />}
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <IntegerField
                  min={1} max={CABINET_MAX_ROWS_PER_SHELF}
                  value={v}
                  onCommit={(rows) => setRow(i, rows)}
                  style={{ width: '4.2rem' }}
                  aria-label={`${nameOf(i)} ${t('racks.cabinetShelfRowsShort', 'rows')}`}
                />
                <span>{t('racks.cabinetShelfRowsShort', 'rows')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <IntegerField
                  min={1} max={newRack.cols || 1}
                  value={shelfCols[i]}
                  onCommit={(across) => setWidth(i, across)}
                  style={{ width: '4.2rem' }}
                  aria-label={`${nameOf(i)} ${t('racks.cabinetShelfAcrossShort', 'across')}`}
                />
                <span>{t('racks.cabinetShelfAcrossShort', 'across')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <input
                  type="checkbox"
                  checked={shelfAlt[i]}
                  onChange={(e) => setPattern(i, e.target.checked)}
                  aria-label={`${nameOf(i)} ${t('racks.cabinetShelfAlternateShort', '6 / 5 alternating')}`}
                />
                <span>{t('racks.cabinetShelfAlternateShort', '6 / 5 alternating')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <input
                  type="checkbox"
                  checked={shelfDeep[i]}
                  onChange={(e) => setDeep(i, e.target.checked)}
                  aria-label={`${nameOf(i)} ${t('racks.cabinetShelfTwoDeepShort', 'two deep')}`}
                />
                <span>{t('racks.cabinetShelfTwoDeepShort', 'two deep')}</span>
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <span>{t('racks.cabinetShelfSidewaysShort', 'bottles lie')}</span>
                <select
                  value={shelfSide[i]}
                  onChange={(e) => setSide(i, e.target.value)}
                  aria-label={`${nameOf(i)} ${t('racks.cabinetShelfSidewaysShort', 'bottles lie')}`}
                >
                  <option value="">{t('racks.cabinetSidewaysNone', 'front to back')}</option>
                  <option value="front">{t('racks.cabinetSidewaysFront', 'one across the front')}</option>
                  <option value="all">{t('racks.cabinetSidewaysAll', 'all across')}</option>
                </select>
              </label>
              {editing && (usage[i]?.lost.length || 0) > 0 && (
                <span className="rack-shelf-warning" role="status">
                  {t('racks.cabinetShelfLost', {
                    count: usage[i].lost.length,
                    slots: `${usage[i].lost.slice(0, LOST_SLOTS_SHOWN).join(', ')}${usage[i].lost.length > LOST_SLOTS_SHOWN ? ', …' : ''}`,
                  })}
                </span>
              )}
            </div>
          ))}
        </div>
        {editing && (
          <div>
            <button
              type="button" className="btn btn-secondary btn-small"
              disabled={shelfRows.length >= CABINET_MAX_SHELVES}
              onClick={() => setNewRack(addShelf(newRack))}
            >
              {t('racks.cabinetShelfAdd', 'Add a shelf')}
            </button>
          </div>
        )}
        <small className="rack-field-hint">
          {editing ? `${t('racks.cabinetShelfEditHelp', 'The arrows move a shelf up or down, with its bottles. A shelf can be removed once it holds no bottles. A new shelf is added at the bottom.')} ` : ''}
          {t('racks.cabinetShelfRowsHelp', 'Rows: 1 = a sliding shelf with a single row, more = a stacking bay. Across: a shelf narrower than the cabinet is drawn centred. Alternating: the rows of that shelf go full width, one fewer, full width … (6 in front of 5, then 5 in front of 6). The maker\'s presets fill this in; change any shelf to match how you load yours.')}
          {` ${t('racks.cabinetShelfTwoDeepHelp', 'Two deep: the bottles of that shelf lie neck to neck, two rows per level. Untick it for a shelf that holds one row per level.')}`}
          {` ${t('racks.cabinetSidewaysHelp', 'Bottles lie: front to back, one bottle lying across the front of the others (as in a slim fridge), or all lying across (as in a bottom bin). On a one-deep shelf stacked in levels, the level above a bottle lying across rests on the bottles behind it, so it holds one fewer. Otherwise the number of bottles and the slot numbers stay the same.')}`}
        </small>
      </div>

      <div className="form-group">
        <label>
          <input
            type="checkbox"
            checked={twoDeep}
            onChange={(e) => {
              // The cabinet-wide setting: every shelf follows it until one is changed.
              setNewRack({ ...newRack, typeConfig: { ...newRack.typeConfig, twoDeep: e.target.checked, shelfTwoDeep: undefined } });
            }}
          />
          {' '}{t('racks.cabinetTwoDeepLabel', 'Two deep (neck to neck)')}
        </label>
        <small className="rack-field-hint">
          {t('racks.cabinetTwoDeepWhat', 'Bottles lie neck to neck, two rows per level. On most shelves this changes only how the cabinet is drawn. On a shelf whose rows alternate, or with a bottle across the front of a stacked shelf, it also changes how many bottles the shelf holds.')}
          {` ${t('racks.cabinetTwoDeepEveryShelf', 'Sets every shelf at once; change single shelves above.')}`}
        </small>
      </div>

      <div className="form-group">
        <label>
          <input
            type="checkbox"
            checked={alternate}
            onChange={(e) => {
              // The cabinet-wide setting: every shelf follows it until one is changed.
              setShelf({ alternate: e.target.checked, shelfAlternate: undefined });
            }}
          />
          {' '}{t('racks.cabinetAlternateLabel', 'Rows alternate in width on every shelf (6 / 5 / 6 …)')}
        </label>
        <small className="rack-field-hint">
          {t('racks.cabinetAlternateEveryShelfHelp', 'The first level holds a full row in front of one bottle fewer behind it; the level above nests in its grooves, one fewer in front of a full row, and so on — the honeycomb of a Liebherr GrandCru shelf. Sets every shelf at once; untick single shelves above. This changes how many bottles the cabinet holds.')}
        </small>
      </div>

      <div className="form-group">
        <label>
          <input
            type="checkbox"
            checked={stagger}
            disabled={allAlternate}
            onChange={(e) => setNewRack({ ...newRack, typeConfig: { ...newRack.typeConfig, stagger: e.target.checked } })}
          />
          {' '}{t('racks.cabinetStaggerLabel', 'Stacked rows nest (staggered)')}
        </label>
        <small className="rack-field-hint">
          {allAlternate
            ? t('racks.cabinetAlternateNests', 'Rows that alternate in width always nest: each narrow row lies in the grooves of the wide row below it.')
            : t('racks.cabinetStaggerHelp', 'Each stacked row sits in the grooves of the row below, offset half a bottle, the way bottles actually stack on a shelf. Turn it off for rows stacked squarely on top of each other. Drawing only — the number of bottles is the same.')}
        </small>
      </div>

      <div className="form-group">
        <label>
          <input
            type="checkbox"
            checked={headToTail}
            disabled={!anyOneDeep}
            onChange={(e) => setNewRack({ ...newRack, typeConfig: { ...newRack.typeConfig, headToTail: e.target.checked } })}
          />
          {' '}{t('racks.cabinetHeadToTailLabel', 'Bottles lie head to tail')}
        </label>
        <small className="rack-field-hint">
          {!anyOneDeep
            ? t('racks.cabinetHeadToTailNeedsSingle', 'Head to tail is for bottles that lie one deep: untick Two deep first.')
            : t('racks.cabinetHeadToTailHelp', 'For bottles that lie one deep, base forward and neck forward in turn, so a row fits more. Every other bottle is drawn neck forward. Drawing only — the number of bottles and the slot numbers stay the same.')}
        </small>
      </div>
    </>
  );
}
