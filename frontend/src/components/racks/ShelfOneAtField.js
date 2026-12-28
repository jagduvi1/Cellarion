import { useId } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Which shelf of an open shelf or a wine cabinet is called shelf 1 (utils
 * /shelfNumber). One field for the new-rack form and the edit dialog.
 */
export default function ShelfOneAtField({ value, onChange, disabled = false }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="form-group">
      <label htmlFor={id}>{t('racks.shelfOneAtLabel', 'Shelf 1 is')}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="top">{t('racks.shelfOneAtTop', 'the top shelf')}</option>
        <option value="bottom">{t('racks.shelfOneAtBottom', 'the bottom shelf')}</option>
      </select>
    </div>
  );
}
