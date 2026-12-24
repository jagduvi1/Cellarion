import { useTranslation } from 'react-i18next';

/** The owner's own fields at the end of a select in the wine list editor; nothing when there are none to offer. */
function OwnFieldOptions({ ownKeys, fields }) {
  const { t } = useTranslation();
  if (!fields.length) return null;
  return (
    <optgroup label={t('wineLists.ownFields')}>
      {fields.map((ref) => <option key={ref} value={ref}>{ownKeys.get(ref).name}</option>)}
    </optgroup>
  );
}

export default OwnFieldOptions;
