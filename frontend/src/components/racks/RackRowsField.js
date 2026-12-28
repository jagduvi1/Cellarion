import { useTranslation } from 'react-i18next';
import { MAX_ROWS, addRow, bottlesInEndRow, removeRow, rowEnds } from '../../utils/rackRows';
import './RackRowsField.css';

/**
 * Rows added or taken out at the top or the bottom of a rack in use, in the
 * edit dialog. A row can go when it holds no bottles; the others keep theirs.
 * `value` is the list of origins utils/rackRows works with.
 */
export default function RackRowsField({ rack, value, onChange, disabled }) {
  const { t } = useTranslation();
  const labels = {
    top: { name: t('racks.rowsEdit.top', 'At the top'), add: t('racks.rowsEdit.addTop', 'Add a row at the top'), remove: t('racks.rowsEdit.removeTop', 'Remove the top row') },
    bottom: { name: t('racks.rowsEdit.bottom', 'At the bottom'), add: t('racks.rowsEdit.addBottom', 'Add a row at the bottom'), remove: t('racks.rowsEdit.removeBottom', 'Remove the bottom row') },
  };
  return (
    <fieldset className="form-group rack-rows-field" disabled={disabled}>
      <legend>{t('racks.rowsLabel')}: <span role="status">{value.length}</span></legend>
      {rowEnds(rack).map((end) => {
        const held = bottlesInEndRow(rack, value, end);
        return (
          <div key={end} className="rack-rows-end">
            <span className="rack-rows-name">{labels[end].name}</span>
            <button type="button" className="btn btn-secondary btn-small" aria-label={labels[end].remove}
              disabled={held > 0 || value.length <= 1} onClick={() => onChange(removeRow(value, end))}>
              {t('racks.rowsEdit.remove', 'Remove a row')}
            </button>
            <button type="button" className="btn btn-secondary btn-small" aria-label={labels[end].add}
              disabled={value.length >= MAX_ROWS} onClick={() => onChange(addRow(value, end))}>
              {t('racks.rowsEdit.add', 'Add a row')}
            </button>
            {held > 0 && (
              <small className="help-text">
                {t('racks.rowsEdit.holds', { count: held, defaultValue: 'This row holds {{count}} bottles. Move them first to remove the row.' })}
              </small>
            )}
          </div>
        );
      })}
      <small className="help-text">{t('racks.rowsEdit.help', 'Every bottle stays in its row.')}</small>
    </fieldset>
  );
}
