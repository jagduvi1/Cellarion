import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { ownFieldHeadings } from '../../utils/wineListSections';
import {
  MAX_ORDERED_HEADINGS, headingOrderOf, withHeadingMoved, withoutHeadingOrder,
} from '../../utils/wineListFieldChoices';

// What "back to the field's own order" is called: the order utils/wineListFields sorts that type in.
const OWN_ORDER = { text: 'wineLists.orderAZ', enum: 'wineLists.orderChoices', boolean: 'wineLists.orderYesFirst' };

function FieldHeadings({ fieldKey, headings, placed, onMove, onReset }) {
  const { t } = useTranslation();
  const titleId = useId();
  const movable = headings.filter((h) => h.value != null);
  return (
    <div className="wle-heading-order wle-auto-options-wide" role="group" aria-labelledby={titleId}>
      <div className="wle-heading-order-head">
        <span id={titleId}>{t('wineLists.headingOrder', { field: fieldKey.name })}</span>
        <button type="button" className="btn btn-small btn-secondary" disabled={!placed} onClick={onReset}>
          {t(OWN_ORDER[fieldKey.type])}
        </button>
      </div>
      <ol className="wle-heading-order-list">
        {headings.map((h, i) => (
          <li key={h.value == null ? 'none' : `=${h.value}`} className="wle-entry-row">
            {/* Wines without a value always come last: their heading has no buttons. */}
            <div className="wle-reorder">
              {h.value != null && [[-1, '▲', 'wineLists.moveUp'], [1, '▼', 'wineLists.moveDown']].map(([dir, arrow, label]) => (
                <button
                  key={dir}
                  type="button"
                  className="wle-reorder-btn"
                  title={t(label)}
                  aria-label={`${t(label)}: ${h.title}`}
                  // Past the cap an order is not kept, so a move there would do nothing.
                  disabled={!movable[i + dir] || Math.min(i, i + dir) >= MAX_ORDERED_HEADINGS}
                  onClick={() => onMove(movable.map((m) => m.value), i, dir)}
                >
                  {arrow}
                </button>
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
