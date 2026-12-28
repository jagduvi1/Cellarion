import { useState, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import useSlotDrag from '../../hooks/useSlotDrag';
import { isReserved } from '../../utils/reservation';
import { swatchType, RACK_COLOURS } from '../../utils/wineColour';
import { ReservedRibbon } from './RackRenderer';
import {
  cabinetBays, cabinetBayUnits, cabinetRowWidth, cabinetBayOpts, cabinetRowOffset, cabinetHeadToTail, cabinetNeckForward,
  cabinetSlotSideways, cabinetNeckIndex, cabinetShelfTwoDeep, cabinetRowLevel, cabinetRowIsBack, cabinetBayLevels,
} from '../../utils/rackLayouts';
import './ShelfView.css';
import { formatVintage } from '../../utils/vintage';
import { shelfNumber } from '../../utils/shelfNumber';

const WINE_COLORS = RACK_COLOURS;

const BOTTLE_RX = 16; // horizontal radius (oval — top-down silhouette)
const BOTTLE_RY = 22; // vertical radius (longer axis = bottle length)
const BOTTLE_GAP = 8;  // gap between bottles in a row
// A bottle lying across the shelf (typeConfig.shelfSideways): the oval turned,
// as wide as one bottle pitch so it never touches its neighbours.
const SIDE_RX = (BOTTLE_RX * 2 + BOTTLE_GAP) / 2;
const SIDE_RY = 13;
const SHELF_PAD_Y = 12;
// The column of shelf names: as wide as "Shelf 10" needs, wider where a
// language has a longer word (the SVG cuts off what runs past its edge).
const SHELF_LABEL_MIN_W = 64;
const SHELF_LABEL_CHAR_W = 6;
// The narrowest shelf band that still fits the "no back row" note.
const NO_BACK_LABEL_MIN_W = 150;

/**
 * "Shelf view" of a shelf rack or a wine cabinet. Shelf racks: bottles as
 * ovals from above, one row per shelf, with a Front/Back toggle for racks
 * that have a back row. Cabinets: each shelf is a bay of stacked rows (row 1
 * on the plank, higher levels above it); the Front/Back toggle picks the
 * front or back row of every level of the shelves that lie two deep. A
 * one-deep shelf has no back row: the back view shows it empty and says so.
 *
 * The top of the picture is the top of the furniture. The number beside a
 * shelf is counted from the end the rack says (utils/shelfNumber).
 *
 * Falls back to a friendly message for other rack types.
 */
export default function ShelfView({ rack, activePosition, highlightPos, onSlotClick, getSlotStyle, onSlotMove }) {
  const { t } = useTranslation();
  const [layerMode, setLayerMode] = useState('front');
  const svgRef = useRef(null);
  // All hooks must run before the non-shelf early return below, or a rack
  // type change on a mounted instance breaks the Rules of Hooks.
  const slotMap = useMemo(() => {
    const m = {};
    for (const s of (rack?.slots || [])) m[s.position] = s;
    return m;
  }, [rack?.slots]);

  const disabledSet = useMemo(
    () => new Set(rack?.disabledPositions || []),
    [rack?.disabledPositions]
  );

  const isShelf = rack?.type === 'shelf';
  const isCabinet = rack?.type === 'cabinet';
  const cols = rack?.cols || 0;
  const backCols = rack?.typeConfig?.backCols || 0;
  const bpc = rack?.typeConfig?.bottlesPerCell || 1;
  const rows = rack?.rows || 0;
  const stagger = rack?.typeConfig?.stagger !== false;
  const headToTail = rack?.typeConfig?.headToTail === true;
  // A cabinet has a back view when some shelf lies two deep.
  const deepKey = isCabinet ? cabinetShelfTwoDeep(rows, rack?.typeConfig).join() : '';
  const hasBack = isCabinet ? deepKey.includes('true') : backCols > 0;
  // The layer drawn: the picked one, or the front when the rack has no back
  // (the pick may be left from a rack that had one).
  const layer = hasBack ? layerMode : 'front';
  // Ovals per row on the active layer (drives the "no cells" message + width).
  const layerCols = isCabinet ? cols : (layer === 'front' ? cols : backCols);
  const rowPitch = BOTTLE_RY * 2 + BOTTLE_GAP;
  const colPitch = BOTTLE_RX * 2 + BOTTLE_GAP;
  const shelfName = (index) => t('racks.cabinetShelfN', { n: shelfNumber(index, rows, rack?.shelfOneAt) });
  const labelW = Math.max(SHELF_LABEL_MIN_W, ...Array.from({ length: rows }, (_, i) => shelfName(i).length * SHELF_LABEL_CHAR_W + 14));

  // Per-shelf geometry for the active layer — every slot with its own centre.
  // Display order: the top shelf (index 0) at the top of the SVG, the way a
  // user faces the cabinet, whichever end its numbers are counted from.
  // Position MAPPING: positions count from the top, matching the Compact and
  // 3D views (position 1 = top-left of the rack), so the top shelf shows the
  // LOW positions. Cabinet bays follow rackLayouts.cabinetLayout's contract:
  // position = cols × Σ shelfRows[k<i] + (row − 1) × cols + slot, row 1 on
  // the plank; a two-deep bay pairs odd (front) and even (back) rows per
  // level. On an alternating bay the rows are cols / cols−1 wide in turn, so
  // the position simply runs on row by row (Σ earlier widths + slot).
  const geometry = useMemo(() => {
    const slotX = (c) => labelW + BOTTLE_GAP + BOTTLE_RX + c * (BOTTLE_RX * 2 + BOTTLE_GAP);
    const shelves = [];
    let y = 0;
    let perRow = 1;
    if (isCabinet) {
      const bays = cabinetBays(rows, cols, rack?.typeConfig);
      const drawOpts = { stagger, backOffset: false };
      // The view is as wide as the widest bay; narrower bays sit centred.
      const units = Math.max(1, ...bays.map((b) => cabinetBayUnits(b, drawOpts)));
      perRow = units;
      let pos = 0; // positions handed out so far (rows on the other layer included)
      bays.forEach((bay, i) => {
        const rowCount = bay.rows;
        const levels = cabinetBayLevels(bay);
        const height = SHELF_PAD_Y * 2 + levels * rowPitch - BOTTLE_GAP;
        const x0 =((units - cabinetBayUnits(bay, drawOpts)) / 2) * colPitch;
        const bayHeadToTail = cabinetHeadToTail(rack?.typeConfig, bay);
        const slots = [];
        for (let r = 1; r <= rowCount; r++) {
          const width = cabinetRowWidth(r, bay.cols, cabinetBayOpts(bay));
          const start = pos;
          pos += width;
          // The front view draws every front row, the back view every back
          // row: a one-deep bay has front rows only.
          if ((layer === 'back') !== cabinetRowIsBack(bay, r)) continue;
          const level = cabinetRowLevel(bay, r);
          const cy = height - SHELF_PAD_Y - BOTTLE_RY - (level - 1) * rowPitch;
          // Nested levels alternate half a bottle left and right; on an
          // alternating bay it is the narrow rows that sit offset; a level
          // resting behind a bottle across the front also skips that
          // bottle's cell (rackLayouts.cabinetRowOffset).
          const nudge = cabinetRowOffset(bay, r, { stagger }) * colPitch;
          for (let c = 0; c < width; c++) {
            // Head to tail: every other bottle lies neck forward (drawn flipped).
            // A bottle lying across the shelf is drawn turned, in its cell.
            const sideways = cabinetSlotSideways(bay, r, c);
            slots.push({
              position: start + c + 1, cx: x0 + slotX(c) + nudge, cy, sideways,
              neck: bayHeadToTail && !sideways && cabinetNeckForward(cabinetNeckIndex(bay, r, c)),
            });
          }
        }
        shelves.push({ index: i, y, height, slots, noBackRow: layer === 'back' && !bay.twoDeep });
        y += height;
      });
    } else {
      const slotsPerShelf = (cols + backCols) * bpc;
      const count = (layer === 'front' ? cols : backCols) * bpc;
      const offset = layer === 'front' ? 0 : cols * bpc;
      const height = BOTTLE_RY * 2 + SHELF_PAD_Y * 2;
      perRow = Math.max(1, count);
      for (let displayIdx = 0; displayIdx < rows; displayIdx++) {
        const shelfBase = displayIdx * slotsPerShelf;
        const slots = [];
        for (let c = 1; c <= count; c++) {
          slots.push({ position: shelfBase + offset + c, cx: slotX(c - 1), cy: height / 2 });
        }
        shelves.push({ index: displayIdx, y, height, slots });
        y += height;
      }
    }
    // For a cabinet perRow already counts the half bottle a nested bay pokes
    // out (cabinetBayUnits; the back row sits straight behind the front here).
    const width = labelW + BOTTLE_GAP + perRow * (BOTTLE_RX * 2 + BOTTLE_GAP);
    return { shelves, width, height: y };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isCabinet, rows, cols, backCols, bpc, deepKey, stagger, headToTail, layer, rack?.typeConfig?.shelfRows,
    rack?.typeConfig?.shelfCols, rack?.typeConfig?.shelfAlternate, rack?.typeConfig?.shelfSideways, rack?.typeConfig?.alternate, rowPitch, colPitch, labelW]);

  // Absolute svg coords of every visible oval on the active layer — the
  // drag hit map (mirrors the geometry in the render loop below).
  const slotCenters = useMemo(() => {
    const centers = [];
    for (const sh of geometry.shelves) {
      for (const sl of sh.slots) centers.push({ position: sl.position, cx: sl.cx, cy: sh.y + sl.cy, r: BOTTLE_RY });
    }
    return centers;
  }, [geometry]);

  const { drag, startDrag, shouldSuppressClick } = useSlotDrag({
    svgRef,
    slotCenters,
    isValidTarget: (pos) => !disabledSet.has(pos),
    onMove: onSlotMove,
    enabled: !!onSlotMove && (isShelf || isCabinet),
  });

  // A click that lands right after a drop must not open the slot popup.
  const handleSlotClick = (pos, slotData) => {
    if (shouldSuppressClick()) return;
    if (onSlotClick) onSlotClick(pos, slotData);
  };

  // position → zone color, for the soft halos behind the ovals
  const zoneColorByPos = useMemo(() => {
    const m = new Map();
    for (const z of rack?.zones || []) {
      for (const p of z.positions || []) m.set(p, z.color || '#888888');
    }
    return m;
  }, [rack?.zones]);

  if (!isShelf && !isCabinet) {
    return (
      <div className="shelf-view-empty">
        Shelf view is only available for Open Shelf and Wine cabinet racks. Switch back to the compact view to see this rack.
      </div>
    );
  }

  const shelves = geometry.shelves.map((sh) => ({
    ...sh,
    slots: sh.slots.map((sl) => ({ ...sl, slot: slotMap[sl.position] || null })),
  }));

  return (
    <div className="shelf-view">
      {hasBack && (
        <div className="shelf-view-toolbar">
          <div className="shelf-view-tabs" role="tablist">
            <button
              role="tab"
              aria-selected={layer === 'front'}
              className={`shelf-view-tab ${layer === 'front' ? 'active' : ''}`}
              onClick={() => setLayerMode('front')}
            >
              Front view
            </button>
            <button
              role="tab"
              aria-selected={layer === 'back'}
              className={`shelf-view-tab ${layer === 'back' ? 'active' : ''}`}
              onClick={() => setLayerMode('back')}
            >
              Back view
            </button>
          </div>
          <div className="shelf-view-hint">
            {isCabinet
              ? (layer === 'front'
                ? 'Front of the cabinet — the front row of every level'
                : 'Front of the cabinet — the back row behind the front bottles')
              : `Top-down view — bottle necks toward ${layer === 'front' ? 'you' : 'the back of the rack'}`}
          </div>
        </div>
      )}

      {layerCols === 0 ? (
        <div className="shelf-view-empty">This shelf has no {layer} cells.</div>
      ) : (
        <svg
          ref={svgRef}
          className={`shelf-view-svg ${drag ? 'shelf-view-svg--dragging' : ''}`}
          viewBox={`0 0 ${geometry.width} ${geometry.height}`}
          width="100%"
        >
          {shelves.map(shelf => (
            <g key={shelf.index} transform={`translate(0, ${shelf.y})`}>
              <rect
                x={labelW - 4}
                y={SHELF_PAD_Y / 2}
                width={geometry.width - labelW}
                height={shelf.height - SHELF_PAD_Y}
                rx={6}
                fill="#D4BA94"
                stroke="#B89A6E"
                strokeWidth={1}
                opacity={shelf.noBackRow ? 0.25 : 0.55}
              />
              <text
                x={labelW - 12}
                y={shelf.height / 2}
                textAnchor="end"
                dominantBaseline="central"
                className="shelf-view-shelf-label"
              >
                {shelfName(shelf.index)}
              </text>
              {/* A one-deep shelf in the back view: nothing lies behind its
                  bottles. Said in words where the band has room for them. */}
              {shelf.noBackRow && geometry.width - labelW >= NO_BACK_LABEL_MIN_W && (
                <text
                  x={(labelW + geometry.width) / 2}
                  y={shelf.height / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="shelf-view-no-back"
                >
                  {t('rackView.noBackRow', 'One deep: no back row')}
                </text>
              )}
              {shelf.slots.map((s) => {
                const { cx, cy } = s;
                return (
                  <BottleOval
                    key={s.position}
                    cx={cx}
                    cy={cy}
                    neck={!!s.neck}
                    sideways={!!s.sideways}
                    slot={s.slot}
                    position={s.position}
                    disabled={disabledSet.has(s.position)}
                    isActive={activePosition === s.position}
                    isHighlight={highlightPos === s.position}
                    onClick={() => handleSlotClick(s.position, s.slot || null)}
                    getSlotStyle={getSlotStyle}
                    onDragStart={onSlotMove ? startDrag : undefined}
                    isDragOrigin={drag?.from === s.position}
                    isDragTarget={drag?.over === s.position}
                    zoneColor={zoneColorByPos.get(s.position) || null}
                  />
                );
              })}
            </g>
          ))}

          {/* Drag ghost — a floating oval that follows the pointer */}
          {drag && (() => {
            const originSlot = slotMap[drag.from];
            const wineType = swatchType(originSlot?.bottle?.wineDefinition, 'red');
            const colors = WINE_COLORS[wineType] || WINE_COLORS.red;
            const custom = getSlotStyle && originSlot ? getSlotStyle(originSlot) : null;
            return (
              <g pointerEvents="none">
                <ellipse cx={drag.x + 0.5} cy={drag.y + 1.5} rx={BOTTLE_RX} ry={BOTTLE_RY} fill="rgba(0,0,0,0.12)" />
                <ellipse
                  cx={drag.x} cy={drag.y}
                  rx={BOTTLE_RX} ry={BOTTLE_RY}
                  fill={custom?.fill || colors.fill}
                  stroke={custom?.stroke || colors.stroke}
                  strokeWidth={1.5}
                  opacity={0.85}
                />
              </g>
            );
          })()}
        </svg>
      )}
    </div>
  );
}

function BottleOval({ cx, cy, neck = false, sideways = false, slot, position, disabled, isActive, isHighlight, onClick, getSlotStyle, onDragStart, isDragOrigin, isDragTarget, zoneColor }) {
  const { t } = useTranslation();
  const bottle = slot?.bottle;
  const wine = bottle?.wineDefinition;
  const wineType = swatchType(wine, 'red');
  const colors = bottle ? (WINE_COLORS[wineType] || WINE_COLORS.red) : null;
  const filled = !!bottle;
  // Lens/search style: overrides fill/stroke/text for filled ovals, dims
  // non-matching slots while a search is active.
  const custom = getSlotStyle ? getSlotStyle(slot || null) : null;
  // Drag origin fades harder than a search dim so the "lifted" bottle reads
  // as coming from that slot.
  const dimStyle = isDragOrigin ? { opacity: 0.3 } : custom?.dim ? { opacity: 0.22 } : null;
  const draggable = !!(filled && onDragStart);
  // A bottle lying across the shelf: the oval turns, its long axis across.
  const rx = sideways ? SIDE_RX : BOTTLE_RX;
  const ry = sideways ? SIDE_RY : BOTTLE_RY;

  // Disabled (unusable) position: greyed oval with a subtle diagonal cross.
  // Still clickable so editors can re-enable it from the slot popup.
  if (disabled) {
    const dx = rx * 0.5;
    const dy = ry * 0.5;
    return (
      <g
        onClick={onClick}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onClick?.()}
        role="button"
        tabIndex={0}
        className="shelf-view-bottle disabled"
        aria-label={t('racks.disabledSlotLabel', 'Disabled slot {{position}}', { position })}
        style={{ cursor: 'default', ...dimStyle }}
      >
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill="rgba(90, 74, 56, 0.12)"
          stroke="#A89880"
          strokeWidth={1.5}
        />
        <line x1={cx - dx} y1={cy - dy} x2={cx + dx} y2={cy + dy}
          stroke="rgba(90, 74, 56, 0.45)" strokeWidth={1.5} strokeLinecap="round" pointerEvents="none" />
        <line x1={cx - dx} y1={cy + dy} x2={cx + dx} y2={cy - dy}
          stroke="rgba(90, 74, 56, 0.45)" strokeWidth={1.5} strokeLinecap="round" pointerEvents="none" />
      </g>
    );
  }

  const fillColor = filled ? (custom?.fill || colors.fill) : 'transparent';
  const strokeColor = filled ? (custom?.stroke || colors.stroke) : '#B09060';
  const textColor = custom?.text || colors?.text;
  // A neck-forward bottle (head-to-tail cabinet) is drawn upside down: its
  // neck mark at the other end of the oval.
  const flip = neck ? -1 : 1;

  return (
    <g
      onClick={onClick}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onClick?.()}
      onPointerDown={draggable ? (e) => onDragStart(e, position) : undefined}
      role="button"
      tabIndex={0}
      className={`shelf-view-bottle ${filled ? 'filled' : 'empty'} ${isActive ? 'active' : ''} ${isHighlight ? 'highlight' : ''}`}
      aria-label={filled
        ? `${wine?.name || 'Wine'} ${formatVintage(bottle?.vintage, t)}${neck ? `, ${t('rackView.neckForwardAria', 'neck forward')}` : ''}${sideways ? `, ${t('rackView.sidewaysAria', 'lying across')}` : ''}${isReserved(bottle) ? ` — ${t('rackView.reservedAria', 'reserved')}` : ''}`
        : `Empty slot ${position}${sideways ? `, ${t('rackView.sidewaysAria', 'lying across')}` : ''}`}
      style={{ ...(draggable ? { cursor: 'grab' } : null), ...dimStyle }}
    >
      {zoneColor && (
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx + 4}
          ry={ry + 4}
          fill={zoneColor}
          opacity={0.3}
          pointerEvents="none"
        />
      )}
      <ellipse
        cx={cx + 0.5}
        cy={cy + 1}
        rx={rx}
        ry={ry}
        fill="rgba(0,0,0,0.10)"
        pointerEvents="none"
      />
      <ellipse
        cx={cx}
        cy={cy}
        rx={rx}
        ry={ry}
        fill={fillColor}
        stroke={strokeColor}
        strokeWidth={isActive || isHighlight ? 2.5 : 1.5}
        strokeDasharray={filled ? null : '3 2'}
      />
      {filled && (sideways ? (
        // Lying across: the neck mark at the right-hand end.
        <ellipse
          cx={cx + rx * 0.55}
          cy={cy}
          rx={BOTTLE_RX * 0.35}
          ry={BOTTLE_RX * 0.42}
          fill="rgba(0,0,0,0.35)"
          pointerEvents="none"
        />
      ) : (
        <ellipse
          cx={cx}
          cy={cy - flip * BOTTLE_RY * 0.45}
          rx={BOTTLE_RX * 0.42}
          ry={BOTTLE_RX * 0.35}
          fill="rgba(0,0,0,0.35)"
          pointerEvents="none"
        />
      ))}
      {filled && isReserved(bottle) && <ReservedRibbon cx={cx} cy={cy} r={BOTTLE_RY * 0.9} />}
      {filled && bottle?.vintage && bottle.vintage !== 'NV' && (
        <text
          x={sideways ? cx - rx * 0.15 : cx}
          y={sideways ? cy : cy + flip * BOTTLE_RY * 0.15}
          textAnchor="middle"
          dominantBaseline="central"
          className="shelf-view-vintage"
          fill={textColor}
        >
          {formatVintage(bottle.vintage, t)}
        </text>
      )}
      {!filled && (
        <text
          x={cx}
          y={cy}
          textAnchor="middle"
          dominantBaseline="central"
          className="shelf-view-empty-num"
        >
          {position}
        </text>
      )}
      {isDragTarget && (
        <ellipse
          cx={cx} cy={cy}
          rx={rx + 3} ry={ry + 3}
          fill="none"
          stroke="#7A1E2D"
          strokeWidth={2.5}
          strokeDasharray="5 3"
        />
      )}
    </g>
  );
}
