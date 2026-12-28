import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import Icon from '../Icon';
import InviteMember from './InviteMember';

/**
 * Who is in a group, with how many of its evenings each took part in. The
 * organiser invites here (members who sat at the group's table are offered
 * before anything is typed), hands the group on, and takes somebody out or an
 * invitation back. One who said no stays on the list for a while: the server
 * keeps that row, so they are not asked again. `onAsk(what, member)` opens the
 * question that goes before the two last.
 */
export default function GroupPeople({ group, onInvite, onAsk }) {
  const { t } = useTranslation();
  return (
    <section className="tasting-card">
      <h2>{t('tastings.people.title', 'People')}</h2>
      {group.can.invite && (
        <InviteMember
          taken={new Set(group.members.map((member) => member.userId))}
          suggested={(group.candidates || []).map(({ userId, name }) => ({ _id: userId, displayName: name }))}
          onInvite={onInvite}
        />
      )}
      <ul className="tasting-people-list">
        {group.members.map((member) => (
          <li key={member.id} className={`tasting-person${member.state === 'declined' ? ' tasting-person--declined' : ''}`}>
            <span className="tasting-person-name">{member.name || t('tastings.people.formerMember', 'Former member')}</span>
            {member.owner && <span className="tasting-tag">{t('tastings.groups.organiser', 'Organiser')}</span>}
            {member.state === 'invited' && <span className="tasting-tag tasting-tag--quiet">{t('tastings.people.invited', 'Invited')}</span>}
            {member.state === 'declined' && <span className="tasting-tag tasting-tag--quiet">{t('tastings.people.declined', 'Declined')}</span>}
            {member.state === 'joined' && (
              <span className="tasting-person-count">{t('tastings.groups.tastingCount', { count: member.tastings, defaultValue: '{{count}} tastings' })}</span>
            )}
            {group.can.handOver && member.state === 'joined' && !member.owner && (
              <button type="button" className="tasting-link-btn" onClick={() => onAsk('handOver', member)}>{t('tastings.groups.makeOrganiser', 'Make organiser')}</button>
            )}
            {group.can.remove && member.state !== 'declined' && !member.owner && (
              <button type="button" className="tasting-icon-btn" onClick={() => onAsk('remove', member)} aria-label={t('tastings.people.remove', { name: member.name, defaultValue: 'Remove {{name}}' })}>
                <Icon icon={X} />
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
GroupPeople.propTypes = { group: PropTypes.object.isRequired, onInvite: PropTypes.func.isRequired, onAsk: PropTypes.func.isRequired };
