import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import OwnFieldOptions from './OwnFieldOptions';
import { MAX_WINE_FIELDS, fieldChoices } from '../../utils/wineListFieldChoices';

/**
 * The block on the Layout tab of the wine list editor that puts the owner's
 * own fields on each wine: one row per field shown, and an empty one to add
 * the next. Nothing at all when there is no field to offer or to take away.
 *
 * `value` is layout.wineFields ([{ field, place }]) and `onChange` gets the new
 * one; `offered` are the fields worth offering (fieldsWithValues).
 */
function WineFieldRows({ ownKeys, offered, value, onChange }) {
  const { t } = useTranslation();
  const id = useId();
  const shown = (value || []).filter((f) => ownKeys.has(f.field));
  const used = shown.map((f) => f.field);
  const canAdd = shown.length < MAX_WINE_FIELDS && offered.some((ref) => !used.includes(ref));
  if (!shown.length && !canAdd) return null;

  const setRow = (index, row) => {
    const rows = [...shown];
    rows.splice(index, 1, ...(row.field ? [row] : []));
    onChange(rows);
  };

  return (
    <div className="wle-own-fields">
      <h4>{t('wineLists.wineFields')}</h4>
      <p className="text-muted-sm">{t('wineLists.ownFieldsPublic')}</p>
      {[...shown, ...(canAdd ? [{ field: '', place: 'below' }] : [])].map((row, index) => (
        <div key={index} className="wle-own-fields-row" role="group" aria-labelledby={`${id}-label-${index}`}>
          <div className="form-group">
            <label id={`${id}-label-${index}`} htmlFor={`${id}-field-${index}`}>
              {t('wineLists.wineField', { number: index + 1 })}
            </label>
            <select
              id={`${id}-field-${index}`}
              className="filter-select"
              value={row.field}
              onChange={(e) => setRow(index, { ...row, field: e.target.value })}
            >
              <option value="">{t('wineLists.wineFieldNone')}</option>
              <OwnFieldOptions ownKeys={ownKeys} fields={fieldChoices(ownKeys, offered, row.field, used)} />
            </select>
          </div>
          {row.field && (
            <div className="form-group">
              <label htmlFor={`${id}-place-${index}`}>{t('wineLists.wineFieldPlace')}</label>
              <select
                id={`${id}-place-${index}`}
                className="filter-select"
                value={row.place}
                onChange={(e) => setRow(index, { ...row, place: e.target.value })}
              >
                <option value="before">{t('wineLists.wineFieldBefore')}</option>
                <option value="below">{t('wineLists.wineFieldBelow')}</option>
              </select>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export default WineFieldRows;
