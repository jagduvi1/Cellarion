import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { computeLayout, computeModularLayout, SLOT_RADIUS, SLOT_HIT_FACTOR, minSlotDistance, multiBottleCells } from '../../utils/rackLayouts';
import useSlotDrag from '../../hooks/useSlotDrag';
import WallDecor from './WallDecor';
import { isReserved } from '../../utils/reservation';
import { swatchType } from '../../utils/wineColour';
import './RackRenderer.css';
import { formatVintage } from '../../utils/vintage';

const WINE_COLORS = {
  red:       { fill: '#8A1028', stroke: '#6A0820' },
  white:     { fill: '#C8B850', stroke: '#A09838' },
  rosé:      { fill: '#D06888', stroke: '#A04868' },
  sparkling: { fill: '#88A848', stroke: '#688830' },
  dessert:   { fill: '#A06020', stroke: '#805018' },
  fortified: { fill: '#7A3010', stroke: '#5A2008' },
  other:     { fill: '#9A9A9A', stroke: '#707070' }, // not wine (cider, beer, spirits)
};

const EMPTY_FILL   = '#C4A478';
const EMPTY_STROKE  = '#B09060';
const ACTIVE_STROKE = '#7A1E2D';
const WOOD_BG       = '#DCC8A4';
// A wall's slots are never drawn smaller than 16 px across (see the svg below).
const WALL_MIN_SCALE = 16 / (SLOT_RADIUS * 2);
const WOOD_FRAME    = '#C8AD82';
const SHELF_COLOR   = '#D4BA94';
// Disabled (unusable) slots — muted, greyed-out wood tones
const DISABLED_FILL   = '#BFB09A';
const DISABLED_STROKE = '#A89880';
const DISABLED_CROSS  = 'rgba(90, 74, 56, 0.45)';

/** Wood-tone cell tray colour — slightly darker than the rack background */
const CELL_TRAY_FILL = '#C8AD82';
const CELL_TRAY_STROKE = '#A89070';

export default function RackRenderer({
  rack,
  canEdit,
  activeRackId,
  activePosition,
  highlightPos,
  onSlotClick,
  onSlotMove,
  onDelete,
  onNfcLink,
  onZones,
  onEdit,
  getSlotStyle,
  zoneLights,
}) {
  const { t } = useTranslation();
  const svgRef = useRef(null);
  const isModular = rack.isModular && rack.modules?.length > 0;
  const layout = useMemo(
    () => isModular
      ? computeModularLayout(rack.modules)
      : computeLayout(rack.type || 'grid', rack.rows, rack.cols, rack.typeConfig),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isModular, rack.modules, rack.type, rack.rows, rack.cols, rack.typeConfig]
  );

  const slotMap = useMemo(() => {
    const m = {};
    (rack.slots || []).forEach(s => { m[s.position] = s; });
    return m;
  }, [rack.slots]);

  const disabledSet = useMemo(
    () => new Set(rack.disabledPositions || []),
    [rack.disabledPositions]
  );

  const activePos = activeRackId === rack._id ? activePosition : null;
  const R = SLOT_RADIUS;

  // On a phone a slot is small (an 8-column rack: ~30 px) and the gap between
  // two is dead space. On a touch screen each slot also answers taps a little
  // beyond its circle, invisibly (the same forgiveness a dragged bottle's drop
  // gets), up to half the way to its nearest neighbour — never into it. One
  // bottle per cell and no back row only (sub-circles and back slots sit too
  // close); racks whose slots are tighter than that keep the circle.
  const hitR = useMemo(() => {
    if ((layout.bottlesPerCell || 1) !== 1 || layout.backRadius) return null;
    const r = Math.min(R * SLOT_HIT_FACTOR, minSlotDistance(layout.slots) / 2);
    return r > R ? r : null;
  }, [layout, R]);

  // Multi-bottle cells (bottlesPerCell > 1), fanned out; null otherwise.
  const cells = useMemo(() => multiBottleCells(layout), [layout]);

  // Actual rendered slot centers (mirrors the render logic below, including
  // the sub-circle offsets of multi-bottle cells) — the drag hit map.
  const slotCenters = useMemo(() => {
    const backR = layout.backRadius;
    if (!cells) {
      return layout.slots.map(s => ({
        position: s.position, cx: s.cx, cy: s.cy, r: s.isBack && backR ? backR : R,
        ...(s.isSideways ? { isSideways: true } : {}),
      }));
    }
    return cells.flatMap(cell => cell.bottles.map(b => ({ position: b.position, cx: b.cx, cy: b.cy, r: cell.r })));
  }, [layout, cells, R]);

  const { drag, startDrag, shouldSuppressClick } = useSlotDrag({
    svgRef,
    slotCenters,
    isValidTarget: (pos) => !disabledSet.has(pos),
    onMove: onSlotMove,
    enabled: !!onSlotMove,
  });

  // position → zone color, for the soft halos behind the slots
  const zoneColorByPos = useMemo(() => {
    const m = new Map();
    for (const z of rack.zones || []) {
      for (const p of z.positions || []) m.set(p, z.color || '#888888');
    }
    return m;
  }, [rack.zones]);

  // A click that lands right after a drop must not open the slot popup.
  const handleSlotClick = (pos, slotData) => {
    if (shouldSuppressClick()) return;
    onSlotClick(pos, slotData);
  };

  return (
    <div className="rack-container card">
      <div className="rack-header">
        <div>
          <h2>
            {rack.name}
            {rack.group && <span className="rack-group-badge">{rack.group}</span>}
          </h2>
          <span className="rack-dims">
            {isModular ? (
              <span className="rack-type-badge">{t('racks.modular')}</span>
            ) : rack.type && rack.type !== 'grid' ? (
              <span className="rack-type-badge">{t(`racks.type_${rack.type}`)}</span>
            ) : null}
            {t('racks.filled', { filled: (rack.slots || []).length, total: layout.totalSlots - disabledSet.size })}
          </span>
        </div>
        <div className="rack-header-actions">
          {canEdit && onEdit && (
            <button
              className="rack-icon-btn"
              onClick={onEdit}
              title={layout.wall ? t('racks.wall.editRack', 'Rename, group or change this wall') : t('racks.editRack', 'Rename or group this rack')}
              aria-label={layout.wall ? t('racks.wall.editRack', 'Rename, group or change this wall') : t('racks.editRack', 'Rename or group this rack')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" /></svg>
            </button>
          )}
          {canEdit && onZones && (
            <button
              className={`rack-icon-btn ${(rack.zones || []).length > 0 ? 'rack-icon-btn--active' : ''}`}
              onClick={onZones}
              title={t('zones.editBtn', 'Rack zones')}
              aria-label={t('zones.editBtn', 'Rack zones')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 3h7v7H3z" /><path d="M14 3h7v7h-7z" /><path d="M3 14h7v7H3z" /><path d="M14 14h7v7h-7z" />
              </svg>
            </button>
          )}
          {canEdit && onNfcLink && (
            <button
              className={`rack-icon-btn ${rack.rfidTag ? 'rack-icon-btn--active' : ''}`}
              onClick={onNfcLink}
              title={rack.rfidTag ? t('racks.nfcLinked') : t('racks.nfcLink')}
              aria-label={rack.rfidTag ? t('racks.nfcLinked') : t('racks.nfcLink')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 8.32a7.43 7.43 0 0 1 0 7.36" /><path d="M9.46 6.21a11.76 11.76 0 0 1 0 11.58" /><path d="M12.91 4.1a15.91 15.91 0 0 1 .01 15.8" /><path d="M16.37 2a20.16 20.16 0 0 1 0 20" />
              </svg>
            </button>
          )}
          {canEdit && (
            <button
              className="rack-icon-btn rack-icon-btn--danger"
              onClick={onDelete}
              title={t('racks.deleteRack')}
              aria-label={t('racks.deleteRack')}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6" /><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {(rack.zones || []).length > 0 && (
        <div className="rack-zone-chips">
          {rack.zones.map((z, i) => {
            const chip = (
              <>
                <span className="rack-zone-dot" style={{ background: z.color || '#888' }} />
                {z.name}
                <span className="rack-zone-count">{z.positions?.length || 0}</span>
              </>
            );
            // While the cellar's lights follow the screen (cellar lights,
            // useLightsLens zonesFor), a zone is a button that shows it there.
            return zoneLights ? (
              <button
                key={`${z.name}-${i}`}
                type="button"
                className="rack-zone-chip rack-zone-chip--lights"
                aria-pressed={zoneLights.active === z.name}
                onClick={() => zoneLights.toggle(z.name)}
                title={t('cellarLights.zoneHint', 'Show this zone on the lights')}
              >
                {chip}
              </button>
            ) : (
              <span key={`${z.name}-${i}`} className="rack-zone-chip">{chip}</span>
            );
          })}
        </div>
      )}

      <div className="rack-svg-wrapper">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${layout.viewBox.width} ${layout.viewBox.height}`}
          className={`rack-svg ${drag ? 'rack-svg--dragging' : ''}`}
          // A wall is drawn true to scale, so a wide one would shrink its slots
          // to a few pixels on a narrow screen. It keeps a least size and the
          // wrapper scrolls sideways.
          style={layout.wall ? {
            minWidth: `${Math.round(layout.viewBox.width * WALL_MIN_SCALE)}px`,
            minHeight: `${Math.round(layout.viewBox.height * WALL_MIN_SCALE)}px`,
          } : undefined}
          role="group"
          aria-label={t('racks.rackLabel', '{{name}} rack', { name: rack.name })}
        >
          <defs>
            {/* Subtle wood grain pattern */}
            <pattern id="wood-grain" patternUnits="userSpaceOnUse" width="200" height="6">
              <rect width="200" height="6" fill={WOOD_BG} />
              <line x1="0" y1="3" x2="200" y2="3.5" stroke="rgba(160,130,80,0.15)" strokeWidth="0.8" />
            </pattern>
          </defs>

          {/* A wall is its boxes: each has its own wood and frame, and the
              cells no box covers stay open. Every other rack is one panel. */}
          {layout.wall ? (
            <WallDecor wall={layout.wall} fill="url(#wood-grain)" />
          ) : (
            <>
              {/* Wood background with grain */}
              <rect
                x={0} y={0}
                width={layout.viewBox.width}
                height={layout.viewBox.height}
                rx={8}
                fill="url(#wood-grain)"
              />

              {/* Frame border */}
              <rect
                x={1} y={1}
                width={layout.viewBox.width - 2}
                height={layout.viewBox.height - 2}
                rx={7}
                fill="none"
                stroke={WOOD_FRAME}
                strokeWidth={3}
              />
            </>
          )}

          {/* Shelf lines (horizontal) between rows. X-racks have no shelves —
              their many distinct slot heights would draw spurious planks
              straight through the diagonal dividers below. A wall draws
              the planks of its own boxes (WallDecor above). */}
          {!layout.isXRack && !layout.wall && <ShelfLines layout={layout} />}

          {/* Module separators for cube type */}
          {!isModular && rack.type === 'cube' && <CubeModuleLines rack={rack} layout={layout} />}

          {/* X-Rack: two diagonal dividers forming an X */}
          {!isModular && rack.type === 'x-rack' && (
            <>
              <line x1={6} y1={6} x2={layout.viewBox.width - 6} y2={layout.viewBox.height - 6}
                stroke={WOOD_FRAME} strokeWidth={3} opacity={0.6} />
              <line x1={layout.viewBox.width - 6} y1={6} x2={6} y2={layout.viewBox.height - 6}
                stroke={WOOD_FRAME} strokeWidth={3} opacity={0.6} />
            </>
          )}

          {/* Zone halos — soft colored discs behind the slots */}
          {zoneColorByPos.size > 0 && slotCenters.map(s => {
            const color = zoneColorByPos.get(s.position);
            if (!color) return null;
            // A bottle lying across is drawn as a body and a neck (SlotCircle),
            // so its halo follows both, 4 px out like the round one.
            if (s.isSideways) {
              return (
                <g key={`zone-${s.position}`} fill={color} opacity={0.3} pointerEvents="none">
                  <rect x={s.cx - s.r - 4} y={s.cy - s.r * 0.55 - 4}
                    width={s.r * 1.55 + 8} height={s.r * 1.1 + 8} rx={s.r * 0.5 + 4} />
                  <rect x={s.cx + s.r * 0.5} y={s.cy - s.r * 0.2 - 4}
                    width={s.r * 0.5 + 4} height={s.r * 0.4 + 8} rx={s.r * 0.12 + 4} />
                </g>
              );
            }
            return (
              <circle
                key={`zone-${s.position}`}
                cx={s.cx} cy={s.cy} r={s.r + 4}
                fill={color}
                opacity={0.3}
                pointerEvents="none"
              />
            );
          })}

          {/* Module boundaries for modular racks */}
          {isModular && layout.moduleLayouts?.map(ml => (
            <rect
              key={`mod-${ml.moduleIndex}`}
              x={ml.x + 4}
              y={ml.y + 4}
              width={ml.width - 8}
              height={ml.height - 8}
              rx={6}
              fill="none"
              stroke={WOOD_FRAME}
              strokeWidth={1.5}
              strokeDasharray="6 4"
              opacity={0.6}
            />
          ))}

          {/* Slots */}
          {(() => {
            const backR = layout.backRadius;

            if (!cells) {
              return layout.slots.map(({ position, cx, cy, isBack, isNeck, isSideways }) => (
                <SlotCircle
                  key={position}
                  position={position}
                  cx={cx} cy={cy} R={isBack && backR ? backR : R}
                  hitR={hitR}
                  isNeck={!!isNeck}
                  isSideways={!!isSideways}
                  slot={slotMap[position]}
                  disabled={disabledSet.has(position)}
                  isActive={activePos === position}
                  isHighlight={highlightPos === position}
                  onSlotClick={handleSlotClick}
                  getSlotStyle={getSlotStyle}
                  onDragStart={onSlotMove ? startDrag : undefined}
                  isDragOrigin={drag?.from === position}
                  isDragTarget={drag?.over === position}
                />
              ));
            }

            // Multi-bottle cells (multiBottleCells): a wood-tone "tray"
            // behind each cell so the cluster of sub-circles visually reads
            // as a single cell, then each bottle as an individual smaller
            // circle in a sub-grid.
            return cells.map(cell => {
              const sz = cell.size;
              return (
                <g key={`cell-${cell.cx},${cell.cy}`}>
                  <rect
                    x={cell.cx - sz / 2}
                    y={cell.cy - sz / 2}
                    width={sz}
                    height={sz}
                    rx={5}
                    fill={CELL_TRAY_FILL}
                    stroke={CELL_TRAY_STROKE}
                    strokeWidth={0.75}
                    opacity={0.7}
                    pointerEvents="none"
                  />
                  {cell.bottles.map(({ position: pos, cx, cy }) => (
                    <SlotCircle
                      key={pos}
                      position={pos}
                      cx={cx}
                      cy={cy}
                      R={cell.r}
                      slot={slotMap[pos]}
                      disabled={disabledSet.has(pos)}
                      isActive={activePos === pos}
                      isHighlight={highlightPos === pos}
                      onSlotClick={handleSlotClick}
                      getSlotStyle={getSlotStyle}
                      onDragStart={onSlotMove ? startDrag : undefined}
                      isDragOrigin={drag?.from === pos}
                      isDragTarget={drag?.over === pos}
                    />
                  ))}
                </g>
              );
            });
          })()}

          {/* Drag ghost — a floating bottle that follows the pointer */}
          {drag && (() => {
            const originSlot = slotMap[drag.from];
            const wine = originSlot?.bottle?.wineDefinition;
            const colors = WINE_COLORS[swatchType(wine, 'red')] || WINE_COLORS.red;
            const custom = getSlotStyle && originSlot ? getSlotStyle(originSlot) : null;
            const r = slotCenters.find(s => s.position === drag.from)?.r || R;
            return (
              <g pointerEvents="none">
                <circle cx={drag.x + 1} cy={drag.y + 2} r={r} fill="rgba(0,0,0,0.15)" />
                <circle
                  cx={drag.x} cy={drag.y} r={r}
                  fill={custom?.fill || colors.fill}
                  stroke={custom?.stroke || colors.stroke}
                  strokeWidth={1.5}
                  opacity={0.85}
                />
                <circle cx={drag.x} cy={drag.y} r={r * 0.3} fill="rgba(0,0,0,0.4)" />
              </g>
            );
          })()}
        </svg>
      </div>
    </div>
  );
}

/**
 * Small gold bookmark-ribbon marker for reserved ("spoken for") bottles —
 * shared by the compact rack view and the shelf view so the rack speaks the
 * same 🔖 language as the bottle list badge.
 */
export function ReservedRibbon({ cx, cy, r }) {
  const w = r * 0.52;
  const h = r * 0.8;
  const x0 = cx + r * 0.3;
  const y0 = cy - r * 1.02;
  return (
    <path
      d={`M ${x0} ${y0} h ${w} v ${h} l ${-w / 2} ${-h * 0.3} l ${-w / 2} ${h * 0.3} z`}
      fill="#E8B931"
      stroke="#8A6A10"
      strokeWidth={0.8}
      pointerEvents="none"
    />
  );
}

/**
 * Single slot circle (bpc=1 standard rendering). A bottle is seen end-on:
 * base forward shows the dark punt; `isNeck` (a head-to-tail cabinet's
 * every other bottle) shows the light capsule inside the shoulder instead.
 */
function SlotCircle({ position, cx, cy, R, hitR = null, isNeck = false, isSideways = false, slot, disabled, isActive, isHighlight, onSlotClick, getSlotStyle, onDragStart, isDragOrigin, isDragTarget }) {
  const { t } = useTranslation();
  const wine = slot?.bottle?.wineDefinition;
  const wineType = swatchType(wine, 'red');
  const colors = slot ? (WINE_COLORS[wineType] || WINE_COLORS.red) : null;
  // Lens/search style: overrides fill/stroke for filled slots, dims
  // non-matching slots while a search is active.
  const custom = getSlotStyle ? getSlotStyle(slot || null) : null;
  // Drag origin fades harder than a search dim so the "lifted" bottle reads
  // as coming from that slot.
  const dimStyle = isDragOrigin ? { opacity: 0.3 } : custom?.dim ? { opacity: 0.22 } : null;
  const draggable = !!(slot && onDragStart);

  // Disabled (unusable) position: greyed circle with a subtle diagonal cross.
  // Still clickable so editors can re-enable it from the slot popup.
  if (disabled) {
    const d = R * 0.5;
    return (
      <g
        className="rack-slot-g disabled"
        onClick={() => onSlotClick(position, null)}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSlotClick(position, null)}
        role="button"
        tabIndex={0}
        aria-label={t('racks.disabledSlotLabel', 'Disabled slot {{position}}', { position })}
        style={{ cursor: 'default', ...dimStyle }}
      >
        <circle
          cx={cx} cy={cy} r={R}
          fill={DISABLED_FILL}
          stroke={DISABLED_STROKE}
          strokeWidth={1.5}
          opacity={0.65}
        />
        <line x1={cx - d} y1={cy - d} x2={cx + d} y2={cy + d}
          stroke={DISABLED_CROSS} strokeWidth={1.5} strokeLinecap="round" pointerEvents="none" />
        <line x1={cx - d} y1={cy + d} x2={cx + d} y2={cy - d}
          stroke={DISABLED_CROSS} strokeWidth={1.5} strokeLinecap="round" pointerEvents="none" />
        {hitR && <circle cx={cx} cy={cy} r={hitR} fill="transparent" className="rack-slot-hit" />}
      </g>
    );
  }

  const fillColor = slot ? (custom?.fill || colors.fill) : EMPTY_FILL;
  const strokeColor = slot ? (custom?.stroke || colors.stroke) : EMPTY_STROKE;

  return (
    <g
      className={`rack-slot-g ${slot ? 'filled' : 'empty'} ${isActive ? 'active' : ''} ${isHighlight ? 'highlighted' : ''}`}
      onClick={() => onSlotClick(position, slot || null)}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSlotClick(position, slot || null)}
      onPointerDown={draggable ? (e) => onDragStart(e, position) : undefined}
      role="button"
      tabIndex={0}
      aria-label={slot
        ? `${wine?.name || '?'} (${formatVintage(slot.bottle?.vintage, t)})${isNeck ? `, ${t('rackView.neckForwardAria', 'neck forward')}` : ''}${isSideways ? `, ${t('rackView.sidewaysAria', 'lying across')}` : ''}${isReserved(slot.bottle) ? ` — ${t('rackView.reservedAria', 'reserved')}` : ''}`
        : `Empty slot ${position}${isSideways ? `, ${t('rackView.sidewaysAria', 'lying across')}` : ''}`}
      style={{ cursor: draggable ? 'grab' : 'pointer', ...dimStyle }}
    >
      {isSideways ? (
        // A bottle lying across, seen from the front: its side, base left,
        // neck right — same cell, so the numbering on the map is unchanged.
        <>
          <rect x={cx - R + 1} y={cy - R * 0.55 + 1} width={R * 1.55} height={R * 1.1} rx={R * 0.5} fill="rgba(0,0,0,0.08)" pointerEvents="none" />
          <rect x={cx + R * 0.5} y={cy - R * 0.2} width={R * 0.5} height={R * 0.4} rx={R * 0.12}
            fill={fillColor} stroke={strokeColor} strokeWidth={1} pointerEvents="none" />
          <rect
            x={cx - R} y={cy - R * 0.55} width={R * 1.55} height={R * 1.1} rx={R * 0.5}
            fill={fillColor}
            stroke={isActive || isHighlight ? ACTIVE_STROKE : strokeColor}
            strokeWidth={isActive || isHighlight ? 3 : 1.5}
          />
          {slot && <rect x={cx - R * 0.55} y={cy - R * 0.32} width={R * 0.7} height={R * 0.64} rx={R * 0.08} fill="rgba(255,255,255,0.55)" pointerEvents="none" />}
        </>
      ) : (
        <>
          <circle cx={cx + 1} cy={cy + 1} r={R} fill="rgba(0,0,0,0.08)" pointerEvents="none" />
          <circle
            cx={cx} cy={cy} r={R}
            fill={fillColor}
            stroke={isActive || isHighlight ? ACTIVE_STROKE : strokeColor}
            strokeWidth={isActive || isHighlight ? 3 : 1.5}
          />
          <circle cx={cx} cy={cy} r={R * (isNeck ? 0.62 : 0.82)} fill="none"
            stroke={slot ? 'rgba(0,0,0,0.15)' : 'rgba(0,0,0,0.08)'} strokeWidth={0.8} pointerEvents="none" />
          {slot && !isNeck && <circle cx={cx} cy={cy} r={R * 0.3} fill="rgba(0,0,0,0.4)" pointerEvents="none" />}
          {slot && !isNeck && <circle cx={cx} cy={cy} r={R * 0.18} fill="rgba(255,255,255,0.15)" pointerEvents="none" />}
          {slot && isNeck && <circle cx={cx} cy={cy} r={R * 0.34} fill="rgba(255,255,255,0.6)" stroke="rgba(0,0,0,0.35)" strokeWidth={0.8} pointerEvents="none" />}
          {slot && isNeck && <circle cx={cx} cy={cy} r={R * 0.14} fill="rgba(0,0,0,0.18)" pointerEvents="none" />}
        </>
      )}
      {slot && isReserved(slot.bottle) && <ReservedRibbon cx={cx} cy={cy} r={R} />}
      {!slot && (
        <text x={cx} y={cy} textAnchor="middle" dominantBaseline="central" className="slot-number" pointerEvents="none">
          {position}
        </text>
      )}
      {isHighlight && (
        <circle cx={cx} cy={cy} r={R + 4} fill="none" stroke={ACTIVE_STROKE} strokeWidth={2} className="highlight-ring" />
      )}
      {isDragTarget && (
        <circle cx={cx} cy={cy} r={R + 3} fill="none" stroke={ACTIVE_STROKE} strokeWidth={2.5} strokeDasharray="5 3" />
      )}
      {/* The larger, invisible tap area (see hitR). Last, so the slot's own
          :first-child styling never lands on it. */}
      {hitR && <circle cx={cx} cy={cy} r={hitR} fill="transparent" className="rack-slot-hit" />}
    </g>
  );
}

/** Renders horizontal shelf lines between rows for the open-shelf look */
function ShelfLines({ layout }) {
  if (!layout.slots.length) return null;

  const R = SLOT_RADIUS;
  let lineYs;
  if (layout.shelfYs && layout.shelfYs.length) {
    lineYs = layout.shelfYs;
  } else {
    const yValues = [...new Set(layout.slots.map(s => Math.round(s.cy)))].sort((a, b) => a - b);
    if (yValues.length < 2) return null;
    lineYs = [];
    for (let i = 0; i < yValues.length - 1; i++) {
      lineYs.push((yValues[i] + yValues[i + 1]) / 2);
    }
  }

  const lines = [];
  lineYs.forEach((midY, i) => {
    lines.push(
      <rect
        key={`shelf-${i}`}
        x={4}
        y={midY - 2}
        width={layout.viewBox.width - 8}
        height={4}
        fill={SHELF_COLOR}
        rx={1}
      />
    );
    lines.push(
      <line
        key={`rail-${i}`}
        x1={6}
        y1={midY + 2}
        x2={layout.viewBox.width - 6}
        y2={midY + 2}
        stroke="rgba(160,120,70,0.3)"
        strokeWidth={1}
      />
    );
  });

  // Scallop bumps between front-row slots only (back row sits above, no
  // plank below it). Double-height top-layer slots (isTop) rest on the base
  // bottles below them, not on a plank — no bumps under those either.
  const rowSlots = {};
  layout.slots.forEach(s => {
    if (s.isBack || s.isTop) return;
    const ry = Math.round(s.cy);
    if (!rowSlots[ry]) rowSlots[ry] = [];
    rowSlots[ry].push(s);
  });
  Object.values(rowSlots).forEach(slots => {
    slots.sort((a, b) => a.cx - b.cx);
    for (let i = 0; i < slots.length - 1; i++) {
      const midX = (slots[i].cx + slots[i + 1].cx) / 2;
      const cy = slots[i].cy;
      lines.push(
        <circle
          key={`bump-${slots[i].position}`}
          cx={midX}
          cy={cy + R + 3}
          r={2.5}
          fill={SHELF_COLOR}
          stroke="rgba(160,120,70,0.2)"
          strokeWidth={0.5}
        />
      );
    }
  });

  return <>{lines}</>;
}

/** Renders thin separator lines between cube modules */
function CubeModuleLines({ rack, layout }) {
  if (rack.type !== 'cube') return null;
  const mr = rack.typeConfig?.moduleRows || 2;
  const mc = rack.typeConfig?.moduleCols || 2;
  const lines = [];

  // Find the gap positions by looking at coordinate jumps
  // between adjacent modules. Use the first slot of each module row/col.
  const CELL = SLOT_RADIUS * 2 + 8;  // matches rackLayouts.js
  const moduleGap = CELL * 0.6;

  // Vertical separators (between module columns)
  for (let c = 1; c < rack.cols; c++) {
    const x = 20 + c * mc * CELL + (c - 1) * moduleGap + moduleGap / 2;
    lines.push(
      <line key={`v${c}`} x1={x} y1={8} x2={x} y2={layout.viewBox.height - 8}
        stroke={WOOD_FRAME} strokeWidth={2} strokeDasharray="4 4" />
    );
  }

  // Horizontal separators (between module rows)
  for (let r = 1; r < rack.rows; r++) {
    const y = 20 + r * mr * CELL + (r - 1) * moduleGap + moduleGap / 2;
    lines.push(
      <line key={`h${r}`} x1={8} y1={y} x2={layout.viewBox.width - 8} y2={y}
        stroke={WOOD_FRAME} strokeWidth={2} strokeDasharray="4 4" />
    );
  }

  return <>{lines}</>;
}
