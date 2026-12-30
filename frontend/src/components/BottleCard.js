import { memo, useRef, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { buildRackUrl } from '../utils/rackNavigation';
import { wineRequestState } from '../utils/wineRequestState';
import { useTranslation } from 'react-i18next';
import AuthImage from './AuthImage';
import { glassesLeft, daysLeft, freshnessStatus } from '../utils/openBottle';
import { isReserved, reservationSummary } from '../utils/reservation';
import BottlePlaceholder from './BottlePlaceholder';
import Icon from './Icon';
import { Bookmark, Check, MapPin, Wine } from 'lucide-react';
import './BottleCard.css';
import { formatVintage } from '../utils/vintage';
import { DOT } from '../utils/dot';
import { producerOnLabel } from '../utils/producerNames';
import { wallWords } from '../utils/slotLabel';
import useTaxonomyNames from '../hooks/useTaxonomyNames';
import { taxonomyName } from '../utils/taxonomyName';

const MATURITY_LABELS = {
  'not-ready': { key: 'maturity.notReady', cls: 'maturity-badge--not-ready' },
  early:       { key: 'maturity.early',    cls: 'maturity-badge--early' },
  peak:        { key: 'maturity.peak',     cls: 'maturity-badge--peak' },
  late:        { key: 'maturity.late',     cls: 'maturity-badge--late' },
  declining:   { key: 'maturity.declining', cls: 'maturity-badge--declining' },
};

/**
 * Renders a single bottle in either list or card (grid) view.
 * Props: bottle, rackMap, cellarId, viewMode ('list' | 'card')
 */
function BottleCard({ bottle, rackMap, cellarId, viewMode, groupCount = 1, onClick, showCellarBadge = false, compact = false, rackKnown = false, showNotes = false, selectable = false, selected = false, onToggleSelect, onLongPress, onDrinkOne, onExpand, actionsInline = false, details = '', linkState }) {
  const { t } = useTranslation();
  const taxonomyNames = useTaxonomyNames();
  const navigate = useNavigate();
  const { user } = useAuth();
  const isGroup = groupCount > 1;
  // Cross-cellar views tag each bottle with the cellar it lives in.
  const cellarBadge = showCellarBadge && bottle.cellarName ? bottle.cellarName : null;
  const cellarBadgeColor = bottle.cellarColor || null;
  // A collapsed group spans multiple bottles (possibly in different racks), so a
  // single rack badge would be misleading — suppress it until the group expands.
  // The badge names the slot too ("Fridge · slot 12"): finding a bottle
  // should not mean opening it.
  const rackInfo = isGroup ? null : rackMap?.get(bottle._id);
  // "slot" is the bottle page's already-translated word (drinkOne.slot is
  // English-only in the other locales).
  // In a wall rack the badge names the box and the spot in it instead.
  // The rack name and the place in it are separate spans, so on a narrow
  // card a long rack name is cut with an ellipsis and the slot stays visible.
  const rackPlace = rackInfo && (rackInfo.wall
    ? wallWords(rackInfo.wall, t)
    : rackInfo.position != null
      ? `${t('bottleDetail.rackSlot', 'slot')} ${rackInfo.position}`
      : null);
  const rackBadgeText = rackInfo && (
    <>
      <span className="rack-badge__name">{rackInfo.rackName}</span>
      {rackPlace && <span className="rack-badge__place"> · {rackPlace}</span>}
    </>
  );
  // "Unplaced" = the caller knows this cellar's rack layout (single-cellar view
  // of a cellar that has racks) and this active bottle isn't in any slot — i.e.
  // it's been added but not shelved. Suppressed for groups (members may differ)
  // and whenever placement is unknown (cross-cellar view, or no racks exist).
  const isUnplaced = rackKnown && !isGroup && !rackInfo && bottle.status === 'active';
  const rackNavPref = user?.preferences?.rackNavigation || 'auto';
  // Chosen default → the owner's own photo of this bottle or this vintage
  // (pending or approved) → the vintage's official photo → the wine's
  // registry image → the owner's photo of another vintage. Same order as the
  // bottle page hero. A photo you took of YOUR bottle beats a generic registry
  // image and must not disappear when an admin approves it; a photo
  // of ANOTHER vintage only stands in when the wine has no
  // image at all, so a 2016 bottle never wears the 2015 label while the wine
  // has a picture, and a card with any photo is never blank.
  const ownImage = bottle.defaultImageUrl || bottle.pendingImageUrl;
  const registryImage = bottle.vintageImageUrl || bottle.wineDefinition?.image;
  // A photo that fails to load shows the drawn bottle instead of a blank;
  // remembered by address, so a new photo is tried again.
  const [failedSrc, setFailedSrc] = useState(null);
  const photoSrc = ownImage || registryImage || bottle.otherVintageImageUrl;
  // The label view (Settings → Bottle pictures): the label cut from the same
  // picture, where one was found (BottleImage.label, sent as imageLabels);
  // otherwise, or when the crop fails to load, the picture itself.
  const [failedLabel, setFailedLabel] = useState(null);
  const labelSrc = user?.preferences?.cardImage === 'label' && photoSrc ? (bottle.imageLabels?.[photoSrc] || null) : null;
  const showLabel = !!labelSrc && labelSrc !== failedLabel;
  const imgSrc = showLabel ? labelSrc : (photoSrc && photoSrc !== failedSrc ? photoSrc : null);
  const onImgError = () => (showLabel ? setFailedLabel(labelSrc) : setFailedSrc(photoSrc));
  const credit = ownImage || !registryImage
    ? null
    : (bottle.vintageImageUrl ? bottle.vintageImageCredit : bottle.wineDefinition?.imageCredit);
  const requestState = wineRequestState(bottle);
  const displayName = bottle.wineDefinition?.name || bottle.pendingWineRequest?.wineName || t('common.unknownWine');
  const displayProducer = producerOnLabel(bottle.wineDefinition, bottle.vintage) || bottle.pendingWineRequest?.producer;
  const maturityInfo = bottle.maturityStatus ? MATURITY_LABELS[bottle.maturityStatus] : null;
  // The backend computes maturityStatus with the bottle's OWN personal window
  // taking precedence over the vintage profile — flag the source here. Peak
  // fields count too: MCP can set a peak without a window, and that bottle's
  // status is still personally sourced.
  const hasPersonalWindow = Number.isFinite(bottle.drinkFrom) || Number.isFinite(bottle.drinkTo)
    || Number.isFinite(bottle.peakFrom) || Number.isFinite(bottle.peakUntil);
  // Reserved ("spoken for") — suppressed for collapsed groups, whose members
  // may carry different reservations (same reasoning as the rack badge).
  const reserved = !isGroup && bottle.status === 'active' && isReserved(bottle);

  // Select mode (bulk "Move to cellar") turns the whole card into a toggle: a
  // click, Enter or Space flips the selection instead of navigating or
  // expanding. Otherwise onClick overrides navigation — used to expand a
  // collapsed group instead.
  const handleClick = selectable
    ? () => onToggleSelect?.()
    : (onClick || (() => navigate(`/cellars/${cellarId}/bottles/${bottle._id}`, linkState ? { state: linkState } : undefined)));
  const handleKey = e => {
    if (e.key === 'Enter') handleClick();
    else if (selectable && e.key === ' ') { e.preventDefault(); handleClick(); }
  };
  const selectBox = selectable ? (
    <span className={`bottle-select-box${selected ? ' bottle-select-box--on' : ''}`} aria-hidden="true">
      {selected && <Icon icon={Check} size="sm" />}
    </span>
  ) : null;
  const selectClasses = selectable ? ` is-selectable${selected ? ' is-selected' : ''}` : '';

  // Long-press (touch, pen or mouse) enters select mode with this bottle — the
  // phone pattern (Photos, Gmail), so nobody has to find the Select button
  // first. Fires onLongPress after 500 ms without moving; the click that
  // follows the release is swallowed so it doesn't also navigate. Off while
  // already in select mode, where a plain tap toggles.
  const pressTimer = useRef(null);
  const pressOrigin = useRef(null);
  const swallowClick = useRef(false);
  const cancelPress = () => { clearTimeout(pressTimer.current); pressTimer.current = null; };
  const startPress = (e) => {
    // A long press on touch ends without a click, which would leave the
    // swallow flag armed and eat the NEXT tap — every new press starts clean.
    swallowClick.current = false;
    if (!onLongPress || selectable) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pressOrigin.current = { x: e.clientX, y: e.clientY };
    cancelPress();
    pressTimer.current = setTimeout(() => {
      pressTimer.current = null;
      swallowClick.current = true;
      onLongPress();
    }, 500);
  };
  const movePress = (e) => {
    if (!pressTimer.current || !pressOrigin.current) return;
    if (Math.abs(e.clientX - pressOrigin.current.x) > 10 || Math.abs(e.clientY - pressOrigin.current.y) > 10) cancelPress();
  };
  const guardedClick = (e) => {
    if (swallowClick.current) { swallowClick.current = false; e.preventDefault(); return; }
    handleClick();
  };
  // In select mode a stacked card toggles ALL its bottles, so the ⊕ becomes a
  // real button that expands the group instead — the only way to pick one
  // bottle out of five, on a phone too. It stops
  // propagation so the card's own click / keydown handlers don't also flip
  // the selection. `onExpand` is the expand handler when the card's own
  // click does something else (opens the vintage page).
  const expandHandler = onExpand || onClick;
  const canExpandInSelect = selectable && isGroup && typeof expandHandler === 'function';
  const expandGroup = (e) => { e.stopPropagation(); expandHandler(); };
  const stopKeys = (e) => e.stopPropagation();
  // A card's direct action: "Drink one" takes a
  // single bottle out without expanding the group first. The cellar list
  // offers it on every card, one bottle or many (the card itself opens the
  // vintage page), compact (`actionsInline`) so it never adds a line on a
  // phone. Hidden in select mode, where a tap means "toggle" and nothing
  // else. It stops propagation so the card does not also open or expand.
  const groupActions = !selectable && onDrinkOne ? (
    <div className={`bottle-group-actions${actionsInline ? ' bottle-group-actions--inline' : ''}`}>
      {onDrinkOne && (
        <button
          type="button"
          className="bottle-group-btn bottle-group-btn--drink"
          onClick={(e) => { e.stopPropagation(); onDrinkOne(); }}
          onKeyDown={stopKeys}
          aria-label={actionsInline ? t('bottleCard.drinkOneAria', 'Drink a bottle of this') : undefined}
          title={actionsInline ? t('bottleCard.drinkOneAria', 'Drink a bottle of this') : undefined}
        >
          <span aria-hidden="true">🍷</span> <span className="bottle-group-btn-label">{t('bottleCard.groupDrinkOne', 'Drink one')}</span>
        </button>
      )}
    </div>
  ) : null;
  const pressHandlers = onLongPress ? {
    onPointerDown: startPress,
    onPointerMove: movePress,
    onPointerUp: cancelPress,
    onPointerCancel: cancelPress,
    onPointerLeave: cancelPress,
    // A long touch also opens the browser's context menu — not on a card.
    onContextMenu: (e) => e.preventDefault(),
  } : {};

  // Opt-in personal-note preview (list view only). Occasion ("Gift from Anna")
  // leads, then the first line of the tasting notes; CSS clamps to one line.
  // Suppressed for collapsed groups — members may carry different notes, so a
  // single bottle's text would be misleading (same reasoning as the rack badge).
  const occasion = (bottle.occasion || '').trim();
  const firstNoteLine = (bottle.notes || '').split('\n')[0].trim();
  const notePreview = showNotes && !isGroup && viewMode !== 'card'
    ? [occasion, firstNoteLine].filter(Boolean).join(DOT)
    : '';
  // Desktop hover bonus (a tooltip): full text on title.
  const noteTitle = notePreview
    ? [occasion, (bottle.notes || '').trim()].filter(Boolean).join('\n\n')
    : undefined;

  if (viewMode === 'card') {
    return (
      <div
        className={`bottle-grid-card${isGroup ? ' bottle-grid-card--stacked' : ''}${selectClasses}`}
        onClick={guardedClick}
        {...pressHandlers}
        role="button"
        tabIndex={0}
        onKeyDown={handleKey}
        aria-pressed={selectable ? selected : undefined}
        title={isGroup ? t('bottleCard.groupTooltip', { count: groupCount }) : undefined}
      >
        {selectBox}
        {isGroup && <span className="count count--brand bottle-count-badge">×{groupCount}</span>}
        {canExpandInSelect && (
          <button
            type="button"
            className="bottle-grid-expand"
            aria-label={t('bottleCard.expandGroup')}
            title={t('bottleCard.expandGroup')}
            onClick={expandGroup}
            onKeyDown={stopKeys}
          >⊕</button>
        )}
        <div className="bottle-grid-image-wrap">
          {imgSrc ? (
            <>
              <AuthImage
                src={imgSrc}
                alt={displayName}
                className={`bottle-grid-image${showLabel ? ' bottle-image--label' : ''}`}
                thumb
                loading="lazy"
                onError={onImgError}
              />
              {credit && <span className="img-credit-tooltip">{credit}</span>}
            </>
          ) : (
            <div className="bottle-grid-placeholder bottle-grid-placeholder--drawn">
              <BottlePlaceholder wine={bottle.wineDefinition} compact />
            </div>
          )}
        </div>
        <div className="bottle-grid-info">
          <div className="bottle-grid-name">{displayName}</div>
          <div className="bottle-grid-producer">{displayProducer}</div>
          <div className="bottle-grid-meta dot-list">
            {bottle.vintage && <span className="bottle-vintage">{formatVintage(bottle.vintage, t)}</span>}
            {bottle.wineDefinition?.region?.name && (
              <span className="bottle-grid-region">{taxonomyName(bottle.wineDefinition.region, taxonomyNames)}</span>
            )}
          </div>
          {details && <div className="bottle-details">{details}</div>}
          <div className="bottle-badges">
            {cellarBadge && (
              <span className="badge cellar-badge" style={cellarBadgeColor ? { '--cellar-badge-color': cellarBadgeColor } : undefined}>
                <span className="cellar-badge-dot" aria-hidden="true" /> {cellarBadge}
              </span>
            )}
            {requestState && (
              <span className="badge pending-wine-badge">{t(requestState === 'declined' ? 'bottleCard.notInRegistry' : 'bottleCard.pendingReview')}</span>
            )}
            {bottle.wineDefinition?.draft === true && (
              <span className="badge draft-wine-badge">{t('bottleCard.draftWine', 'Private draft')}</span>
            )}
            {bottle.openedAt && bottle.status === 'active' && (
              <span className={`badge open-bottle-badge open-bottle-badge--${freshnessStatus(bottle) || 'ok'}`}>
                <Icon icon={Wine} size={12} /> {t('bottleCard.openBadge', '{{glasses}} gl · {{days}}d', {
                  glasses: glassesLeft(bottle),
                  days: Math.max(0, daysLeft(bottle) ?? 0),
                })}
              </span>
            )}
            {reserved && (
              <span className="badge reserved-badge" title={reservationSummary(bottle, t)}>
                <Icon icon={Bookmark} size={12} /> {bottle.reservedUntil != null
                  ? t('bottleCard.reservedUntil', { year: bottle.reservedUntil })
                  : t('bottleCard.reserved')}
              </span>
            )}
            {maturityInfo && (
              <span
                className={`badge maturity-badge ${maturityInfo.cls}`}
                title={hasPersonalWindow ? t('bottleCard.yourWindowTooltip') : undefined}
              >{t(maturityInfo.key)}</span>
            )}
            {maturityInfo && hasPersonalWindow && (
              <span className="badge maturity-badge maturity-badge--personal" title={t('bottleCard.yourWindowTooltip')}>
                {t('bottleCard.yourWindow')}
              </span>
            )}
            {!maturityInfo && bottle.maturityStatus === null && bottle.hasOwnProperty('maturityStatus') && (
              <span className="badge maturity-badge maturity-badge--none">{t('maturity.noData')}</span>
            )}
            {isUnplaced && (
              <span className="badge unplaced-badge" title={t('bottleCard.unplacedTooltip', 'Added but not placed in a rack')}>
                {t('bottleCard.unplaced', 'Unplaced')}
              </span>
            )}
            {rackInfo && (
              <Link
                to={buildRackUrl(cellarId, { rackId: rackInfo.rackId, bottleId: bottle._id, inRoom: rackInfo.inRoom, preference: rackNavPref })}
                className="badge rack-badge"
                onClick={e => e.stopPropagation()}
              >
                <Icon icon={MapPin} size={12} />{rackBadgeText}
              </Link>
            )}
          </div>
          {groupActions}
        </div>
      </div>
    );
  }

  // list view (default)
  return (
    <div
      className={`bottle-card${isGroup ? ' bottle-card--stacked' : ''}${compact ? ' bottle-card--compact' : ''}${selectClasses}`}
      onClick={guardedClick}
      {...pressHandlers}
      role="button"
      tabIndex={0}
      onKeyDown={handleKey}
      aria-pressed={selectable ? selected : undefined}
      title={isGroup ? t('bottleCard.groupTooltip', { count: groupCount }) : undefined}
    >
      {selectBox}
      {imgSrc ? (
        <div className="bottle-img-wrap">
          <AuthImage
            src={imgSrc}
            alt={displayName}
            className={`bottle-wine-image${showLabel ? ' bottle-image--label' : ''}`}
            thumb
            loading="lazy"
            onError={onImgError}
          />
          {credit && <span className="img-credit-tooltip">{credit}</span>}
        </div>
      ) : (
        <div className="bottle-wine-placeholder bottle-wine-placeholder--drawn">
          <BottlePlaceholder wine={bottle.wineDefinition} compact />
        </div>
      )}

      <div className="bottle-info">
        {/* The name truncates, the ×n pill never does — a long name on a
            narrow row must not take the count with it. */}
        <div className="bottle-name">
          <span className="bottle-name-text">{displayName}</span>
          {isGroup && <span className="count count--brand bottle-count-pill">×{groupCount}</span>}
        </div>
        <div className="bottle-meta dot-list">
          {displayProducer && <span className="bottle-producer">{displayProducer}</span>}
          {bottle.vintage && <span className="bottle-vintage">{formatVintage(bottle.vintage, t)}</span>}
        </div>
        {/* The details picked under "Show on cards" (rating, price, …). */}
        {details && <div className="bottle-details">{details}</div>}
        {notePreview && (
          <div className="bottle-note-preview" title={noteTitle}>{notePreview}</div>
        )}
        <div className="bottle-badges">
          {cellarBadge && (
            <span className="badge cellar-badge" style={cellarBadgeColor ? { '--cellar-badge-color': cellarBadgeColor } : undefined}>
              <span className="cellar-badge-dot" aria-hidden="true" /> {cellarBadge}
            </span>
          )}
          {requestState && (
            <span className="badge pending-wine-badge">{t(requestState === 'declined' ? 'bottleCard.notInRegistry' : 'bottleCard.pendingReview')}</span>
          )}
          {bottle.wineDefinition?.draft === true && (
            <span className="badge draft-wine-badge">{t('bottleCard.draftWine', 'Private draft')}</span>
          )}
          {reserved && (
            <span className="badge reserved-badge" title={reservationSummary(bottle, t)}>
              <Icon icon={Bookmark} size={12} /> {bottle.reservedUntil != null
                ? t('bottleCard.reservedUntil', { year: bottle.reservedUntil })
                : t('bottleCard.reserved')}
            </span>
          )}
          {maturityInfo && (
            <span
              className={`badge maturity-badge ${maturityInfo.cls}`}
              title={hasPersonalWindow ? t('bottleCard.yourWindowTooltip') : undefined}
            >{t(maturityInfo.key)}</span>
          )}
          {maturityInfo && hasPersonalWindow && (
            <span className="badge maturity-badge maturity-badge--personal" title={t('bottleCard.yourWindowTooltip')}>
              {t('bottleCard.yourWindow')}
            </span>
          )}
          {!maturityInfo && bottle.maturityStatus === null && bottle.hasOwnProperty('maturityStatus') && (
            <span className="badge maturity-badge maturity-badge--none">{t('maturity.noData')}</span>
          )}
          {isUnplaced && (
            <span className="badge unplaced-badge" title={t('bottleCard.unplacedTooltip', 'Added but not placed in a rack')}>
              {t('bottleCard.unplaced', 'Unplaced')}
            </span>
          )}
          {rackInfo && (
            <Link
              to={buildRackUrl(cellarId, { rackId: rackInfo.rackId, bottleId: bottle._id, inRoom: rackInfo.inRoom, preference: rackNavPref })}
              className="badge rack-badge"
              onClick={e => e.stopPropagation()}
            >
              <Icon icon={MapPin} size={12} />{rackBadgeText}
            </Link>
          )}
        </div>
      </div>

      {groupActions}

      {canExpandInSelect ? (
        <button
          type="button"
          className="bottle-chevron bottle-chevron--btn"
          aria-label={t('bottleCard.expandGroup')}
          title={t('bottleCard.expandGroup')}
          onClick={expandGroup}
          onKeyDown={stopKeys}
        >⊕</button>
      ) : (
        // ⊕ where a tap expands the stack; › where it opens a page.
        <span className="bottle-chevron" aria-hidden="true">{isGroup && !onExpand ? '⊕' : '›'}</span>
      )}
    </div>
  );
}

// Memoized: CellarDetail accumulates load-more pages into one list, and every
// search keystroke re-renders the page — without memo, hundreds of cards
// re-render per keystroke even though their props are unchanged.
//
// onClick, onToggleSelect, onLongPress and onDrinkOne are excluded from
// the comparison: callers pass inline arrows (`onClick={() => toggleGroup(item.key)}`),
// whose identity changes every parent render and would defeat the memo for
// exactly the grouped cards it exists for. This is safe because every current
// handler closes only over values derived from the OTHER compared props (the
// bottle/group item) plus functional setState — if a future caller closes over
// unrelated state, that handler must be stabilized with useCallback instead.
// Whether the group button SHOWS is compared (hasGroupActions), so a card
// re-renders when a caller starts or stops offering it — and so is whether
// a separate expand handler exists, which decides what the card's tap means.
// linkState (where the bottle page's back link leads) is compared by value:
// callers build it inline.
const COMPARED_PROPS = ['bottle', 'rackMap', 'cellarId', 'viewMode', 'groupCount', 'showCellarBadge', 'compact', 'rackKnown', 'showNotes', 'selectable', 'selected', 'actionsInline', 'details'];
const hasGroupActions = (p) => `${!!p.onDrinkOne}/${!!p.onExpand}`;
const linkStateKey = (p) => (p.linkState ? `${p.linkState.backTo}|${p.linkState.backFrom}` : '');
export default memo(BottleCard, (prev, next) =>
  COMPARED_PROPS.every(key => prev[key] === next[key])
  && hasGroupActions(prev) === hasGroupActions(next)
  && linkStateKey(prev) === linkStateKey(next)
);
