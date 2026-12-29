import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { EllipsisVertical, Info, LogOut, MapPin, SquarePen, Wine } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { buildRackUrl } from '../../utils/rackNavigation';
import { slotLabel } from '../../utils/slotLabel';
import Icon from '../Icon';

/**
 * What can be done with one bottle, from its row on the vintage page: open or
 * drink it, see it in the rack or place it there, edit it, or open its own
 * page. Most visits never need that page. The menu hangs from the button but
 * is drawn on the body: the table scrolls sideways when it must, and would cut
 * it off.
 */
export default function BottleRowMenu({ bottle, cellarId, cellarHasRacks, canEdit, canEditDetails, linkState, onOpen, onDrink }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const button = useRef(null);
  const menu = useRef(null);
  const [at, setAt] = useState(null);
  const active = bottle.status === 'active';
  const page = `/cellars/${cellarId}/bottles/${bottle._id}`;
  const place = slotLabel(bottle.rackInfo, t);

  const close = (refocus = true) => { setAt(null); if (refocus) button.current?.focus(); };
  const toggle = () => {
    if (at) { close(); return; }
    const r = button.current.getBoundingClientRect();
    setAt({ top: r.bottom + 4, right: Math.max(8, document.documentElement.clientWidth - r.right), above: window.innerHeight - r.top + 4 });
  };
  // Up instead of down when the menu would end under the phone's bars.
  useLayoutEffect(() => {
    if (!at || at.up !== undefined || !menu.current) return;
    setAt({ ...at, up: at.top + menu.current.offsetHeight > window.innerHeight - 140 && at.above + menu.current.offsetHeight < window.innerHeight });
    menu.current.querySelector('[role="menuitem"]')?.focus();
  }, [at]);
  // It hangs where the button was: anything that moves the page closes it.
  useEffect(() => {
    if (!at) return undefined;
    const away = () => setAt(null);
    window.addEventListener('scroll', away, true);
    window.addEventListener('resize', away);
    return () => { window.removeEventListener('scroll', away, true); window.removeEventListener('resize', away); };
  }, [at]);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); return; }
    if (e.key === 'Tab') { close(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...menu.current.querySelectorAll('[role="menuitem"]')];
    const next = items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1);
    items[(next + items.length) % items.length].focus();
  };
  const item = (icon, words, props) => {
    const inner = <><Icon icon={icon} /> {words}</>;
    return props.to
      ? <Link {...props} className="bd-overflow-item" role="menuitem">{inner}</Link>
      : <button type="button" {...props} className="bd-overflow-item" role="menuitem">{inner}</button>;
  };
  const act = (fn) => () => { close(false); fn(bottle); };

  return (
    <>
      <button
        ref={button}
        type="button"
        className="wp-row-menu"
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={t('winePages.rowMenu', 'Actions for the bottle at {{place}}', { place })}
      >
        <Icon icon={EllipsisVertical} size="sm" />
      </button>
      {at && createPortal(
        <>
          <div className="bd-overflow-backdrop" onClick={() => close()} aria-hidden="true" />
          <div
            ref={menu}
            className="bd-overflow-menu wp-row-menu-list"
            role="menu"
            tabIndex={-1}
            onKeyDown={onKeyDown}
            style={{ right: at.right, ...(at.up ? { bottom: at.above } : { top: at.top }) }}
          >
            {canEdit && active && !bottle.openedAt && item(Wine, t('openBottle.openBtn', 'Open bottle…'), { onClick: act(onOpen) })}
            {canEdit && active && item(LogOut, t('cellarVintageBeta.drinkShort', 'Drink'), { onClick: act(onDrink) })}
            {bottle.rackInfo && item(MapPin, t('winePages.showInRack', 'Show in the rack'), {
              to: buildRackUrl(cellarId, { rackId: bottle.rackInfo.rackId, bottleId: bottle._id, inRoom: bottle.rackInfo.inRoom, preference: user?.preferences?.rackNavigation || 'auto' }),
            })}
            {!bottle.rackInfo && cellarHasRacks && canEdit && active && item(MapPin, t('bottleDetail.placeInRack', 'Place in a rack'), {
              to: `/cellars/${cellarId}/racks`, state: { placeQueue: [bottle._id], placeFrom: 'bottle' },
            })}
            {canEditDetails && item(SquarePen, t('cellarVintage.table.edit', 'Edit this bottle'), { to: page, state: { ...linkState, edit: true } })}
            {item(Info, t('winePages.details', 'About this bottle'), { to: page, state: linkState })}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
