import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ownFieldHeadings } from '../../utils/wineListSections';
import {
  MAX_ORDERED_HEADINGS, fieldLabel, headingOrderOf, withHeadingMoved, withoutHeadingOrder,
} from '../../utils/wineListFieldChoices';

// What "back to the field's own order" is called: the order utils/wineListFields sorts that type in.
const OWN_ORDER = { text: 'wineLists.orderAZ', enum: 'wineLists.orderChoices', boolean: 'wineLists.orderYesFirst' };

/**
 * A button that does nothing while `off`. It is marked as such, not disabled: a
 * disabled button loses the keyboard focus, and these switch off under the
 * finger that pressed them (a heading that reached the top, an order cleared).
 */
function OrderButton({ off, onClick, className = '', ...rest }) {
  return (
    <button
      type="button"
      className={`${className}${off ? ' wle-order-off' : ''}`}
      aria-disabled={off || undefined}
      onClick={off ? undefined : onClick}
      {...rest}
    />
  );
}

function FieldHeadings({ fieldKey, headings, placed, onMove, onReset }) {
  const { t } = useTranslation();
  const titleId = useId();
  // The heading moved last, by value, until the focus goes elsewhere: later
  // changes to the list are not to be read out.
  const [moved, setMoved] = useState(null);
  const movable = headings.filter((h) => h.value != null);
  const movedTo = movable.findIndex((h) => h.value === moved);
  // The list scrolls: a heading moved past its edge takes the focused button
  // with it, so the row is brought back into view.
  const movedRow = useRef(null);
  useEffect(() => {
    if (movedTo !== -1) movedRow.current?.scrollIntoView?.({ block: 'nearest' });
  }, [moved, movedTo]);
  const ownOrder = t(OWN_ORDER[fieldKey.type]);
  return (
    <div className="wle-heading-order wle-auto-options-wide" role="group" aria-labelledby={titleId} onBlur={() => setMoved(null)}>
      <div className="wle-heading-order-head">
        <span id={titleId}>{t('wineLists.headingOrder', { field: fieldLabel(fieldKey) })}</span>
        <OrderButton
          className="btn btn-small btn-secondary"
          aria-label={t('wineLists.orderReset', { order: ownOrder, field: fieldLabel(fieldKey) })}
          off={!placed}
          onClick={onReset}
        >
          {ownOrder}
        </OrderButton>
      </div>
      {/* For a screen reader: where the heading went. */}
      <p role="status" className="wle-heading-order-status">
        {movedTo !== -1 && t('wineLists.headingMoved', { heading: movable[movedTo].title, place: movedTo + 1, total: movable.length })}
      </p>
      <ol className="wle-heading-order-list">
        {headings.map((h, i) => (
          <li
            key={h.value == null ? 'none' : `=${h.value}`}
            ref={h.value != null && h.value === moved ? movedRow : undefined}
            className="wle-entry-row"
          >
            {/* Wines without a value always come last: their heading has no buttons. */}
            <div className="wle-reorder">
              {h.value != null && [[-1, '▲', 'wineLists.moveUp'], [1, '▼', 'wineLists.moveDown']].map(([dir, arrow, label]) => (
                <OrderButton
                  key={dir}
                  className="wle-reorder-btn"
                  title={t(label)}
                  aria-label={`${t(label)}: ${h.title}`}
                  // Past the cap an order is not kept, so a move there would do nothing.
                  off={!movable[i + dir] || Math.min(i, i + dir) >= MAX_ORDERED_HEADINGS}
                  onClick={() => { setMoved(h.value); onMove(movable.map((m) => m.value), i, dir); }}
                >
                  {arrow}
                </OrderButton>
              ))}
            </div>
            <span className="wle-entry-name">{h.title}</span>
            <span className="text-muted-sm">{t('wineLists.headingWines', { count: h.count })}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Under the grouping controls of the wine list editor: for each own field that
 * is a heading level, the headings it gives and the order they stand in.
 * Nothing at all while no level is an own field.
 *
 * `onChange` gets the new autoGrouping.
 */
function HeadingOrder({ wineList, winesByKey, ownKeys, onChange }) {
  const { t } = useTranslation();
  const levels = useMemo(() => ownFieldHeadings(wineList, winesByKey, ownKeys), [wineList, winesByKey, ownKeys]);
  if (!levels.length) return null;
  const grouping = wineList.autoGrouping;
  return (
    <>
      {levels.map(({ field, headings }) => headings.length > 0 && (
        <FieldHeadings
          key={field}
          fieldKey={ownKeys.get(field)}
          headings={headings}
          placed={headingOrderOf(grouping, field).length > 0}
          onMove={(shown, index, dir) => onChange(withHeadingMoved(grouping, field, shown, index, dir))}
          onReset={() => onChange(withoutHeadingOrder(grouping, field))}
        />
      ))}
      <p className="text-muted-sm wle-auto-options-wide">{t('wineLists.ownFieldsPublic')}</p>
    </>
  );
}

export default HeadingOrder;
