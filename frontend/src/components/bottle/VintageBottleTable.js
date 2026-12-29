import { Suspense, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { lazy } from '../../utils/lazyWithReload';
import Icon from '../Icon';
import { slotLabel } from '../../utils/slotLabel';
import { bottleSizeLabel, DEFAULT_SIZE } from '../../config/bottleSizes';
import { formatDay, formatPrice } from '../../utils/appLocale';
import { DOT } from '../../utils/dot';
import { isReserved, reservationSummary } from '../../utils/reservation';
import { glassesLeft, daysLeft, freshnessStatus } from '../../utils/openBottle';
import { Bookmark, SquarePen, Wine } from 'lucide-react';

const BulkPurchaseModal = lazy(() => import('../BulkPurchaseModal'));

const filled = (v) => v !== null && v !== undefined && String(v).trim() !== '';

// The purchase columns, each as the text a row shows ('' when unset).
const COLUMNS = [
  { key: 'size', label: 'cellarVintage.table.size', fallback: 'Size', text: (b, t) => (b.bottleSize && b.bottleSize !== DEFAULT_SIZE ? bottleSizeLabel(b.bottleSize, t) : '') },
  { key: 'price', label: 'cellarVintage.table.price', fallback: 'Price', num: true, text: (b) => (filled(b.price) ? `${formatPrice(b.price)} ${b.currency || ''}`.trim() : '') },
  { key: 'shop', label: 'cellarVintage.table.shop', fallback: 'Shop', wrap: true, text: (b) => (filled(b.purchaseLocation) ? String(b.purchaseLocation).trim() : '') },
  { key: 'bought', label: 'cellarVintage.table.bought', fallback: 'Bought', text: (b) => (b.purchaseDate ? formatDay(b.purchaseDate, { year: 'numeric', month: 'short' }) : '') },
];

/**
 * The bottles of one wine and vintage as a table on the vintage page (flag
 * bottlesFirst): where each sits, and of its size, price, shop and purchase
 * month only what differs between the bottles: a value every bottle shares
 * is said once above the table, and a column no bottle fills is left out.
 * Its own note shows when the bottles do not share one. On a narrow screen
 * each row becomes two lines (CellarVintage.css), so nothing scrolls
 * sideways. The place opens the bottle's page; the pencil opens it straight
 * in its edit form, which returns here once saved. With more than one bottle, a
 * link sets the purchase details of several in one go, through the cellar
 * list's Purchase form and the same bulk route: "Change" after the values the
 * bottles share, or under the bottles what is missing ("Add shop"). Every
 * bottle starts ticked. `rowMenu(bottle, linkState)`
 * puts a menu of what can be done with the bottle in place of the pencil, for
 * a viewer too.
 */
export default function VintageBottleTable({ id, bottles, cellarId, fromPath, cellarList, showNote, canEdit, onPurchaseSaved, rowMenu = null }) {
  const { t } = useTranslation();
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  // Choosing starts at the top of the list, wherever its link stood: the
  // keyboard goes there with it, and back to the link when it ends.
  const nextRef = useRef(null);
  const linkRef = useRef(null);
  const wasSelecting = useRef(false);
  useEffect(() => {
    if (selecting) nextRef.current?.focus();
    else if (wasSelecting.current) linkRef.current?.focus();
    wasSelecting.current = selecting;
  }, [selecting]);

  const canSelect = canEdit && bottles.length > 1;
  // Compared as shown, so "25 USD" twice is shared even if stored differently.
  const shared = [];
  const columns = COLUMNS.filter((c) => {
    const values = new Set(bottles.map((b) => c.text(b, t)));
    if (values.size !== 1 || bottles.length < 2) return [...values].some(Boolean);
    const [only] = [...values];
    if (only) shared.push(c.key === 'bought' ? t('cellarVintage.table.boughtIn', 'bought {{date}}', { date: only }) : only);
    return false;
  });
  // The spare width goes to the note, or else to an empty column before the
  // pencil, so the values stay side by side instead of spreading out.
  const spacer = !showNote;
  const allSelected = selected.size === bottles.length;
  const linkState = (extra) => ({ fromVintage: fromPath, ...(cellarList ? { cellarList } : {}), ...extra });

  const toggleOne = (bottleId) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(bottleId)) next.delete(bottleId); else next.add(bottleId);
    return next;
  });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(bottles.map((b) => b._id)));
  // Bottles of one vintage are mostly bought together: every one starts
  // ticked, and the member unticks the ones bought elsewhere.
  const startSelecting = () => { setSelected(new Set(bottles.map((b) => b._id))); setSelecting(true); };
  const stopSelecting = () => { setSelecting(false); setSelected(new Set()); };

  // What the link offers: to add what a bottle is still without, else to change
  // what is there.
  const without = {
    price: bottles.some((b) => !filled(b.price)),
    shop: bottles.some((b) => !filled(b.purchaseLocation)),
    date: bottles.some((b) => !b.purchaseDate),
  };
  const missing = without.price && without.shop ? t('cellarVintage.table.addPriceAndShop', 'Add price and shop')
    : without.price ? t('cellarVintage.table.addPrice', 'Add price')
      : without.shop ? t('cellarVintage.table.addShop', 'Add shop')
        : without.date ? t('cellarVintage.table.addDate', 'Add purchase date') : null;
  const linkInLine = canSelect && !selecting && !missing && shared.length > 0;
  const purchaseLink = (words) => (
    <button
      ref={linkRef}
      type="button"
      className="cvb-inline-link"
      aria-label={missing || t('cellarVintage.table.purchaseChange', 'Change purchase details')}
      onClick={startSelecting}
    >
      {words}
    </button>
  );

  const empty = <span className="cvt-empty" aria-label={t('cellarVintage.table.none', 'None')}>—</span>;

  return (
    <div id={id} className={selecting ? 'cvt is-selecting' : 'cvt'}>
      {selecting && (
        <div className="cvt-toolbar">
          <span className="cvt-count">{t('cellarVintage.table.purchaseWhich', 'Which bottles do you want to change?')}</span>
          <button ref={nextRef} type="button" className="btn btn-primary btn-small" disabled={selected.size === 0} onClick={() => setPurchaseOpen(true)}>
            {t('cellarVintage.table.purchaseContinue', { count: selected.size })}
          </button>
          <button type="button" className="btn btn-secondary btn-small" onClick={stopSelecting}>
            {t('common.cancel', 'Cancel')}
          </button>
        </div>
      )}
      {shared.length > 0 && (
        <p className="cvt-shared">
          {t('cellarVintage.table.shared', 'Every bottle: {{values}}', { values: shared.join(DOT) })}
          {linkInLine && <>{DOT}{purchaseLink(t('cellarVintage.table.purchaseChangeShort', 'Change'))}</>}
        </p>
      )}
      <div className="cvt-scroll">
        <table className="cvt-table">
          <thead>
            <tr>
              {selecting && (
                <th scope="col" className="cvt-check">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    aria-label={t('cellarVintage.table.selectAll', 'Select all')}
                  />
                </th>
              )}
              <th scope="col">{t('cellarVintage.table.place', 'Place')}</th>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={c.num ? 'cvt-num' : undefined}>{t(c.label, c.fallback)}</th>
              ))}
              {showNote && <th scope="col" className="cvt-fill">{t('cellarVintage.table.note', 'Note')}</th>}
              {spacer && <td className="cvt-fill" aria-hidden="true" />}
              {(rowMenu || canEdit) && <th scope="col" className="cvt-edit" aria-label={rowMenu ? t('winePages.actions', 'Actions') : t('cellarVintage.table.edit', 'Edit this bottle')} />}
            </tr>
          </thead>
          <tbody>
            {bottles.map((b) => {
              const place = slotLabel(b.rackInfo, t);
              const open = b.openedAt && b.status === 'active';
              const reserved = b.status === 'active' && isReserved(b);
              const note = showNote ? (b.notes || '').split('\n')[0].trim() : '';
              return (
                <tr key={b._id} className={selected.has(b._id) ? 'is-selected' : undefined}>
                  {selecting && (
                    <td className="cvt-check">
                      <input
                        type="checkbox"
                        checked={selected.has(b._id)}
                        onChange={() => toggleOne(b._id)}
                        aria-label={t('cellarVintage.table.selectOne', 'Select {{place}}', { place })}
                      />
                    </td>
                  )}
                  <td className="cvt-place">
                    <span className="cvt-wrap">
                      <Link to={`/cellars/${cellarId}/bottles/${b._id}`} state={linkState()}>{place}</Link>
                    </span>
                    {(open || reserved) && (
                      <span className="cvt-badges">
                        {open && (
                          <span className={`badge open-bottle-badge open-bottle-badge--${freshnessStatus(b) || 'ok'}`}>
                            <Icon icon={Wine} size={12} /> {t('bottleCard.openBadge', '{{glasses}} gl · {{days}}d', { glasses: glassesLeft(b), days: Math.max(0, daysLeft(b) ?? 0) })}
                          </span>
                        )}
                        {reserved && (
                          <span className="badge reserved-badge" title={reservationSummary(b, t)}>
                            <Icon icon={Bookmark} size={12} /> {b.reservedUntil != null
                              ? t('bottleCard.reservedUntil', { year: b.reservedUntil })
                              : t('bottleCard.reserved')}
                          </span>
                        )}
                      </span>
                    )}
                  </td>
                  {columns.map((c) => {
                    const text = c.text(b, t);
                    return (
                      <td key={c.key} className={[c.num && 'cvt-num', c.wrap && 'cvt-text', !text && 'cvt-unset'].filter(Boolean).join(' ') || undefined}>
                        {text && c.wrap ? <span className="cvt-wrap">{text}</span> : (text || empty)}
                      </td>
                    );
                  })}
                  {showNote && <td className={`cvt-text cvt-note cvt-fill${note ? '' : ' cvt-unset'}`}>{note || empty}</td>}
                  {spacer && <td className="cvt-fill" aria-hidden="true" />}
                  {rowMenu && <td className="cvt-edit">{rowMenu(b, linkState())}</td>}
                  {!rowMenu && canEdit && (
                    <td className="cvt-edit">
                      <Link
                        to={`/cellars/${cellarId}/bottles/${b._id}`}
                        state={linkState({ edit: true })}
                        className="cvt-edit-link"
                        aria-label={t('cellarVintage.table.editOne', 'Edit the bottle at {{place}}', { place })}
                        title={t('cellarVintage.table.edit', 'Edit this bottle')}
                      >
                        <Icon icon={SquarePen} size="sm" />
                      </Link>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canSelect && !selecting && !linkInLine && (
        <p className="cvt-more">{purchaseLink(missing || t('cellarVintage.table.purchaseChange', 'Change purchase details'))}</p>
      )}
      {purchaseOpen && (
        <Suspense fallback={null}>
          <BulkPurchaseModal
            bottleIds={[...selected]}
            bottles={bottles.filter((b) => selected.has(b._id))}
            onClose={() => setPurchaseOpen(false)}
            onDone={() => { setPurchaseOpen(false); stopSelecting(); onPurchaseSaved?.(); }}
          />
        </Suspense>
      )}
    </div>
  );
}
