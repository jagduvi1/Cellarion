import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';

/** Where the steps a wine is compared with come from: a profile the AI wrote or a curator checked, or the host. */
export default function ProfileSource({ source }) {
  const { t } = useTranslation();
  const said = {
    ai: t('bottleDetail.provenanceAi', 'AI-generated'),
    curator: t('bottleDetail.provenanceCurator', 'Curator-verified'),
    host: t('tastings.people.host', 'Host'),
  }[source];
  return said ? <span className="tasting-tag tasting-tag--quiet">{said}</span> : null;
}
ProfileSource.propTypes = { source: PropTypes.string };
