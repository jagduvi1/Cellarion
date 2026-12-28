import { useTranslation } from 'react-i18next';
import { fieldLabel } from '../../utils/wineListFieldChoices';

/** The own fields at the end of a select in the wine list editor; nothing when there are none to offer. */
function OwnFieldOptions({ ownKeys, fields }) {
  const { t } = useTranslation();
  if (!fields.length) return null;
  return (
    <optgroup label={t('wineLists.ownFields')}>
      {fields.map((ref) => <option key={ref} value={ref}>{fieldLabel(ownKeys.get(ref))}</option>)}
    </optgroup>
  );
}

export default OwnFieldOptions;
