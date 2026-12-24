import { Fragment } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';

/** Where a step a wine is compared with comes from: a profile the AI wrote or a curator checked, or the host. */
export function sourceText(t, source) {
  if (source === 'ai') return t('bottleDetail.provenanceAi', 'AI-generated');
  if (source === 'curator') return t('bottleDetail.provenanceCurator', 'Curator-verified');
  return t('tastings.people.host', 'Host');
}

/** Whose the steps of a reference are, each once: `levels` is { <level>: { source } | null }. Two where the host set some and left the profile's others. */
export const sourcesOf = (levels) => ['ai', 'curator', 'host'].filter((source) => Object.values(levels || {}).some((known) => known && known.source === source));

/** The same as tags, one for each of `sources`; nothing for none. */
export default function ProfileSource({ sources }) {
  const { t } = useTranslation();
  return sources.map((source, i) => (
    <Fragment key={source}>{i > 0 && ' '}<span className="tasting-tag tasting-tag--quiet">{sourceText(t, source)}</span></Fragment>
  ));
}
ProfileSource.propTypes = { sources: PropTypes.arrayOf(PropTypes.oneOf(['ai', 'curator', 'host'])).isRequired };
